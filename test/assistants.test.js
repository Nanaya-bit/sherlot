'use strict';
/**
 * 多助手自测：新建、隔离、并发、全局配置、删除、旧档案兼容
 * 全部跑在临时目录里，绝不碰真档案
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), 'sherlot-asst-test-' + Date.now().toString(36));
process.env.SHERLOT_DATA = DIR;
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

const store = require('../lib/store');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else {
    fail++;
    console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : ''));
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  console.log('\n── 1. 默认助手与目录 ──');
  ok('默认助手 id 固定', store.curId() === 'main', store.curId());
  ok('默认助手读的是 data 根目录', store.dirOf('main') === DIR, store.dirOf('main'));
  ok('新助手的目录在 assistants 下',
    store.dirOf('a_demo').includes(path.join('assistants', 'a_demo')), store.dirOf('a_demo'));

  store.run('main', () => {
    store.addMessage({ role: 'user', content: '我在默认助手里说的话' });
    store.mergeClue({ dim: 'interest', title: '喜欢甜食', confidence: 0.8 });
  });

  console.log('\n── 2. 新建：全新、零记忆 ──');
  const A = store.run('main', () => store.createAssistant({ name: '写代码的' }));
  const B = store.createAssistant({ name: '管日程的' });
  ok('拿到 id 与名字', !!A.id && A.name === '写代码的', A);
  ok('名字留空就用默认名', store.createAssistant({}).name === '夏洛特', null);
  ok('性别/风格留空按默认', store.run(store.createAssistant({}).id, () => {
    const p = store.get().persona;
    return p.gender === 'female' && p.style === 'concise';
  }), null);

  store.run(A.id, () => {
    const st = store.get();
    ok('新助手消息为空', st.messages.length === 0, st.messages.length);
    ok('新助手线索为空', st.clues.length === 0, st.clues.length);
    ok('新助手日程为空', st.reminders.length === 0, st.reminders.length);
    ok('新助手上传记录为空', st.files.length === 0, st.files.length);
    ok('新助手成果为空', st.docs.length === 0, st.docs.length);
    ok('新助手推送记录为空', st.pushes.length === 0, st.pushes.length);
  });

  console.log('\n── 3. 连接配置是全局的 ──');
  store.run(A.id, () => { store.get().config.model = 'deepseek-chat-x'; store.get().config.apiKey = 'sk-global-1234567890'; });
  ok('在 A 里改，B 立刻能看到', store.run(B.id, () => store.get().config.model) === 'deepseek-chat-x');
  ok('默认助手也一样', store.get().config.model === 'deepseek-chat-x');
  ok('配置落了盘', fs.existsSync(path.join(DIR, 'config.json')));
  ok('配置不算记忆：A 的线索还是空的', store.run(A.id, () => store.get().clues.length) === 0);

  console.log('\n── 4. 并发写入不串档（关键） ──');
  const X = store.createAssistant({ name: '并发 X' });
  const Y = store.createAssistant({ name: '并发 Y' });

  await Promise.all([
    store.run(X.id, async () => {
      store.addMessage({ role: 'user', content: 'X-1' });
      await sleep(60);
      // 这中间 Y 那边会切 activeId、也会写自己的档案
      store.addMessage({ role: 'sherlot', content: 'X-2' });
      store.mergeClue({ dim: 'skill', title: '会 C++', confidence: 0.9 });
    }),
    (async () => {
      await sleep(20);
      store.switchAssistant(Y.id);       // 把全局"上次用的"改掉
      await sleep(10);
      return store.run(Y.id, async () => {
        store.addMessage({ role: 'user', content: 'Y-1' });
        await sleep(40);
        store.addMessage({ role: 'sherlot', content: 'Y-2' });
        store.mergeClue({ dim: 'location', title: '在上海', confidence: 0.7 });
      });
    })()
  ]);

  const msgsOf = id => store.run(id, () => store.get().messages.map(m => m.content));
  const cluesOf = id => store.run(id, () => store.get().clues.map(c => c.title));
  ok('X 只有自己的两句', JSON.stringify(msgsOf(X.id)) === JSON.stringify(['X-1', 'X-2']), msgsOf(X.id));
  ok('Y 只有自己的两句', JSON.stringify(msgsOf(Y.id)) === JSON.stringify(['Y-1', 'Y-2']), msgsOf(Y.id));
  ok('线索也没串', cluesOf(X.id).join() === '会 C++' && cluesOf(Y.id).join() === '在上海', [cluesOf(X.id), cluesOf(Y.id)]);

  console.log('\n── 5. 批量撤销的快照也是各管各的 ──');
  store.run(X.id, () => {
    const c = store.get().clues[0];
    store.batchForget([c.id]);
    ok('X 撤销快照已生成', !!store.batchInfo(), store.batchInfo());
  });
  ok('Y 看不到 X 的撤销快照', store.run(Y.id, () => store.batchInfo()) === null);
  ok('Y 撤销时不会误用 X 的快照', store.run(Y.id, () => store.undoBatch()) === null);

  console.log('\n── 6. 上传正文也不串 ──');
  store.run(X.id, () => store.addFile({ name: 'x.txt', text: '这是 X 的正文', chars: 6, ok: true }));
  const xFile = store.run(X.id, () => store.get().files[0]);
  ok('X 取得到自己的正文', store.run(X.id, () => store.getFileText(xFile.id)) === '这是 X 的正文');
  ok('Y 取不到 X 的正文', store.run(Y.id, () => store.getFileText(xFile.id)) === null);

  console.log('\n── 7. 清单与计数 ──');
  const list = store.listAssistants();
  ok('清单里有全部助手', list.length >= 5, list.length);
  ok('只有一个是 active', list.filter(a => a.active).length === 1, list.map(a => a.active));
  const rowX = list.find(a => a.id === X.id);
  ok('计数能读出来', rowX && rowX.counts.messages === 2, rowX && rowX.counts);
  ok('默认助手标了 builtin', list.find(a => a.id === 'main').builtin === true);

  console.log('\n── 8. 改名 ──');
  ok('改名成功', store.run(X.id, () => store.renameAssistant(X.id, '改了名的')) && true);
  ok('清单里是新名字', store.listAssistants().find(a => a.id === X.id).name === '改了名的');
  ok('空名字不接受', store.renameAssistant(X.id, '   ') === null);

  console.log('\n── 9. 删除 ──');
  ok('默认助手删不掉', store.removeAssistant('main').ok === false);
  ok('不存在的助手删不掉', store.removeAssistant('a_nobody').ok === false);
  const del = store.removeAssistant(B.id);
  ok('能删', del.ok === true, del);
  ok('目录挪进了回收站而不是直接删掉', !!del.trashed && fs.existsSync(del.trashed), del.trashed);
  ok('清单里没有了', !store.listAssistants().some(a => a.id === B.id));
  ok('删完不会残留内存档案', store.run(B.id, () => store.listAssistants().some(a => a.id === B.id)) === false);

  console.log('\n── 10. 不限次数 ──');
  let made = 0;
  for (let i = 0; i < 60; i++) {
    const r = store.createAssistant({ name: '批量 ' + i });
    if (r && r.id) made++;
  }
  ok('连建 60 个都成功', made === 60, made);
  ok('每个都有自己的目录', store.listAssistants().filter(a => a.id !== 'main').length >= 60);

  console.log('\n── 11. 落盘与重读 ──');
  store.run(X.id, () => {
    store.addMessage({ role: 'user', content: '落盘检查' });
    store.flush();
  });
  const onDisk = JSON.parse(fs.readFileSync(path.join(store.dirOf(X.id), 'state.json'), 'utf8'));
  ok('各自写各自的 state.json', onDisk.messages.some(m => m.content === '落盘检查'));
  const mainOnDisk = JSON.parse(fs.readFileSync(path.join(DIR, 'state.json'), 'utf8'));
  ok('默认助手的文件没被写上别人的话',
    !mainOnDisk.messages.some(m => m.content === '落盘检查'), mainOnDisk.messages.map(m => m.content));
  ok('助手清单也是文件', fs.existsSync(path.join(DIR, 'assistants.json')));

  console.log('\n── 12. 旧档案兼容 ──');
  const legacy = path.join(os.tmpdir(), 'sherlot-legacy-' + Date.now().toString(36));
  fs.mkdirSync(legacy, { recursive: true });
  const oldState = {
    version: 1,
    config: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'sk-old-key-1234567890' },
    clues: [{ id: 'c1', dim: 'identity', kind: 'fact', title: '工科本科生', confidence: 0.9, at: '2026-01-01T00:00:00Z' }],
    messages: [{ id: 'm1', role: 'user', content: '旧档案里的一句话', at: '2026-01-01T00:00:00Z' }],
    reminders: []
  };
  fs.writeFileSync(path.join(legacy, 'state.json'), JSON.stringify(oldState), 'utf8');

  // 换一个进程读，才是真·冷启动
  const { execFileSync } = require('child_process');
  const out = execFileSync(process.execPath, ['-e', `
    process.env.SHERLOT_DATA = ${JSON.stringify(legacy)};
    const s = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'store.js'))});
    const st = s.get();
    console.log(JSON.stringify({
      msgs: st.messages.length, clues: st.clues.length,
      key: !!st.config.apiKey, name: s.nameOf('main'),
      list: s.listAssistants().length
    }));
  `], { encoding: 'utf8' }).trim();
  const cold = JSON.parse(out);
  ok('老档案原样认成默认助手', cold.msgs === 1 && cold.clues === 1, cold);
  ok('老 Key 迁移到全局配置', cold.key === true, cold.key);
  ok('自动补出一条助手记录', cold.list === 1, cold.list);

  // 清场
  store.dispose();
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (_) { }
  try { fs.rmSync(legacy, { recursive: true, force: true }); } catch (_) { }

  console.log('\n' + (fail ? '✗ ' + fail + ' 项失败 / ' : '') + '✓ ' + pass + ' 项通过\n');
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('测试崩了：', e);
  process.exit(1);
});

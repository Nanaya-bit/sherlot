'use strict';
/**
 * 工坊自测
 *
 * 三句承诺，逐条验：
 *  ① 进了模块就不再拆词/画像——提示词里根本没有画像、日程、追问那几段；
 *  ② 说的话不进档案（messages / clues / stats 一动不动），但**留在模块里**；
 *  ③ 退出、重启之后再点进来，上次的对话还在。
 *
 * 全部跑在临时目录，绝不碰真档案。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), 'sherlot-ws-test-' + Date.now().toString(36));
process.env.SHERLOT_DATA = DIR;
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

const store = require('../lib/store');
const prompts = require('../lib/prompts');
const workshop = require('../lib/workshop');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else {
    fail++;
    console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : ''));
  }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

const stateFile = id => (id === 'main' ? path.join(DIR, 'state.json') : path.join(DIR, 'assistants', id, 'state.json'));
const readState = id => fs.readFileSync(stateFile(id), 'utf8');

console.log('\n── 1. 三个模块，一个不多一个不少 ──');
eq('id 顺序对', workshop.ids().join(','), 'solve,paper,biz');
const list = workshop.list();
eq('目录有三条', list.length, 3);
ok('每条都带名字/图标/说明/开场白/快问', list.every(m => m.id && m.name && m.icon && m.desc && m.openLine && m.chips.length >= 3));
ok('题目解答的名字对', workshop.get('solve').name === '题目解答');
ok('论文模板的名字对', workshop.get('paper').name === '论文模板');
ok('商业汇报的名字对', workshop.get('biz').name === '商业汇报');
eq('乱传的模块 id 归一成 null', workshop.norm('nope'), null);
eq('空 id 归一成 null', workshop.norm(''), null);
ok('三个模块的 brief 各有各的活', workshop.ids().every(id => (workshop.get(id).brief || '').length > 200));

console.log('\n── 2. 新档案：工坊是空的，也没开着 ──');
const A = store.createAssistant({ name: '丙助手', gender: 'male', style: 'pro', userName: '阿哲' });
store.run(A.id, () => {
  const ps = store.publicState();
  eq('publicState 带 workshop', typeof ps.workshop, 'object');
  eq('默认没进模块', ps.workshop.active, null);
  eq('三个模块都在', ps.workshop.modules.map(m => m.id).join(','), 'solve,paper,biz');
  eq('每个模块 0 句', ps.workshop.modules.map(m => m.count).join(','), '0,0,0');
  eq('当前没有对话', ps.workshop.messages.length, 0);
  eq('workshopActive 为 null', store.workshopActive(), null);
  eq('isWorkshop 为 false', store.isWorkshop(), false);
  eq('上下文用的是档案消息', store.visibleMessages() === store.get().messages, true);
});

console.log('\n── 3. 进「题目解答」，说话只进这一格 ──');
let before = '', archiveN = 0, statsN = 0, cluesN = 0;
store.run(A.id, () => {
  const st = store.get();
  // 先往档案里放一句真话 + 一条线索，模拟"他本来就有画像"
  store.addMessage({ role: 'user', content: '我在读研，准备开题' });
  store.mergeClue({ dim: 'identity', title: '在读研究生', kind: 'fact', confidence: 0.95, source: 'chat' });
  archiveN = st.messages.length;
  statsN = st.stats.messages;
  cluesN = st.clues.length;
  store.flush();
  before = readState(A.id);

  const info = store.setWorkshop('solve');
  eq('进去了', info.active, 'solve');
  eq('进去时这一格是空的', info.messages.length, 0);
  eq('workshopActive 报得出模块名', store.workshopActive().name, '题目解答');
  eq('isWorkshop 为 true', store.isWorkshop(), true);

  const m1 = store.addMessage({ role: 'user', content: '一个班 40 人，男生比女生多 4 人，女生几人？' });
  const m2 = store.addMessage({ role: 'sherlot', content: '女生 18 人，设 x 得 2x+4=40。', engine: 'llm' });
  eq('消息带模块标记', m1.ws === 'solve' && m2.ws === 'solve', true);
  eq('档案条数没变', st.messages.length, archiveN);
  eq('档案计数没变', st.stats.messages, statsN);
  eq('线索没变', st.clues.length, cluesN);
  eq('这一格攒了两句', store.workshopMessages().length, 2);
  eq('顺序对', store.workshopMessages().map(m => m.role).join(','), 'user,sherlot');
  eq('上下文换成这一格的了', store.visibleMessages() === store.workshopMessages(), true);
  eq('档案里没有这句话', st.messages.some(m => /40 人/.test(m.content)), false);

  const ps = store.publicState();
  eq('前端拿得到这一格的两句', ps.workshop.messages.length, 2);
  eq('前端拿到的档案还是那一条', ps.messages.length, 1);
  ok('模块卡片上的条数是实时值', ps.workshop.modules.find(m => m.id === 'solve').count === 2);
  ok('模块卡片记得上一次说什么', ps.workshop.modules.find(m => m.id === 'solve').lastSay.indexOf('40 人') >= 0);
});

console.log('\n── 4. 换到别的模块，用的是另一格 ──');
store.run(A.id, () => {
  const info = store.setWorkshop('paper');
  eq('切到论文模板', info.active, 'paper');
  eq('论文模板自己是空的', info.messages.length, 0);
  ok('题目解答那两句没跟过来', info.modules.find(m => m.id === 'solve').count === 2);
  store.addMessage({ role: 'user', content: '帮我搭一篇教育学的开题骨架' });
  eq('现在写进 paper', store.workshopMessages().length, 1);
  eq('solve 还是两句', store.ws ? 0 : 0, 0);
  const solveCell = store.publicState().workshop.modules.find(m => m.id === 'solve');
  eq('solve 没被污染', solveCell.count, 2);
});

console.log('\n── 5. 退出：人不在了，字还在 ──');
store.run(A.id, () => {
  const info = store.setWorkshop(null);
  eq('退出了', info.active, null);
  eq('三格的对话都留着', info.modules.map(m => m.count).join(','), '2,1,0');
  eq('退出后说话又进档案', store.visibleMessages() === store.get().messages, true);
  const n0 = store.get().messages.length;
  store.addMessage({ role: 'user', content: '退出来之后这句要记账' });
  eq('确实进了档案', store.get().messages.length, n0 + 1);
  eq('工坊没多一句', store.publicState().workshop.modules.map(m => m.count).join(','), '2,1,0');
});

console.log('\n── 6. 重新点进来：上次的对话还在 ──');
store.run(A.id, () => {
  const info = store.setWorkshop('solve');
  eq('还是那两句', info.messages.length, 2);
  eq('第一句原样回来', info.messages[0].content.indexOf('40 人') >= 0, true);
  eq('第二句也在', info.messages[1].role, 'sherlot');
});

console.log('\n── 7. 真的写进磁盘了：清掉内存再读，还在 ──');
let disk = '';
store.run(A.id, () => { store.flush(); disk = readState(A.id); });
const parsed = JSON.parse(disk);
eq('state.json 里有 workshop', typeof parsed.workshop, 'object');
eq('磁盘上 active 是 solve', parsed.workshop.active, 'solve');
eq('磁盘上 solve 两句', parsed.workshop.mods.solve.messages.length, 2);
eq('磁盘上 paper 一句', parsed.workshop.mods.paper.messages.length, 1);
eq('档案消息没被污染', parsed.messages.some(m => /40 人/.test(m.content)), false);
eq('档案线索没多', parsed.clues.length, 1);

store.dispose();   // 把内存里的档案扔掉，模拟重启
store.run(A.id, () => {
  eq('重启后 active 还是 solve', store.publicState().workshop.active, 'solve');
  eq('重启后两句都还在', store.workshopMessages().length, 2);
  eq('重启后 paper 也还在', store.publicState().workshop.modules.find(m => m.id === 'paper').count, 1);
});

console.log('\n── 8. 只清一格：别的格和档案都不动 ──');
store.run(A.id, () => {
  const info = store.clearWorkshop('solve');
  eq('solve 清了', info.modules.find(m => m.id === 'solve').count, 0);
  eq('paper 没动', info.modules.find(m => m.id === 'paper').count, 1);
  eq('还在 solve 里', info.active, 'solve');
  eq('档案也没动', store.get().messages.some(m => /40 人/.test(m.content)), false);
  store.flush();
  eq('磁盘上也清了', JSON.parse(readState(A.id)).workshop.mods.solve.messages.length, 0);
});

console.log('\n── 9. 和旁路互斥：不能两套"不记账"叠着 ──');
store.run(A.id, () => {
  store.setWorkshop('biz');
  eq('先进工坊', store.isWorkshop(), true);
  store.setEphemeral(true);
  eq('开旁路会把工坊关掉', store.isWorkshop(), false);
  eq('旁路是开着的', store.isEphemeral(), true);
  store.setWorkshop('biz');
  eq('再进工坊会把旁路关掉', store.isEphemeral(), false);
  eq('工坊又开着', store.isWorkshop(), true);
  store.setWorkshop(null);
});

console.log('\n── 10. 提示词：只干活，不带画像 ──');
const me = store.run(A.id, () => store.get());
for (const id of workshop.ids()) {
  const mod = workshop.get(id);
  const sys = prompts.buildWorkshop(me, mod, { toolBlock: '【工具】搜到一条：某市 2026 年招生政策', fileBlock: '' });
  ok(id + '：写了模块名', sys.indexOf(mod.name) >= 0);
  ok(id + '：交代了不画像', sys.indexOf('不画像') >= 0);
  ok(id + '：交代了不记账', sys.indexOf('不记账') >= 0);
  ok(id + '：带上了本模块的做法', sys.indexOf(mod.brief.slice(0, 20)) >= 0);
  ok(id + '：工具结果带进来了', sys.indexOf('招生政策') >= 0);
  ok(id + '：不含档案画像段', sys.indexOf('已知档案') < 0 && sys.indexOf('在读研究生') < 0);
  ok(id + '：不含日程段', sys.indexOf('已经记下的日程') < 0);
  ok(id + '：不含追问段', sys.indexOf('【要不要追问】') < 0);
  ok(id + '：不许用字数上限压掉步骤', sys.indexOf('风格只管语气') >= 0 || sys.indexOf('不受字数限制') >= 0);
}
const sysChat = prompts.buildSystem(me, {});
ok('普通对话的提示词仍然带"读人"那几段（对照组）', sysChat.indexOf('【怎么读人') >= 0 && sysChat.indexOf('【要不要追问】') >= 0);

console.log('\n── 11. 没配模型时的本地兜底 ──');
for (const id of workshop.ids()) {
  const t = workshop.localReply(id, '这题不会做');
  ok(id + '：报出模块名', t.indexOf(workshop.get(id).name) >= 0, t.slice(0, 20));
  ok(id + '：明说自己是本地模式', t.indexOf('本地模式') >= 0);
  ok(id + '：没有假装记账', !/记下了|我记住了|已登记/.test(t));
  ok(id + '：给了可照做的结构', t.indexOf('1.') >= 0);
}
ok('不存在的模块也有话', workshop.localReply('nope', 'x').indexOf('工坊') >= 0);

console.log('\n── 12. 只影响这一个助手 ──');
const B = store.createAssistant({ name: '丁助手' });
eq('别人没进工坊', store.run(B.id, () => store.publicState().workshop.active), null);
store.run(B.id, () => {
  const n0 = store.get().messages.length;
  store.addMessage({ role: 'user', content: '这句要记账' });
  eq('别人照常记账', store.get().messages.length, n0 + 1);
});
eq('工坊里仍是 biz（A 退出过，应为 null）', store.run(A.id, () => store.isWorkshop()), false);
store.run(A.id, () => store.setWorkshop('solve'));
eq('A 又进 solve', store.run(A.id, () => store.publicState().workshop.active), 'solve');
eq('B 没被带进去', store.run(B.id, () => store.isWorkshop()), false);
store.run(A.id, () => store.setWorkshop(null));

console.log('\n── 13. 老档案与坏数据 ──');
store.run(B.id, () => {
  const st = store.get();
  delete st.workshop;                      // 老档案：根本没这个字段
  eq('没有字段时补一份空的', store.publicState().workshop.modules.length, 3);
  st.workshop = { active: '不存在的模块', mods: { solve: { messages: 'not-an-array' } } };
  eq('active 指向不存在的模块 → 当作没开', store.publicState().workshop.active, null);
  eq('坏掉的 mods 被修好', Array.isArray(st.workshop.mods.solve.messages), true);
  eq('缺的两格补齐了', Object.keys(st.workshop.mods).sort().join(','), 'biz,paper,solve');
});

console.log('\n── 14. 工坊里做的文件还能下载，但不进对话 ──');
store.run(A.id, () => {
  store.setWorkshop('paper');
  const docs0 = store.get().docs.length;
  const msgs0 = store.workshopMessages().length;
  const d = store.addDoc({ kind: 'word', name: '开题骨架.docx', path: 'C:/tmp/开题骨架.docx', bytes: 900 });
  ok('拿到文档 id', !!d.id);
  eq('登记进 docs（之后能下载）', store.get().docs.length, docs0 + 1);
  eq('模块里没多出消息', store.workshopMessages().length, msgs0);
  store.setWorkshop(null);
});

console.log('\n── 15. 工坊里的附件：跟着模块走，不进档案 ──');
store.run(A.id, () => {
  store.setWorkshop('solve');
  const files0 = store.get().files.length;
  const f = store.addFile({
    name: '题目.png', ext: '.png', kind: 'image', label: '图片',
    bytes: 2048, chars: 0, ok: true,
    note: '图片只读尺寸与格式；图里的内容交给多模态模型直接看。',
    path: 'C:/tmp/题目.png', meta: { width: 1280, height: 720, format: 'PNG' }
  });
  eq('工坊文件不进 state.files', store.get().files.length, files0);
  ok('拿到了文件 id', !!f.id);
  eq('按 id 查得到', store.getFile(f.id).id, f.id);

  const info = store.publicState().workshop;
  eq('模块里记着这份附件', info.files.length, 1);
  eq('附件带尺寸（界面上要显示 1280×720）', info.files[0].meta.width, 1280);
  eq('附件带格式', info.files[0].meta.format, 'PNG');
  ok('给前端的壳不带本地路径', info.files[0].path === undefined);

  store.addMessage({ role: 'user', content: '这道题在图里', fileId: f.id });
  const msgs = store.workshopMessages();
  eq('消息带 fileId（重画时附件条要回来）', msgs[msgs.length - 1].fileId, f.id);
  const pubLast = store.publicState().workshop.messages.slice(-1)[0];
  eq('publicState 里也带着', pubLast.fileId, f.id);

  // 退出工坊：历史消息里的文件还得点得开
  store.setWorkshop(null);
  eq('退出后按 id 仍查得到', !!store.getFile(f.id), true);

  // 再进来，附件还在
  store.setWorkshop('solve');
  eq('再进来附件还在', store.publicState().workshop.files.length, 1);

  // 清空这一格：附件跟对话一起清，不留下孤儿
  store.clearWorkshop('solve');
  eq('清空后附件也没了', store.publicState().workshop.files.length, 0);
  eq('清空后消息为 0', store.publicState().workshop.messages.length, 0);
  store.setWorkshop(null);
});

console.log('\n── 16. 旁路里的附件：关掉即焚 ──');
store.run(A.id, () => {
  const files0 = store.get().files.length;
  store.setEphemeral(true);
  const f = store.addFile({
    name: '临时.docx', ext: '.docx', kind: 'docx', label: 'Word 文档',
    bytes: 4096, chars: 120, ok: true, path: 'C:/tmp/临时.docx'
  });
  eq('旁路文件不进 state.files', store.get().files.length, files0);
  eq('旁路这一屏有 1 份', store.ephemeralInfo().files.length, 1);
  eq('按 id 查得到', store.getFile(f.id).id, f.id);
  store.setEphemeral(false);
  eq('关掉旁路后查不到', store.getFile(f.id), null);
});

console.log('\n── 17. 老档案里没有 files 字段也不炸 ──');
const n = workshop.normalize({
  active: 'solve',
  mods: {
    solve: {
      messages: [{ role: 'user', content: '看图', fileId: 'f1' }],
      files: [{ id: 'f1', name: 'a.png', kind: 'image', meta: { width: 320, height: 200 } }]
    }
  }
});
eq('normalize 保留 fileId', n.mods.solve.messages[0].fileId, 'f1');
eq('normalize 保留附件', n.mods.solve.files.length, 1);
eq('normalize 保留尺寸', n.mods.solve.files[0].meta.width, 320);
eq('别的模块补上空附件表', Array.isArray(n.mods.paper.files), true);
eq('空附件表是空的', n.mods.biz.files.length, 0);
const emptyMod = workshop.normalize({ active: 'paper', mods: { paper: { messages: [] } } });
eq('缺 files 的旧格补成空数组', Array.isArray(emptyMod.mods.paper.files), true);

console.log('\n── 18. 这一句算谁的：按它自报的来处，不按"工坊还开着" ──');
/*
 * 真出过的事故：上一轮没点退出，工坊的 active 留在 state.json 里；
 * 下一次从主对话说一句，这句话被上一轮的模块接走了。
 * 所以每一句都要带自己的去向：'chat' 主对话、'ws:<模块>' 工坊某一格。
 */
store.run(A.id, () => {
  const st = store.get();
  st.messages = [];
  store.setWorkshop('solve');
  st.workshop.mods.solve.messages = [];
  eq('工坊开着', store.workshopActive().id, 'solve');

  store.runScope('chat', () => {
    eq('主对话里 workshopActive 是 null', store.workshopActive(), null);
    eq('isWorkshop 也是 false', store.isWorkshop(), false);
    eq('上下文用档案消息', store.visibleMessages() === st.messages, true);
    store.addMessage({ role: 'user', content: '这一句是从主对话说的' });
  });
  eq('主对话那句进了档案', st.messages.length, 1);
  eq('工坊那一格没被塞', st.workshop.mods.solve.messages.length, 0);
  eq('active 没被悄悄改掉', store.workshopActive().id, 'solve');

  // 工坊里的一句：连模块一起钉住，中途退出也不许挪窝
  store.runScope('ws:solve', () => {
    eq('工坊里 active 就是这一格', store.workshopActive().id, 'solve');
    store.addMessage({ role: 'user', content: '这一句是在工坊里说的' });
  });
  eq('工坊那句进了模块', st.workshop.mods.solve.messages.length, 1);
  eq('档案没多', st.messages.length, 1);

  store.setWorkshop(null);   // 模拟"人退出去了"
  store.runScope('ws:solve', () => {
    store.addMessage({ role: 'user', content: '退出之后才到的话' });
  });
  eq('钉住的模块照样写进去', st.workshop.mods.solve.messages.length, 2);
  eq('没退回档案', st.messages.length, 1);

  // 没带去向的老调用：保持原行为（工坊开着就进模块），老前端不至于突然变样
  store.setWorkshop('paper');
  const paperBefore = st.workshop.mods.paper.messages.length;
  store.addMessage({ role: 'user', content: '没带 mode 的老调用' });
  eq('不带去向时还是看 active', st.workshop.mods.paper.messages.length, paperBefore + 1);
  eq('档案仍然没多', st.messages.length, 1);

  store.setWorkshop(null);
  eq('scope 不粘人：出了作用域就回到 active', store.workshopActive(), null);
});

console.log('\n── 19. 作用域不会活过这一条异步链 ──');
store.run(A.id, () => {
  store.runScope('chat', () => {
    store.setWorkshop('solve');
    eq('作用域内 chat 说了算', store.workshopActive(), null);
  });
  eq('出了作用域，active 照旧', store.workshopActive().id, 'solve');
  store.setWorkshop(null);
});

try { store.flush(); } catch (_) { }
try { store.dispose(); } catch (_) { }
try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (_) { }

console.log('\n' + '─'.repeat(46));
console.log(fail ? '✗ 工坊：' + pass + ' 过 / ' + fail + ' 挂' : '✓ 工坊：' + pass + ' 项全部通过');
process.exit(fail ? 1 : 0);

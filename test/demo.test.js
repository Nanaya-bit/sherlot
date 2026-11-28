'use strict';
/**
 * 演示模式自测
 *
 * 路演最怕两件事：投屏投出了自己的真档案；现场没网、没 Key，链路走到一半断掉。
 * 这份测试盯的就是这两件事：
 *   ① 演示档案是虚构的、字段是合法的、不读真实 data/；
 *   ② 演示模式强制离线，Key 在也不走网络；
 *   ③ 三分钟主线依赖的说法（30 秒后 / 一分钟后 / 半分钟后）真的能解析；
 *   ④ 启动器与打包清单里都带着演示入口，换台电脑也能演。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const TMP_DATA = path.join(os.tmpdir(), 'sherlot-demo-test-' + process.pid);

// 必须在 require store 之前定目录：它加载时就把 DATA_DIR 定死了
process.env.SHERLOT_DATA = TMP_DATA;
process.env.SHERLOT_OFFLINE = '1';
process.env.SHERLOT_NO_OPEN = '1';
fs.rmSync(TMP_DATA, { recursive: true, force: true });

const offline = require('../lib/offline');
const planner = require('../lib/planner');
const store = require('../lib/store');
const llm = require('../lib/llm');
const agenda = require('../lib/agenda');
const demoSeed = require('../scripts/demo-seed');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

function seqs(text, now) {
  const r = offline.parseWhen(text, now);
  return r ? Math.round((r.due.getTime() - now.getTime()) / 1000) : null;
}

(function main() {
  console.log('\n── 1. 相对时间：秒级也要认 ──');
  const now = new Date('2026-11-21T15:20:00+08:00');
  eq('「30 秒后」= 30 秒', seqs('30 秒后提醒我写报告', now), 30);
  eq('「半分钟后」= 30 秒（不是 30 分钟）', seqs('半分钟后提醒我', now), 30);
  eq('「一分钟后」= 60 秒', seqs('一分钟后提醒我写报告', now), 60);
  eq('「20 分钟后」= 1200 秒', seqs('20 分钟后开始', now), 1200);
  eq('「半小时后」= 1800 秒', seqs('半小时后出门', now), 1800);
  eq('「两个小时后」= 7200 秒', seqs('两个小时后开会', now), 7200);
  ok('「30 秒后提醒我写报告」能过日程闸门', agenda.storable('30 秒后提醒我写报告') === true);
  ok('「半分钟后提醒我」也能落成日程', agenda.storable('半分钟后提醒我') === true);

  const tomorrow = offline.parseWhen('明天下午三点', now);
  eq('「明天下午三点」落在明天 15:00', tomorrow && tomorrow.due.getHours(), 15);
  eq('「明天下午三点」日期 +1', tomorrow && tomorrow.due.getDate(), 22);

  const nextWed = offline.parseWhen('下周三', now);
  eq('「下周三」是周三', nextWed && nextWed.due.getDay(), 3);
  eq('「下周三」没给点就落到 09:00', nextWed && nextWed.due.getHours(), 9);

  console.log('\n── 2. 主题词：别把「学院要求」写进标题 ──');
  eq('剥掉「，学院要求八千字」',
    planner.topicOf('帮我写一份上海市国际经济中心建设调研报告，学院要求八千字'),
    '上海市国际经济中心建设调研报告');
  eq('剥掉「，导师说要脚注」',
    planner.topicOf('写一份文献综述，导师说要脚注'),
    '文献综述');

  console.log('\n── 3. 演示档案：虚构、合法、够用 ──');
  const fresh = !fs.existsSync(path.join(TMP_DATA, 'state.json'));
  ok('临时目录一开始是空的', fresh);
  demoSeed.seed(store);

  let st = null;
  store.run(store.DEFAULT_ID, () => { st = store.get(); });

  eq('线索 7 条（够铺满侦探档案一屏）', st.clues.length, 7);
  ok('每条线索的维度都在合法集合里',
    st.clues.every(c => store.DIM_KEYS.has(c.dim)),
    st.clues.map(c => c.dim));
  ok('每条线索的置信度都在 0.05–0.99',
    st.clues.every(c => c.confidence >= 0.05 && c.confidence <= 0.99));
  ok('每条线索都有原话（点开能看见依据）',
    st.clues.every(c => (c.evidence || []).length > 0));
  ok('至少一条事实、一条推断（档案里两种都在）',
    st.clues.some(c => c.kind === 'fact') && st.clues.some(c => c.kind === 'inference'));

  eq('对话 4 条（两轮，够看出前情）', st.messages.length, 4);
  eq('第一句是用户说的', st.messages[0].role, 'user');
  eq('第二句是它回的', st.messages[1].role, 'sherlot');
  ok('对话里没有空内容', st.messages.every(m => String(m.content || '').trim().length > 10));

  eq('情绪轨迹 3 个点', (st.moods || []).length, 3);
  ok('三个点覆盖疲惫 / 焦虑 / 期待',
    ['疲惫', '焦虑', '期待'].every(x => st.moods.some(m => m.label === x)),
    st.moods.map(m => m.label));
  ok('情绪强度与效价都在合法范围',
    st.moods.every(m => m.intensity >= 0 && m.intensity <= 1 && m.valence >= -1 && m.valence <= 1));
  ok('演示档案里没有危机记录（别拿它吓评委）', st.moods.every(m => !m.crisis));

  eq('日程 2 条', st.reminders.length, 2);
  ok('两条日程都在将来', st.reminders.every(r => new Date(r.dueAt).getTime() > Date.now()));
  ok('两条日程都定了提前量（到点会弹）',
    st.reminders.every(r => r.leadMinutes != null));
  ok('演示数据都标了 source=demo（一眼能认出来是假的）',
    st.clues.every(c => c.source === 'demo'));

  const persona = store.personaOf(store.DEFAULT_ID);
  eq('演示里称呼是「林沐」', persona.userName, '林沐');
  eq('档案里的用户名同步了', st.user.name, '林沐');

  console.log('\n── 4. 本地引擎：一句话落成日程 ──');
  const ans = offline.respond('30 秒后提醒我写调研报告', st, {});
  eq('返回一条日程', (ans.reminders || []).length, 1);
  eq('标题是「写调研报告」', ans.reminders[0].title, '写调研报告');
  ok('交付物当场生成', !!ans.reminders[0].payload && ans.reminders[0].payloadStatus === 'local');
  ok('而且说的就是这件事（调研报告）', /调研/.test(JSON.stringify(ans.reminders[0].payload)));
  ok('登记日程的这一轮不再追问别的', !/落在哪个方向/.test(ans.text));

  console.log('\n── 5. 强制离线：有 Key 也不走网络 ──');
  ok('SHERLOT_OFFLINE=1 时引擎判为不可用', llm.available() === false);
  store.run(store.DEFAULT_ID, () => { store.get().config.apiKey = 'sk-demo-fake-key-for-test-only'; });
  ok('就算配了 Key，演示模式仍然走本地', llm.available() === false);
  delete process.env.SHERLOT_OFFLINE;
  ok('取消离线开关后 Key 立刻生效', llm.available() === true);
  process.env.SHERLOT_OFFLINE = '1';

  console.log('\n── 6. 演示入口：不会指到真档案 ──');
  const bad = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'demo.js')], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { SHERLOT_DATA: path.join(ROOT, 'data'), SHERLOT_NO_OPEN: '1' }),
    encoding: 'utf8',
    timeout: 15000
  });
  eq('把演示目录指到 data/ 会直接退出', bad.status, 1);
  ok('并且说清了为什么', /不能用真实档案目录/.test(String(bad.stderr || '')));

  for (const f of ['start-demo.bat', 'start-demo.sh']) {
    const p = path.join(ROOT, f);
    ok(f + ' 在仓库里', fs.existsSync(p));
    ok(f + ' 调的是 scripts/demo.js', fs.existsSync(p) && /scripts[\\/]demo\.js/.test(fs.readFileSync(p, 'utf8')));
  }
  const pack = fs.readFileSync(path.join(ROOT, 'scripts', 'pack.js'), 'utf8');
  ok('打包清单带上了演示脚本', /scripts\/demo\.js/.test(pack) && /scripts\/demo-seed\.js/.test(pack));
  ok('打包清单带上了演示启动器', /start-demo\.bat/.test(pack) && /start-demo\.sh/.test(pack));
  const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  ok('data-demo/ 不进版本库', /^data-demo\/$/m.test(ignore));

  console.log('\n' + '─'.repeat(46));
  console.log(fail ? '✗ 演示模式：' + pass + ' 过 / ' + fail + ' 挂' : '✓ 演示模式：' + pass + ' 项全部通过');

  store.dispose();
  try { fs.rmSync(TMP_DATA, { recursive: true, force: true }); } catch (_) { }
  process.exit(fail ? 1 : 0);
})();

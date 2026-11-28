'use strict';
/**
 * 局内旁路（不上账）的自测
 * 核心承诺只有一句：开着它聊完之后，档案文件一个字节都不能变。
 * 全部跑在临时目录里，绝不碰真档案。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), 'sherlot-eph-test-' + Date.now().toString(36));
process.env.SHERLOT_DATA = DIR;
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

const store = require('../lib/store');
const prompts = require('../lib/prompts');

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

const stateFile = id => path.join(DIR, 'assistants', id, 'state.json');
const readState = id => fs.readFileSync(stateFile(id), 'utf8');

console.log('\n── 1. 默认是关的 ──');
const A = store.createAssistant({ name: '甲助手', gender: 'male', style: 'pro', userName: '小王' });
eq('新档案默认不在旁路', store.run(A.id, () => store.isEphemeral()), false);
const info0 = store.run(A.id, () => store.publicState().ephemeral);
eq('publicState 里带旁路信息', typeof info0, 'object');
eq('默认关', info0.on, false);
eq('默认没有残留对话', info0.messages.length, 0);

console.log('\n── 2. 开着聊：消息只进内存，档案不动 ──');
let before = '';
store.run(A.id, () => {
  const st = store.get();
  const n0 = st.messages.length;
  const stats0 = st.stats.messages;
  const clues0 = st.clues.length;
  before = readState(A.id);

  const on = store.setEphemeral(true);
  eq('打开成功', on.on, true);
  ok('有开始时间', !!on.since);

  const m1 = store.addMessage({ role: 'user', content: '我最近在准备考研，别记' });
  const m2 = store.addMessage({ role: 'sherlot', content: '好，这一轮不记。', engine: 'llm' });
  eq('带 eph 标记', m1.eph === true && m2.eph === true, true);
  eq('用户消息没进档案', st.messages.length, n0);
  eq('档案消息计数没变', st.stats.messages, stats0);
  eq('线索没变', st.clues.length, clues0);
  eq('旁路里攒下两条', store.ephMessages().length, 2);
  eq('顺序对', store.ephMessages().map(m => m.role).join(','), 'user,sherlot');

  const after = readState(A.id);
  ok('state.json 一个字节都没变', after === before, after.length + ' vs ' + before.length);

  const ps = store.publicState();
  eq('前端拿得到这两条', ps.ephemeral.messages.length, 2);
  eq('档案消息仍是空的', ps.messages.length, n0);
});

console.log('\n── 3. 旁路里做出来的文件：能下载，但不登记 ──');
store.run(A.id, () => {
  const docs0 = store.get().docs.length;
  const d = store.addDoc({ kind: 'word', name: '临时.docx', path: 'C:/tmp/临时.docx', bytes: 1200 });
  ok('返回了文档 id', !!d.id);
  eq('带 eph 标记', d.eph === true, true);
  eq('档案的文档清单没变', store.get().docs.length, docs0);
  ok('当前还能按 id 取到', !!store.getDoc(d.id));
  ok('state.json 仍然没变', readState(A.id) === before);
});

console.log('\n── 4. 只影响当前这个助手 ──');
const B = store.createAssistant({ name: '乙助手' });
eq('另一个助手仍是关的', store.run(B.id, () => store.isEphemeral()), false);
store.run(B.id, () => {
  const n0 = store.get().messages.length;
  store.addMessage({ role: 'user', content: '这句话要记账' });
  eq('乙助手照常记账', store.get().messages.length, n0 + 1);
});
eq('甲助手还在旁路', store.run(A.id, () => store.isEphemeral()), true);

console.log('\n── 5. 关掉即焚：那段对话不留，档案还是原样 ──');
store.run(A.id, () => {
  const off = store.setEphemeral(false);
  eq('关掉成功', off.on, false);
  eq('内存里清空', store.ephMessages().length, 0);
  eq('前端也看不到了', store.publicState().ephemeral.messages.length, 0);
  ok('档案没被补写', readState(A.id) === before);
  const raw = JSON.parse(readState(A.id));
  eq('档案里没有 ephemeral 这个字段', raw.ephemeral, undefined);
  eq('档案消息仍为空', raw.messages.length, 0);
});

console.log('\n── 6. 服务重启＝旁路自动关闭，且不留痕 ──');
store.run(A.id, () => {
  store.setEphemeral(true);
  store.addMessage({ role: 'user', content: '这句只在这次进程里存在' });
});
const { execFileSync } = require('child_process');
const out = execFileSync(process.execPath, ['-e', `
  const store = require('./lib/store');
  const on = store.run('${A.id}', () => store.isEphemeral());
  const s = store.run('${A.id}', () => store.publicState());
  console.log(JSON.stringify({ on, msgs: s.messages.length, ephMsgs: s.ephemeral.messages.length }));
  store.dispose();
`], { cwd: path.join(__dirname, '..'), env: Object.assign({}, process.env, { SHERLOT_DATA: DIR }), encoding: 'utf8' });
const cold = JSON.parse(out.trim().split('\n').pop());
eq('重启后是关的', cold.on, false);
eq('档案消息没多', cold.msgs, 0);
eq('旁路对话没留下', cold.ephMsgs, 0);
ok('冷启动后磁盘上的档案还是原样', readState(A.id) === before);
store.run(A.id, () => store.setEphemeral(false));

console.log('\n── 7. 旁路提示词：只剩说话和动手 ──');
const stA = store.run(A.id, () => store.get());
const bp = prompts.buildBypass(stA, { toolBlock: '【工具】查到了：明天晴。', fileBlock: '' });
ok('人格块还在（开头是【你是谁】）', bp.indexOf('【你是谁】') === 0, bp.slice(0, 20));
ok('用的是这个助手的名字', /你是 甲助手/.test(bp));
ok('风格还在', bp.includes('严谨专业') || bp.includes('【这一条压过所有默认语气'));
ok('明说本子合上了', bp.includes('本子合上了'));
ok('不拆词', bp.includes('不拆词'));
ok('不画像', bp.includes('不画像'));
ok('不承诺记住', bp.includes('不承诺'));
ok('提醒要说清不会响铃', bp.includes('不会到点响铃'));
ok('工具块进去了', bp.includes('查到了：明天晴'));
ok('没工具时给兜底句', prompts.buildBypass(stA, {}).includes('这一轮没有调用工具'));
ok('不带读人那一套', !bp.includes('【怎么读人'));
ok('不带用户画像', !bp.includes('用户画像（你的笔记本'));
ok('不带未完成日程', !bp.includes('未完成日程'));
ok('不带追问规矩', !bp.includes('【要不要追问】'));
ok('不带现场勘查', !bp.includes('现场勘查'));

console.log('\n── 8. 正常模式的提示词没被带跑 ──');
const sys = prompts.buildSystem(stA, {});
ok('正常模式仍然读人', sys.includes('【怎么读人'));
ok('正常模式仍然带画像', sys.includes('用户画像（你的笔记本'));

console.log('\n── 9. 没有模型时，本地引擎也不假装记账 ──');
const offline = require('../lib/offline');
const bare = { persona: { name: '夏洛特', style: 'concise', gender: 'female' }, clues: [], reminders: [], messages: [] };
const r1 = offline.respond('提醒我明天九点交报告', bare, { eph: true });
ok('不说"记下了"', !/记下|记住|已登记/.test(r1.text), r1.text);
ok('说清到点不会响', r1.text.includes('不会响'), r1.text);
eq('也不产出日程对象', r1.reminders.length, 0);
const r2 = offline.respond('你好', bare, { eph: true });
ok('问候不催着记账', !/要记什么/.test(r2.text), r2.text);
ok('正常模式仍会记账', offline.respond('提醒我明天九点交报告', bare).reminders.length === 1);

try { store.flush(); } catch (_) { }
try { store.dispose(); } catch (_) { }
try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (_) { }

console.log('\n' + (fail ? '✗ ' : '✓ ') + pass + ' 项通过' + (fail ? '，' + fail + ' 项失败' : '，全部通过'));
process.exit(fail ? 1 : 0);

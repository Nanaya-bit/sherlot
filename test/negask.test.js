'use strict';
/**
 * 问句里的否定词，不是在"停止记录"
 *
 * 真问题：
 *   「明天不用上班吗？」「你是不是不喜欢吃辣？」「这个不吃行不行？」
 *   这些句子里有"不/没/别"，也确实带着时间词，于是被判成"他改了账"——
 *   接着回一句"好，这条不往档案里记。"他要的答案一个字没有，
 *   模型连开口的机会都没有。
 *
 * 现在分两件事看：
 *   ① 带否定词的问句 = 在问 → 交给问句层/模型答，绝不回收条、绝不删账；
 *   ② 问句里明摆着让我动手（"能帮我取消明天的会吗"）= 托付 → 照旧撤/改；
 *   ③ 反过来的也要防：「能不能不要取消明天的会？」「为什么不能取消？」
 *      不是"取消"，别读反了。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-negask-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;

const correct = require('../lib/correct');
const offline = require('../lib/offline');
const ask = require('../lib/ask');
const doubt = require('../lib/doubt');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

// 2026-11-23 周一 早上八点
const NOW = new Date('2026-11-23T08:00:00+08:00');
const ymd = d => {
  const x = new Date(d);
  return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
};

function rem(id, title, due) {
  return { id, title, dueAt: new Date(due).toISOString(), done: false, leadMinutes: null };
}
const BASE = () => ({
  reminders: [
    rem('r1', '交报告', '2026-11-24T09:00:00+08:00'),
    rem('r2', '开会', '2026-11-24T15:00:00+08:00')
  ],
  clues: [
    { id: 'c1', dim: 'location', kind: 'fact', title: '常驻上海', detail: '地标指向' },
    { id: 'c2', dim: 'taste', kind: 'fact', title: '喜欢吃辣', detail: '多次提到' }
  ]
});
/** 收条：这两句本来是"停止记录"的回话，问句里一句都不该出现 */
const RECEIPT = /不往档案里记|不往日程里记|先不记了|先没动|没有「.*」这条/;

/* ------------------------------------------------------------------ */
console.log('\n① 带否定词的问句：认成"在问"，不是"在撤"');
/* ------------------------------------------------------------------ */

const ASKS = [
  '明天不用上班吗？',
  '明天不开会吗？',
  '你是不是不喜欢吃辣？',
  '这个不吃行不行？',
  '我不喜欢吃辣，有什么推荐吗？',
  '明天不用提醒我了吗？',
  '我不能去吗？',
  '不去行不行？',
  '最近不想上班，怎么办？',
  '今天不想出门，有什么电影推荐？',
  '明天是不是不用开会？',
  // 没有问号、没有"吗"，也是在问：问的是"那我该…"
  '我不喜欢吃辣，推荐点什么',
  '我不吃辣，有什么能吃',
  '我不喝咖啡，喝什么好'
];
for (const t of ASKS) {
  const p = correct.plan(t, BASE(), NOW);
  ok('「' + t + '」不接成纠正', correct.isCorrection(t) === false, correct.isCorrection(t));
  ok('「' + t + '」不拦成"停止记录"', p === null, p && p.line);
  if (p && p.line) ok('「' + t + '」不吐收条', !RECEIPT.test(p.line), p.line);
}

{
  const p = correct.plan('我不在上海', { reminders: [], clues: [] }, NOW);
  ok('收条那句本来长这样：「好，这条不往档案里记。」', p && p.line === '好，这条不往档案里记。', p && p.line);
  const q = correct.plan('我不在上海吗？', { reminders: [], clues: [] }, NOW);
  ok('同一句加个问号就成了问句，不该再吐收条', q === null, q && q.line);
}

/* ------------------------------------------------------------------ */
console.log('\n② 问句里是在托付：照样撤、照样改');
/* ------------------------------------------------------------------ */

{
  const p = correct.plan('能帮我取消明天的会吗？', BASE(), NOW);
  ok('「能帮我取消…吗」真的撤', p && p.kind === 'schedule' && p.acts[0] && p.acts[0].op === 'delete', p && p.line);
  eq('撤的是"开会"（不是那句客套洗出来的怪词）', p && p.acts[0] && p.acts[0].id, 'r2');

  const p2 = correct.plan('能不能把明天的会取消？', BASE(), NOW);
  eq('「能不能把…取消」也撤', p2 && p2.acts[0] && p2.acts[0].id, 'r2');
  ok('话里说的是那件事，不是「不能会」', p2 && /开会/.test(p2.line), p2 && p2.line);

  // 改期得知道改哪一条：只留一条，才轮得到"改成哪天"
  const one = { reminders: [BASE().reminders[0]], clues: [] };
  const p3 = correct.plan('可以改到后天吗？', one, NOW);
  ok('「可以改到后天吗」真的改', p3 && p3.kind === 'schedule' && p3.acts[0] && p3.acts[0].op === 'move', p3 && p3.line);
  eq('改到 11-25', p3 && p3.acts[0] && ymd(p3.acts[0].patch.dueAt), '2026-11-25');

  const p4 = correct.plan('能改到后天吗？', one, NOW);
  eq('「能改到后天吗」也认', p4 && p4.acts[0] && p4.acts[0].id, 'r1');

  // 好几条又没点名：宁可问一句"哪一条"，也不替他猜
  const p5 = correct.plan('可以改到后天吗？', BASE(), NOW);
  ok('好几条没点名 → 问哪一条，不乱改', p5 && p5.kind === 'schedule' && !(p5.acts || []).length && /哪一条/.test(p5.line), p5 && p5.line);
}

/* ------------------------------------------------------------------ */
console.log('\n③ 别读反：「不要取消」「为什么不能取消」不是取消');
/* ------------------------------------------------------------------ */

{
  const st = BASE();
  const p = correct.plan('能不能不要取消明天的会？', st, NOW);
  eq('「能不能不要取消」不动手', p, null);
  eq('那条会还在', st.reminders.length, 2);
  eq('「为什么不能取消这个提醒？」只是在问', correct.plan('为什么不能取消这个提醒？', st, NOW), null);
  eq('「不能取消吗？」也只是在问', correct.plan('不能取消吗？', st, NOW), null);
  eq('「取消明天的会吗？」还是在问', correct.plan('取消明天的会吗？', st, NOW), null);
  eq('「凭什么删我的日程？」是在质问', correct.plan('凭什么删我的日程？', st, NOW), null);
}

/* ------------------------------------------------------------------ */
console.log('\n④ 问句走到答话那一层：有答案，不是收条');
/* ------------------------------------------------------------------ */

{
  const st = { reminders: [rem('r2', '开会', '2026-11-25T15:00:00+08:00')], clues: [] };
  const qa = ask.turn('明天不开会吗？', st, NOW);
  ok('本地问句层接住了「明天不开会吗」', qa && qa.line, qa && qa.line);
  ok('答的是日程，不是"不往日程里记"', qa && !RECEIPT.test(qa.line), qa && qa.line);
  eq('问的是外面的知识就不硬答', ask.turn('明天不用上班吗？', st, NOW), null);
}

/* ------------------------------------------------------------------ */
console.log('\n⑤ 挂起时反问一句：别把挂起撤了');
/* ------------------------------------------------------------------ */

{
  const pend = Object.assign({ askedAt: NOW.toISOString() },
    offline.clockAsk('明天交报告', NOW));
  ok('先挂着一个"几点"', pend && pend.need === 'clock', pend && pend.question);

  const r = offline.resolvePending(pend, '不用管几点，先记着行不行？', NOW);
  ok('反问不算反悔', !(r && r.cancel), r && r.line);
  const r2 = offline.resolvePending(pend, '取消了吗？', NOW);
  ok('「取消了吗？」也不是反悔', !(r2 && r2.cancel), r2 && r2.line);
  const r3 = offline.resolvePending(pend, '算了', NOW);
  ok('真反悔照旧撤', r3 && r3.cancel === true, r3 && r3.line);
  const r4 = offline.resolvePending(pend, '不用了', NOW);
  ok('「不用了」照旧撤', r4 && r4.cancel === true, r4 && r4.line);
  const r5 = offline.resolvePending(pend, '九点', NOW);
  ok('老老实实答"九点"照样落库', r5 && r5.reminder, r5 && r5.line);
}

/* ------------------------------------------------------------------ */
console.log('\n⑥ 真否定陈述照旧：别为了修问句把撤销弄丢');
/* ------------------------------------------------------------------ */

{
  const st = BASE();
  ok('「明天不用交报告」还是纠正', correct.isCorrection('明天不用交报告'));
  const p = correct.plan('明天不用交报告', st, NOW);
  eq('照旧撤掉交报告', p && p.acts[0] && p.acts[0].id, 'r1');
  ok('「别提醒我了」还是纠正', correct.isCorrection('别提醒我了'));
  ok('「我不在上海」还是纠正', correct.isCorrection('我不在上海'));
  const p2 = correct.plan('我不在上海', { reminders: [], clues: [{ id: 'c1', dim: 'location', kind: 'fact', title: '常驻上海' }] }, NOW);
  eq('照旧划掉那条位置线索', p2 && p2.acts[0] && p2.acts[0].op, 'forget');
  eq('「明天不用上班」还是什么都不记',
    correct.plan('明天不用上班', { reminders: [BASE().reminders[0]], clues: [] }, NOW), null);
  ok('「拒绝回答」还是拒绝回答，不当撤销', !correct.isCorrection('拒绝回答'));
}

/* ------------------------------------------------------------------ */
console.log('\n⑦ 质疑仍归质疑，不被问句这层吞掉');
/* ------------------------------------------------------------------ */

{
  ok('「你是不是记错了？」还是质疑', doubt.isDoubt('你是不是记错了？'));
  eq('质疑不进纠正层', correct.plan('你是不是记错了？', BASE(), NOW), null);
  ok('「你是不是不喜欢吃辣？」不是质疑', !doubt.isDoubt('你是不是不喜欢吃辣？'));
}

/* ------------------------------------------------------------------ */
console.log('\n⑧ 接线：纠正层在模型之前，问句必须放行');
/* ------------------------------------------------------------------ */

{
  const SV = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const atFix = SV.indexOf('correct.plan(text, st');
  const atAsk = SV.indexOf('ask.turn(text, st');
  const atLlm = SV.indexOf('agent.decide(text, st, ctx.mood)');
  ok('server 先过纠正层', atFix > 0);
  ok('纠正层放行之后还有本地问句层', atAsk > atFix);
  ok('再往后才是模型', atLlm > atAsk);
  const SRC = fs.readFileSync(path.join(__dirname, '..', 'lib', 'correct.js'), 'utf8');
  ok('纠正层自己带问句闸', /if \(isAsking\(t\)\) return null/.test(SRC));
  ok('问句闸排在否定分支之前', SRC.indexOf('if (isAsking(t)) return null') < SRC.indexOf('const explicit = FIX.test(t)'));
  const OFF = fs.readFileSync(path.join(__dirname, '..', 'lib', 'offline.js'), 'utf8');
  ok('挂起那条也带问句闸', /CANCEL\.test\(t\).*isAsking\(t\)/.test(OFF));
}

/* ------------------------------------------------------------------ */
console.log('\n⑨ 闸门：被否掉的"提醒我"不是托付');
/* ------------------------------------------------------------------ */

{
  const fs2 = require('../lib/agenda');
  ok('「明天不用提醒我了吗？」不是在托付', !fs2.analyze('明天不用提醒我了吗？').demand);
  eq('闸门不收它当日程', fs2.storable('明天不用提醒我了吗？'), false);
  eq('也不会替它问"几点"', offline.clockAsk('明天不用提醒我了吗？', NOW), null);
  ok('不追着问，就不会多出一条叫"不用了吗"的挂起',
    offline.clockAsk('明天不用提醒我了吗？', NOW) === null);

  ok('「明天不用提醒我了」也不是托付', !fs2.analyze('明天不用提醒我了').demand);
  eq('但它是撤销，交给纠正层（见 ⑥）',
    correct.plan('明天不用提醒我了', { reminders: [BASE().reminders[1]], clues: [] }, NOW).acts.length, 1);

  // 真催我记的不能误伤
  ok('「别忘了提醒我」还是托付', fs2.analyze('别忘了提醒我明天下午三点开会').demand);
  ok('「能不能提醒我一下」还是托付', fs2.analyze('能不能提醒我一下明天三点开会').demand);
  ok('「能不能别提醒我」不是托付', !fs2.analyze('能不能别提醒我').demand);
  ok('「提醒我明天三点开会」照旧是托付', fs2.analyze('提醒我明天下午三点开会').demand);
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log('\n' + (fail ? '✗' : '✓') + ' 问句里的否定：' + pass + ' 项通过，' + fail + ' 项失败');
process.exit(fail ? 1 : 0);

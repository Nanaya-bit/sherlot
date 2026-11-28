'use strict';
/**
 * 出气的话，不是待办
 *
 * 真问题（截图）：
 *   「不要啊，不想考高数」——一句抱怨。它带着否定、没有问号，
 *   先被纠正层当成"他在撤哪一条"，回一句"好，这条不往档案里记"；
 *   更常见的是落进"困扰"形状，进一步询问一口气问三句：
 *   「不要啊 不想考高数」这事，是从什么时候开始的？现在最卡的是哪一步？试过什么办法吗？
 *   对正在出气的人，这是问卷。他要的是有人接一句，不是被采访。
 *
 * 现在：短、只有态度、没有那件具体的事、也没让你帮忙 → 认成"发泄"，
 * 三层一起让开：不记日程、不吐收条、不挂三问。
 *   - 有具体事（"和室友吵架了""论文写不下去"）照旧问；
 *   - 有明确诉求（"不想去公司，帮我写个请假条"）照旧办。
 */
const fs = require('fs');
const path = require('path');

const vent = require('../lib/vent');
const deepen = require('../lib/deepen');
const correct = require('../lib/correct');
const agenda = require('../lib/agenda');
const offline = require('../lib/offline');
const mood = require('../lib/mood');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

const NOW = new Date('2026-11-26T23:15:00+08:00');
function BASE() {
  return {
    reminders: [
      { id: 'r1', title: '大物预实验报告', dueAt: '2026-11-26T20:00:00+08:00', done: false },
      { id: 'r2', title: '高数考试', dueAt: '2026-11-27T13:30:00+08:00', done: false }
    ],
    clues: [], messages: [], moods: [], deep: null
  };
}

/* ------------------------------------------------------------------ */
console.log('\n① 认得出：短、只有态度');
/* ------------------------------------------------------------------ */

for (const t of [
  '不要啊，不想考高数',
  '不想考高数',
  '我不想考了',
  '烦死了',
  '好累啊',
  '算了，不干了',
  '无语',
  '明天还要考高数，好烦'
]) {
  ok('「' + t + '」是出气', vent.isVent(t), t);
}

/* ------------------------------------------------------------------ */
console.log('\n② 不误伤：有具体事、有诉求、够长的，都不算');
/* ------------------------------------------------------------------ */

for (const t of [
  '和室友吵架了',
  '论文写不下去，好烦',
  '昨天失眠了',
  '不想去公司，帮我写个请假条',
  '这个功能怎么实现',
  '帮我列个复习计划',
  '不想活了'   // 自伤不归这一层，交给危机识别
]) {
  ok('「' + t + '」不按出气处理', !vent.isVent(t), t);
}

/* ------------------------------------------------------------------ */
console.log('\n③ 不挂三问：截图那句不再变成问卷');
/* ------------------------------------------------------------------ */

{
  const t = '不要啊，不想考高数';
  const m = mood.read(t, { now: NOW });
  const d = deepen.plan(t, BASE(), { now: NOW, mood: m });
  eq('三问不出现', d, null);
  eq('日程闸门也不收', agenda.storable(t), false);
  eq('不替它问几点', offline.clockAsk(t, NOW), null);

  const d2 = deepen.plan('不想考高数', BASE(), { now: NOW, mood: mood.read('不想考高数', { now: NOW }) });
  eq('单独一句"不想考高数"也不问', d2, null);

  const d3 = deepen.plan('和室友吵架了', BASE(), { now: NOW, mood: mood.read('和室友吵架了', { now: NOW }) });
  ok('但"和室友吵架了"照旧问（那是具体的事）', !!(d3 && d3.asks && d3.asks.length), d3 && d3.asks);
  ok('问的是"从什么时候开始"', /从什么时候开始/.test(d3.asks[0]), d3.asks[0]);
}

/* ------------------------------------------------------------------ */
console.log('\n④ 不吐收条：不再回"好，这条不往档案里记"');
/* ------------------------------------------------------------------ */

{
  for (const t of ['不想考高数', '我不想考了', '烦死了', '算了，不干了']) {
    eq('「' + t + '」纠正层不接', correct.plan(t, BASE(), NOW), null);
  }
  // 真撤销不能一起挡掉
  const one = { reminders: [BASE().reminders[1]], clues: [] };
  ok('「明天不用提醒我了」照旧撤',
    (correct.plan('明天不用提醒我了', one, NOW) || { acts: [] }).acts.length === 1);
}

/* ------------------------------------------------------------------ */
console.log('\n⑤ 接线：不挂卡、不吞上一问');
/* ------------------------------------------------------------------ */

{
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  ok('引入了 vent', /require\('\.\/lib\/vent'\)/.test(src));
  ok('这一轮算出了 ventFirst', /const ventFirst = /.test(src));
  ok('出气时不问"几点"', /&& !doubtFirst && !ventFirst && !factFirst\)/.test(src));
  ok('出气时上一问作废', /if \(ventFirst && !doubtFirst\)/.test(src) && /store\.clearPending\(\)/.test(src));
  ok('模型想挂的追问卡也不挂', /ctx\.vent/.test(src) && /\|\| ctx\.vent/.test(src));

  const pr = fs.readFileSync(path.join(__dirname, '..', 'lib', 'prompts.js'), 'utf8');
  ok('提示词里有"他在出气，不是在交任务"', /他在出气，不是在交任务/.test(pr));
  ok('提示词里不许把不想读成能扛', /别把"不想"读成"能扛"/.test(pr));
  ok('提示词里纯发泄不写日程', /纯发泄.*不写 reminders/.test(pr));
}

console.log('\n' + (fail ? '✗' : '✓') + ' 出气的话：' + pass + ' 项通过，' + fail + ' 项失败');
process.exit(fail ? 1 : 0);

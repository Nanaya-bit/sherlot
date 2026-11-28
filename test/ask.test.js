'use strict';
/**
 * 问句
 *
 * 盯的是这个真问题：
 *   「我明天有安排吗」「这周还剩几件」「你记得我喜欢什么吗」——
 *   以前一律被当成闲聊，回一句"记下了"。他问的是自己日历上的事，
 *   答案就在档案里，却还得自己去翻。
 *
 * 现在的规矩：
 *   1. 认得出是在问（问号、吗/呢、疑问词），但"提醒我…吗"是托付，不是打听；
 *   2. 日程类的问题照着 reminders 答：某一天、某一段、还剩几件、哪天最空、某件事几点；
 *   3. 画像类的问题照着 clues 答，答不出就说没有；
 *   4. 档案答不了的（天气、外面的知识）返回 null，交给模型——不硬编；
 *   5. 问句不落日程。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-ask-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;

const store = require('../lib/store');
const offline = require('../lib/offline');
const ask = require('../lib/ask');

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

const ST = () => ({
  reminders: [
    { id: 'r1', title: '交报告', dueAt: '2026-11-24T09:00:00+08:00', leadMinutes: 30, done: false },
    { id: 'r2', title: '开会', dueAt: '2026-11-25T15:00:00+08:00', leadMinutes: null, done: false },
    {
      id: 'r3', title: '交房租', dueAt: '2026-11-26T00:00:00+08:00',
      untilAt: '2026-11-26T23:59:59.999+08:00', vague: true, done: false
    }
  ],
  clues: [
    { id: 'c1', dim: 'identity', kind: 'inference', title: '上海高校在读', confidence: 0.82 },
    { id: 'c2', dim: 'interest', kind: 'fact', title: '嗜甜', confidence: 0.9 }
  ]
});

/* ------------------------------------------------------------------ */
console.log('\n① 认得出是在问');
/* ------------------------------------------------------------------ */

['我明天有安排吗', '这周有什么', '明天几点开会？', '我还剩几件事', '哪天最空',
  '我什么时候交报告', '你记得我喜欢什么吗', '今天几号', '明天有空吗', '我还有事吗？'
].forEach(t => ok('「' + t + '」是问句', ask.isQuestion(t)));

['明天要交报告', '我明天九点开会', '今天好累', '帮我写一份报告', '明天不用交报告',
  '提醒我明天九点交报告', '能提醒我明天九点交报告吗'
].forEach(t => ok('「' + t + '」不是打听', !ask.isQuestion(t)));

/* ------------------------------------------------------------------ */
console.log('\n② 某一天：有什么、空不空');
/* ------------------------------------------------------------------ */

{
  const st = ST();
  const r = ask.turn('我明天有安排吗', st, NOW);
  ok('明天有安排 → 列出那一条', r && r.kind === 'day', r && r.line);
  ok('说清是几点、什么事', /09:00/.test(r.line) && /交报告/.test(r.line), r.line);
  ok('只报那一天，不把后天的会拖进来', !/开会/.test(r.line), r.line);

  const r2 = ask.turn('明天有空吗', st, NOW);
  ok('"有空吗"也答日程', r2 && r2.kind === 'day', r2 && r2.line);

  const r3 = ask.turn('今天有安排吗', { reminders: st.reminders, clues: [] }, NOW);
  ok('今天空着就直说', r3 && /空着/.test(r3.line), r3 && r3.line);

  const r4 = ask.turn('后天几点开会？', st, NOW);
  ok('问某件事 → 直接给那件事', r4 && r4.kind === 'item', r4 && r4.line);
  ok('说清在哪天几点', /后天/.test(r4.line) && /15:00/.test(r4.line), r4.line);

  const r5 = ask.turn('明天几点开会？', st, NOW);
  ok('会不在明天就说没有', r5 && /没有「开会」/.test(r5.line), r5 && r5.line);
  ok('顺便说清明天有什么', /交报告/.test(r5.line), r5.line);

  const r6 = ask.turn('明天有什么', st, NOW);
  ok('"明天有什么"也答日程', r6 && r6.kind === 'day', r6 && r6.line);
}

/* ------------------------------------------------------------------ */
console.log('\n③ 一段、几件、哪天最空');
/* ------------------------------------------------------------------ */

{
  const st = ST();
  const r = ask.turn('这周有什么', st, NOW);
  ok('这一周 → 整段列出来', r && r.kind === 'span', r && r.line);
  ok('三件都在', /交报告/.test(r.line) && /开会/.test(r.line) && /交房租/.test(r.line), r.line);
  ok('占位那条标明"还没定几点"', /还没定几点/.test(r.line), r.line);

  const r2 = ask.turn('我还剩几件事', st, NOW);
  ok('还剩几件 → 先报数', r2 && r2.kind === 'count' && /还有 3 件/.test(r2.line), r2 && r2.line);

  const r3 = ask.turn('哪天最空', st, NOW);
  ok('哪天最空 → 真算一遍', r3 && r3.kind === 'free', r3 && r3.line);
  ok('今天没有安排，就是今天最空', /今天/.test(r3.line), r3.line);

  const r4 = ask.turn('下周有安排吗', st, NOW);
  ok('下周空着就直说', r4 && /没有安排/.test(r4.line), r4 && r4.line);

  const done = { reminders: st.reminders.map(r => Object.assign({}, r, { done: true })), clues: [] };
  const r5 = ask.turn('我还剩几件事', done, NOW);
  ok('都做完了就报零', r5 && /一件都没剩/.test(r5.line), r5 && r5.line);
}

/* ------------------------------------------------------------------ */
console.log('\n④ 某一件事：什么时候、几点');
/* ------------------------------------------------------------------ */

{
  const st = ST();
  const r = ask.turn('我什么时候交报告', st, NOW);
  ok('按事项名找到', r && r.kind === 'item', r && r.line);
  ok('给了日子和钟点', /明天/.test(r.line) && /09:00/.test(r.line), r.line);
  ok('说了提前多久提醒', /提前 30 分钟/.test(r.line), r.line);

  const r2 = ask.turn('交报告几点', st, NOW);
  ok('省略"我什么时候"也认', r2 && r2.kind === 'item', r2 && r2.line);

  const r3 = ask.turn('我什么时候交论文', st, NOW);
  ok('问的事没记过 → 不硬编', r3 === null || r3.kind === 'all', r3 && r3.line);
}

/* ------------------------------------------------------------------ */
console.log('\n⑤ 画像与日期');
/* ------------------------------------------------------------------ */

{
  const st = ST();
  const r = ask.turn('你记得我喜欢什么吗', st, NOW);
  ok('口味问题只答口味', r && r.kind === 'profile', r && r.line);
  ok('答的是嗜甜', /嗜甜/.test(r.line), r.line);
  ok('不说身份那两条', !/上海高校/.test(r.line), r.line);

  const r2 = ask.turn('我是什么人', st, NOW);
  ok('"我是什么人"按置信度报几条', r2 && r2.kind === 'profile', r2 && r2.line);

  const r3 = ask.turn('你记得我喜欢什么吗', { reminders: [], clues: [] }, NOW);
  ok('档案空着就说空着', r3 && /空着|攒了 0 条/.test(r3.line), r3 && r3.line);

  // "在哪读书"里有"在哪"，但问的是学历不是住址——不能因为这个"在哪"就去翻位置栏
  const edu = ST();
  const r5 = ask.turn('你记得我在哪读书吗', edu, NOW);
  ok('"在哪读书"问的是学历，不是住址', r5 && /上海高校/.test(r5.line), r5 && r5.line);
  ok('不会答成"位置这一栏空着"', r5 && !/位置.*空着/.test(r5.line), r5 && r5.line);

  const r6 = ask.turn('我住哪', edu, NOW);
  ok('"我住哪"才是问位置', r6 && r6.kind === 'profile', r6 && r6.line);
  ok('位置栏空着就直说位置空着', r6 && /位置/.test(r6.line) && /空着/.test(r6.line), r6 && r6.line);

  const r7 = ask.turn('我学的什么专业', edu, NOW);
  ok('"什么专业"也归学历', r7 && /上海高校/.test(r7.line), r7 && r7.line);

  const r8 = ask.turn('你记得我是复旦的吗', {
    reminders: [],
    clues: [{ id: 'c9', dim: 'identity', kind: 'fact', title: '复旦', confidence: 0.92 }]
  }, NOW);
  ok('他点名的那条，答得上来', r8 && /复旦/.test(r8.line), r8 && r8.line);

  const r4 = ask.turn('今天几号', st, NOW);
  ok('今天几号答日期', r4 && r4.kind === 'date', r4 && r4.line);
  ok('日期是 11月23日 周一', /11月23日/.test(r4.line) && /周一/.test(r4.line), r4.line);
}

/* ------------------------------------------------------------------ */
console.log('\n⑥ 答不了的就别装');
/* ------------------------------------------------------------------ */

{
  const st = ST();
  ['明天天气怎么样', '这道题怎么解', '你觉得我应该考研吗', '为什么天是蓝的', '明天有什么好吃的'].forEach(t => {
    ok('「' + t + '」交给模型', ask.turn(t, st, NOW) === null);
  });
  ok('普通陈述不接', ask.turn('明天要交报告', st, NOW) === null);
  ok('托付不接（那是要记，不是要问）', ask.turn('提醒我明天九点交报告', st, NOW) === null);
}

/* ------------------------------------------------------------------ */
console.log('\n⑦ 问句不落日程');
/* ------------------------------------------------------------------ */

{
  const st = { persona: {}, reminders: ST().reminders, clues: [], messages: [] };
  ['我明天有安排吗', '这周有什么', '我还剩几件事', '哪天最空'].forEach(t => {
    const r = offline.respond(t, st, { now: NOW });
    eq('「' + t + '」没有变成日程', r.reminders.length, 0);
    ok('「' + t + '」有实际回答', /交报告|开会|交房租|空|件|没有/.test(r.text), r.text);
  });

  const r = offline.respond('不是明天，是后天的会议提醒删掉', st, { now: NOW });
  ok('纠正句也不会被当成新日程', r.reminders.length === 0, r.reminders);
}

/* ------------------------------------------------------------------ */
store.dispose();
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { }
console.log('\n' + (fail ? '✗' : '✓') + ' 问句：' + pass + ' 项通过，' + fail + ' 项失败');
process.exit(fail ? 1 : 0);

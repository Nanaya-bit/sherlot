'use strict';
/**
 * 「我没说自己能吃辣啊」——这不是改口，也不是日程
 *
 * 真问题：
 *   他前一轮被记岔了，回一句带否定的抱怨。句子里没有问号，
 *   "你确定吗""我什么时候说过"这些也都套不上，于是掉进纠正层，
 *   回一句"好，这条不往档案里记"——他要的是"是我记错了"，
 *   拿到的却像在跟他确认"这条不记了"。
 *
 *   模型那头更糟：把这句原样抽成一条线索（标题就是原句），
 *   再补一句"这跟你之前不一样……是这阵子变了，还是我记岔了？"
 *   他本来就在抱怨被记岔，越回越像在审他。
 *
 * 现在这一层做四件事：
 *   ① 认出来：否认自己说过 + 句尾那点抱怨口气；
 *   ② 认错：先认"是我记岔了"，再给台阶，不追问、不记账；
 *   ③ 不落库：以这句为标题的线索不收，日程闸门也不收；
 *   ④ 不吞句：上一问还挂着"几点"，这句也不能被它吞成答案。
 */
const fs = require('fs');
const path = require('path');

const doubt = require('../lib/doubt');
const correct = require('../lib/correct');
const conflict = require('../lib/conflict');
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

// 2026-11-26 周四 下午两点二十
const NOW = new Date('2026-11-26T14:20:00+08:00');
function BASE() {
  return {
    reminders: [{ id: 'r1', title: '开会', dueAt: '2026-11-27T15:00:00+08:00', done: false }],
    clues: [
      { id: 'c1', dim: 'interest', kind: 'fact', title: '不吃辣', detail: '多次提到', confidence: 0.95, slot: 'spicy', value: 'no' }
    ]
  };
}

/* ------------------------------------------------------------------ */
console.log('\n① 认得出：否认自己说过');
/* ------------------------------------------------------------------ */

for (const t of [
  '我没说自己能吃辣啊',
  '我没说自己能吃辣',
  '我又没说过要开会',
  '我没讲过这话',
  '我根本没提过爬山',
  '我压根没提过爬山',
  '我没说过明天要开会'
]) {
  ok('「' + t + '」是在否认', doubt.isDenial(t));
  ok('「' + t + '」也归质疑这一层', doubt.isDoubt(t));
}

/* ------------------------------------------------------------------ */
console.log('\n② 不误伤：讲表达、讲别人、讲自己没做的，都不算');
/* ------------------------------------------------------------------ */

for (const t of [
  '我没说清楚，再来一遍',
  '我没说几点',
  '我没说你',
  '我不说自己是哪里人',
  '他说我没说过',
  '我没打算去',
  '我没吃辣'
]) {
  ok('「' + t + '」不算否认自己说过', !doubt.isDenial(t), t);
}

/* ------------------------------------------------------------------ */
console.log('\n③ 认错：不吐收条、不复读那份"不一样"，也不追问');
/* ------------------------------------------------------------------ */

{
  const r = doubt.plan('我没说自己能吃辣啊', BASE(), NOW, { lastAsst: '你能吃辣吗？' });
  ok('接住了', !!r, r);
  eq('不动档案（kind=none）', r && r.kind, 'none');
  eq('一条动作都不做', r && (r.acts || []).length, 0);
  ok('先认错', /是我记岔了/.test(r.line), r.line);
  ok('说"对不住"', /对不住/.test(r.line), r.line);
  ok('把被记岔的那件事说出来', /能吃辣/.test(r.line), r.line);
  ok('不吐收条', !/不往档案里记/.test(r.line), r.line);
  ok('不复读"这跟你之前不一样"', !/这跟你之前不一样/.test(r.line), r.line);
  eq('整句没有追问', /[?？]/.test(r.line), false);
  ok('给台阶：不想提就算了', /就当我没问/.test(r.line), r.line);
  ok('带"啊"这种口气，多认一句', /让你费劲解释/.test(r.line), r.line);
}

{
  const r = doubt.plan('我没说过要开会', BASE(), NOW, { lastAsst: '明天三点开会？' });
  ok('陈述口气也认错，但不用多那一句', /是我记岔了/.test(r.line) && !/让你费劲解释/.test(r.line), r.line);
  ok('没有问号', !/[?？]/.test(r.line), r.line);
}

{
  const mm = mood.read('烦死了，我没说过要加班', { now: NOW });
  const r = doubt.plan('我没说过要加班', BASE(), NOW, { mood: mm, lastAsst: '那明天加班？' });
  ok('mood 读到情绪时，也补一句软的', /让你费劲解释/.test(r.line), { mood: mm.hit, line: r.line });
}

/* ------------------------------------------------------------------ */
console.log('\n④ 不改口、不当日程、不吐收条');
/* ------------------------------------------------------------------ */

{
  const t = '我没说自己能吃辣啊';
  eq('改口层不接（它不是在报新取值）', conflict.detect(t, BASE(), NOW), null);
  eq('纠正层不接（更不回"不往档案里记"）', correct.plan(t, BASE(), NOW), null);
  eq('日程闸门不收', agenda.storable(t), false);
  eq('也不会替它问"几点"', offline.clockAsk(t, NOW), null);

  eq('「我没说清楚」也不吐收条', correct.plan('我没说清楚，再来一遍', BASE(), NOW), null);
  eq('「我没说几点」也不吐收条', correct.plan('我没说几点', BASE(), NOW), null);
}

/* ------------------------------------------------------------------ */
console.log('\n⑤ 不落库：模型抽的那条"我没说自己能吃辣啊"不收');
/* ------------------------------------------------------------------ */

{
  ok('标题就是这句的，不收', doubt.clueOk({ title: '我没说自己能吃辣啊' }) === false);
  ok('标题是"我又没说过要开会"的，不收', doubt.clueOk({ title: '我又没说过要开会' }) === false);
  ok('标题是"不吃辣"的，照收', doubt.clueOk({ title: '不吃辣' }) === true);
  ok('标题是"口味清淡"的，照收', doubt.clueOk({ title: '口味清淡' }) === true);
  ok('没有标题的，不拦', doubt.clueOk({}) === true);
  ok('空值不炸', doubt.clueOk(null) === true);
}

/* ------------------------------------------------------------------ */
console.log('\n⑥ 接线：挂起不吞句、落库前过一道');
/* ------------------------------------------------------------------ */

{
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  ok('先认质疑，再处理上一问的挂起', /const doubtFirst = /.test(src) && /if \(doubtFirst\) \{/.test(src));
  ok('挂起那块让开了 doubtFirst', /else if \(pend\)/.test(src) && /if \(doubtFirst\) \{/.test(src));
  ok('"几点"这条捷径也挡着质疑句', /&& !doubtFirst\)/.test(src));
  ok('线索落库前过 clueOk', /if \(!doubt\.clueOk\(c\)\) continue;/.test(src));
  ok('质疑层拿到了 mood（好决定要不要多说一句）', /prevUser: prevUserText\(st\), mood: mm/.test(src));
}

/* ------------------------------------------------------------------ */
console.log('\n⑦ 别的质疑句不受影响');
/* ------------------------------------------------------------------ */

{
  const a = doubt.plan('你确定明天有考试吗', BASE(), NOW, { lastAsst: '' });
  ok('「你确定…吗」照旧走日程那条', a && a.kind === 'schedule', a && a.line);
  const b = doubt.plan('我什么时候说过我要去爬山', BASE(), NOW, { lastAsst: '' });
  ok('「我什么时候说过」不认错——它是在要出处，交给老路', !doubt.isDenial('我什么时候说过我要去爬山') && !!b, b && b.line);
  const c = doubt.plan('我哪有说过能吃辣', BASE(), NOW, { lastAsst: '' });
  ok('「我哪有说过」照旧是质疑', !!c, c && c.line);
}

console.log('\n' + (fail ? '✗' : '✓') + ' 否认自己说过：' + pass + ' 项通过，' + fail + ' 项失败');
process.exit(fail ? 1 : 0);

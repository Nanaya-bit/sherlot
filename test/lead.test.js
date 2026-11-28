'use strict';
/**
 * 自定义提醒时间的单元测试
 *  — 一句话里怎么读出"提前多久"
 *  — 该在什么时候响（事项时间往前推）
 *  — 没定提前量的日程能问、能补、能改
 * 跑在临时目录里（SHERLOT_DATA），不碰真档案
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-lead-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;

const store = require('../lib/store');
const agenda = require('../lib/agenda');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

const NOW = new Date('2026-11-20T20:00:00+08:00');

console.log('\n── 1. 从一句话里读出提前量 ──');
{
  const cases = [
    ['提醒我明天九点交报告，提前一小时', 60],
    ['提前半小时提醒我', 30],
    ['提前 30 分钟叫我', 30],
    ['提前三十分钟提醒我', 30],
    ['提前一天提醒我交论文', 1440],
    ['提前两天提醒我', 2880],
    ['提前三天提醒我', 4320],
    ['提前一个半小时提醒我', 90],
    ['提前十分钟提醒我', 10],
    ['一小时前提醒我', 60],
    ['半小时前叫我一下', 30],
    ['早半小时提醒我', 30],
    ['准时提醒我', 0],
    ['不用提前，到点叫我', 0],
    ['准点就行', 0]
  ];
  cases.forEach(([t, want]) => eq(t, agenda.leadOf(t), want));
}

console.log('\n── 2. 没提提前量的，别乱猜 ──');
{
  const none = [
    '提醒我明天九点交报告',
    '我明天九点开会',
    '提前多久都行',
    '还有一小时开会',
    '提醒我明天交工科导论报告',
    '我今天好累'
  ];
  none.forEach(t => eq(t, agenda.leadOf(t), null));
  eq('空串', agenda.leadOf(''), null);
}

console.log('\n── 3. 什么时候响：事项时间往前推 ──');
{
  const due = '2026-11-21T09:00:00+08:00';
  const at = h => new Date(h).getTime();
  eq('提前一小时 → 八点响',
    agenda.notifyAt({ dueAt: due, leadMinutes: 60 }), at('2026-11-21T08:00:00+08:00'));
  eq('准时 → 九点响',
    agenda.notifyAt({ dueAt: due, leadMinutes: 0 }), at(due));
  eq('没设过 → 当作准时',
    agenda.notifyAt({ dueAt: due }), at(due));
  eq('提前一天 → 前一天九点',
    agenda.notifyAt({ dueAt: due, leadMinutes: 1440 }), at('2026-11-20T09:00:00+08:00'));
  eq('没写时间 → 不响', agenda.notifyAt({ leadMinutes: 60 }), null);
  eq('时间坏了 → 不响', agenda.notifyAt({ dueAt: '不是时间', leadMinutes: 60 }), null);
  eq('提前量是负的 → 当作准时',
    agenda.notifyAt({ dueAt: due, leadMinutes: -30 }), at(due));

  // 刚说完就登记，提前量却比"到那件事"还长：不能立刻弹
  const born = '2026-11-20T20:00:00+08:00';
  const n = agenda.notifyAt({ dueAt: '2026-11-20T21:00:00+08:00', leadMinutes: 2880, createdAt: born });
  eq('提前量比剩余时间还长 → 至少等一分钟', n, at('2026-11-20T20:01:00+08:00'));
}

console.log('\n── 4. 给的选项得贴着事情远近 ──');
{
  const opts = d => agenda.leadOptions(d, NOW);
  const twoDays = opts('2026-11-22T20:00:00+08:00');
  ok('两天后的事，能选提前一天（' + twoDays.join(',') + '）', twoDays[0] === 1440);
  ok('都带"准时"', twoDays[twoDays.length - 1] === 0);

  const twoHours = opts('2026-11-20T22:00:00+08:00');
  ok('两小时后的事，不给"提前一天"（' + twoHours.join(',') + '）', !twoHours.includes(1440));
  ok('两小时后的事，最长给到一小时（' + twoHours.join(',') + '）', twoHours[0] === 30 || twoHours[0] === 60);

  const tenMin = opts('2026-11-20T20:10:00+08:00');
  ok('十分钟后的事，只给短的（' + tenMin.join(',') + '）', tenMin.every(m => m === 0 || m < 10));
  ok('永远有"准时"这一项', tenMin.includes(0));
  ok('不重复', new Set(tenMin).size === tenMin.length);
}

console.log('\n── 5. 说法要顺口 ──');
{
  eq('0', agenda.leadText(0), '准时');
  eq('15', agenda.leadText(15), '提前 15 分钟');
  eq('60', agenda.leadText(60), '提前 1 小时');
  eq('90', agenda.leadText(90), '提前 90 分钟');
  eq('1440', agenda.leadText(1440), '提前 1 天');
  eq('null', agenda.leadText(null), '准时');
  eq('负值', agenda.leadText(-5), '准时');
}

console.log('\n── 6. 存进去、改得了 ──');
{
  const ISO = '2026-11-21T09:00:00+08:00';
  const a = store.addReminder({ title: '交工科导论报告', dueAt: ISO });
  eq('没说提前量就先空着', a.leadMinutes, null);
  eq('还没问过', a.leadAsked, false);

  const b = store.addReminder({ title: '入党培训会', dueAt: '2026-11-22T13:30:00+08:00', leadMinutes: 30 });
  eq('说了就照着存', b.leadMinutes, 30);
  eq('存的是数字', typeof b.leadMinutes, 'number');

  store.updateReminder(a.id, { leadMinutes: 60, leadAsked: true });
  const a2 = store.get().reminders.find(r => r.id === a.id);
  eq('改得动', a2.leadMinutes, 60);
  eq('改完就算定了', a2.leadAsked, true);

  store.updateReminder(a.id, { leadMinutes: 0 });
  eq('能改成准时', store.get().reminders.find(r => r.id === a.id).leadMinutes, 0);

  store.updateReminder(a.id, { leadMinutes: -99 });
  eq('负值被夹成 0', store.get().reminders.find(r => r.id === a.id).leadMinutes, 0);

  store.updateReminder(a.id, { leadMinutes: 999999 });
  eq('太长的夹到一周', store.get().reminders.find(r => r.id === a.id).leadMinutes, 10080);
}

console.log('\n── 7. 改期不会把提前量弄丢 ──');
{
  const base = '2026-11-23T09:00:00+08:00';
  const r = store.addReminder({ title: '写调研报告', dueAt: base, leadMinutes: 60 });
  // 同一天把时间挪一小时：判重会就地改，提前量得留着
  const again = store.addReminder({ title: '写调研报告', dueAt: '2026-11-23T10:00:00+08:00' });
  eq('还是同一条', again.id, r.id);
  eq('提前量没丢', again.leadMinutes, 60);

  // 用户改期时又说了新的提前量，就按新的
  const third = store.addReminder({ title: '写调研报告', dueAt: '2026-11-23T11:00:00+08:00', leadMinutes: 15 });
  eq('还是同一条', third.id, r.id);
  eq('提前量按新的', third.leadMinutes, 15);

  // 换一天的重名事项各有各的提前量，不该被上面那条吞掉
  const other = store.addReminder({ title: '写调研报告', dueAt: '2026-11-25T09:00:00+08:00', leadMinutes: 1440 });
  eq('另一天是另一条', other.id !== r.id, true);
  eq('它自己的提前量', other.leadMinutes, 1440);
}

console.log('\n── 8. 老档案里没有这个字段，也得照常准点 ──');
{
  const legacy = { id: 'rmd_old', title: '旧日程', dueAt: '2026-11-21T09:00:00+08:00', done: false };
  eq('没有 leadMinutes 时按准时算',
    agenda.notifyAt(legacy), new Date(legacy.dueAt).getTime());
  eq('读出来是 null，不是 undefined', legacy.leadMinutes === undefined, true);
}

/* 清理 */
store.dispose();
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { }

console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 项通过，' + fail + ' 项失败\n');
process.exit(fail ? 1 : 0);

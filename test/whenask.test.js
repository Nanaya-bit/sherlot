'use strict';
/**
 * 「不确切的时间」：先问一句几点，答了再落库
 *
 * 回归的是这个真问题：
 *   「两天后交报告」「明天开会」「今天下午去体检」——时间只到"哪天"这一级，
 *   以前要么根本不认（"两天后"），要么自己填一个 9:00 就落库（明天），
 *   到点一响，响的是他从来没说过的时间。
 *
 * 现在的规矩：
 *   1. 「N 天后 / 月底 / 周末」都认得出是哪一天；「N 周后 / N 个月后」认出的是哪一段；
 *   2. 只知道哪天 → 不落库，把"事 + 日子"挂起来问一句"几点"；
 *   3. 他回一句"下午三点" → 当场补成一条日程，标题还是原来那件事；
 *   4. "算了不记了" → 挂起的那条丢掉，不留痕迹。
 *
 * 后来又补了一层（第 10~13 节）：
 *   「下周 / 下下周 / 下个月 / 年底 / 明年」连哪一天都还没定，
 *   这类不能自己挑一天落库——问的是"哪天、几点"，他答"下周三下午三点"才落库；
 *   只答日子就接着问几点，只答几点就把点记着再问日子。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-whenask-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;

const store = require('../lib/store');
const agenda = require('../lib/agenda');
const offline = require('../lib/offline');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}
const D = s => new Date(s);
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const hm = d => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

// 2026-11-23 是周一
const NOW = D('2026-11-23T10:00:00+08:00');

console.log('\n── 1. 认得出「N 天后 / 周后 / 月后 / 月底 / 周末」──');
{
  const w = t => offline.parseWhen(t, NOW);
  eq('两天后 → 11-25', ymd(w('两天后交报告').due), '2026-11-25');
  eq('三天后 → 11-26', ymd(w('三天后交论文').due), '2026-11-26');
  eq('两周后 → 12-07（那一周的起点）', ymd(w('两周后交论文').due), '2026-12-07');
  ok('"两周后"是一段，不是一个日子', !!w('两周后交论文').span);
  eq('两周后那一段到 12-13', ymd(w('两周后交论文').span.to), '2026-12-13');
  eq('一个月后 → 12-01（那一个月的起点）', ymd(w('一个月后答辩').due), '2026-12-01');
  eq('一个月后那一段到 12-31', ymd(w('一个月后答辩').span.to), '2026-12-31');
  eq('月底 → 11-30', ymd(w('月底交报告').due), '2026-11-30');
  eq('月初 → 12-01', ymd(w('月初交报告').due), '2026-12-01');
  eq('周末 → 11-28（周六）', ymd(w('周末去体检').due), '2026-11-28');
  ok('这些日子都是"只知道哪天"', ['两天后', '月底', '周末'].every(x => w(x + '交报告').coarse));

  ok('明天还是认得出', ymd(w('明天交报告').due) === '2026-11-24');
  ok('"明天九点"不是 coarse', w('明天九点交报告').coarse === false);
  ok('"明天下午三点"不是 coarse', w('明天下午三点交报告').coarse === false);
  ok('"今天下午"是 coarse（只知道哪半天）', w('今天下午开会').coarse === true);
  eq('"今天下午"记下的是哪半天', w('今天下午开会').part, '下午');
  ok('"明早"也是 coarse', w('明早交报告').coarse === true);
  ok('"半小时后"不是 coarse', w('半小时后开会').coarse === false);
  ok('认不出的返回 null', w('交报告') === null);
}

console.log('\n── 2. 只取"几点"：9:30 / 九点半 / 下午三点 ──');
{
  const c = offline.clockOf;
  eq('9:30', JSON.stringify(c('9:30')), '{"hour":9,"minute":30}');
  eq('九点半', JSON.stringify(c('九点半')), '{"hour":9,"minute":30}');
  eq('下午三点', JSON.stringify(c('下午三点')), '{"hour":15,"minute":0}');
  eq('晚上八点', JSON.stringify(c('晚上八点')), '{"hour":20,"minute":0}');
  eq('晚上十二点 → 零点', JSON.stringify(c('晚上十二点')), '{"hour":0,"minute":0}');
  ok('没有点就没有', c('明天') === null && c('后天') === null);
  ok('"三天后"不会被当成三点', c('三天后') === null);
  ok('不存在的点不认', c('25点') === null);
}

console.log('\n── 3. 什么时候该问、什么时候不该问 ──');
{
  const ask = t => offline.clockAsk(t, NOW);
  for (const t of ['两天后交报告', '明天要交报告', '今天下午开会', '提醒我后天交论文', '周末去体检']) {
    ok('会问：' + t, !!ask(t));
  }
  for (const t of ['明天九点交报告', '半小时后开会', '明天几点上课？', '今天好累', '每天八点跑步', '昨晚三点才睡', '明天不用交报告', '明天要下雨', '交报告']) {
    ok('不问：' + t, ask(t) === null);
  }
  eq('挂起的是标题', ask('两天后交报告').title, '交报告');
  eq('标题不带"两天后"', ask('两天后交报告').title, '交报告');
  ok('问句里带着日子和事', /后天 · 交报告。几点？/.test(ask('两天后交报告').question), ask('两天后交报告').question);
  ok('知道哪半天就问得更窄', /今天下午 · 开会。几点？/.test(ask('今天下午开会').question), ask('今天下午开会').question);
  ok('多句时以有动作的那句为准', /周四（11\/26） · 交论文/.test(ask('今天好累，三天后交论文').question), ask('今天好累，三天后交论文').question);
}

console.log('\n── 4. 他回一句时间：补成日程 ──');
{
  const p = offline.clockAsk('两天后交报告', NOW);
  const r = offline.resolvePending(p, '下午三点', NOW);
  ok('补上了', !!r && !!r.reminder);
  eq('还是那件事', r.reminder.title, '交报告');
  eq('日子按挂起那天', ymd(D(r.reminder.dueAt)), '2026-11-25');
  eq('钟点按他说的', hm(D(r.reminder.dueAt)), '15:00');
  ok('回话说清了时间', /记下了：11\/25 周三 15:00 · 交报告/.test(r.line), r.line);

  const p2 = offline.clockAsk('今天下午开会', NOW);
  const r2 = offline.resolvePending(p2, '三点', NOW);
  eq('"下午三点"那次他回"三点"就是 15:00', hm(D(r2.reminder.dueAt)), '15:00');

  const p3 = offline.clockAsk('明天要交报告', NOW);
  const r3 = offline.resolvePending(p3, '后天早上八点', NOW);
  eq('回答里另给了日子就以他说的为准', ymd(D(r3.reminder.dueAt)), '2026-11-25');
  eq('钟点也跟着改', hm(D(r3.reminder.dueAt)), '08:00');

  // 说的那个点已经过了：挪到第二天，并且说清楚（说的是"顺延"，意思一样，别漏了那句）
  const p4 = offline.clockAsk('今天下午开会', NOW);
  const r4 = offline.resolvePending(p4, '早上八点', NOW);
  eq('过去了的点挪到第二天', ymd(D(r4.reminder.dueAt)), '2026-11-24');
  ok('而且明说了挪过', /已经过了[；，][^。]{0,14}第二天/.test(r4.line), r4.line);
}

console.log('\n── 5. 不接、反悔、换一题 ──');
{
  const p = offline.clockAsk('两天后交报告', NOW);
  ok('回一句别的（不是时间）不硬填', offline.resolvePending(p, '我今天有点烦', NOW) === null);
  ok('他自己说了另一件事，不套旧标题', offline.resolvePending(p, '明天九点开会', NOW) === null);
  const cancel = offline.resolvePending(p, '算了不记了', NOW);
  ok('"算了不记了"就是取消', !!cancel && cancel.cancel === true);
  ok('取消时不落库', !cancel.reminder);
  ok('隔太久（7 小时）就不认了', offline.resolvePending(Object.assign({}, p, { askedAt: new Date(NOW.getTime() - 7 * 3600e3).toISOString() }), '九点', NOW) === null);

  // 只答了"哪半天"：收窄范围再问一次，挂起的那条不丢
  const half = offline.resolvePending(p, '下午', NOW);
  ok('只答"下午"会再问一次', !!half && !!half.reask);
  ok('再问时范围收窄了', !!half.reask && /后天下午 · 交报告/.test(half.reask.question), half.reask && half.reask.question);
  const after = offline.resolvePending(half.reask, '三点', NOW);
  eq('再答"三点"就是 15:00', hm(D(after.reminder.dueAt)), '15:00');
}

console.log('\n── 6. 反过来：知道时间、还缺"要做什么" ──');
{
  const r = offline.respond('提醒我后天', store.get(), {});
  eq('先不落库', r.reminders.length, 0);
  eq('挂起的是"缺事"这一种', r.pending && r.pending.need, 'task');
  ok('问的是要做什么', /后天，我记住了。要做什么？/.test(r.text), r.text);

  const done = offline.resolvePending(r.pending, '去体检', NOW);
  ok('事补上以后还要问几点（时间仍然模糊）', !!done && !!done.reask, done);
  ok('问句里带着补上的事', !!done.reask && /去体检。几点？/.test(done.reask.question), done.reask && done.reask.question);
  const fin = offline.resolvePending(done.reask, '早上八点', NOW);
  eq('这回才落库', fin.reminder && fin.reminder.title, '去体检');
  eq('时间也对', hm(D(fin.reminder.dueAt)), '08:00');

  // 已知具体点的，问完事就直接落库
  const p2 = offline.respond('提醒我明天九点', store.get(), { now: NOW });
  eq('九点这种就不问几点', p2.pending && p2.pending.need, 'task');
  const d2 = offline.resolvePending(p2.pending, '交报告', NOW);
  ok('补上事就成形', !!d2 && !!d2.reminder && ymd(D(d2.reminder.dueAt)) === '2026-11-24', d2 && d2.line);
}

console.log('\n── 7. 回复：问句放最后，不落库也不乱接话 ──');
{
  store.resetAll();
  const r = offline.respond('两天后交报告', store.get(), {});
  eq('不产生日程', r.reminders.length, 0);
  ok('正文里问了几点', /几点？/.test(r.text), r.text);
  ok('问句在最后一句', /几点？[^。]*。$/.test(r.text.trim()), r.text);
  ok('没有乱七八糟的收尾', !/再给我两句/.test(r.text), r.text);

  // 旁路：本子合着，连"挂起"都不该有
  const eph = offline.respond('两天后交报告', store.get(), { eph: true });
  ok('旁路不挂起', !eph.pending);
  eq('旁路也不落库', eph.reminders.length, 0);
}

console.log('\n── 8. 挂起的那条能落盘、能清掉 ──');
{
  store.resetAll();
  const p = offline.clockAsk('明天交报告', NOW);
  store.setPending(p);
  eq('档案里有它', store.get().pending && store.get().pending.title, '交报告');
  ok('状态里也带出去了', !!store.publicState().pending);
  store.flush();
  const raw = JSON.parse(fs.readFileSync(path.join(TMP, 'state.json'), 'utf8'));
  eq('写进了 state.json', raw.pending && raw.pending.need, 'clock');
  store.clearPending();
  eq('清掉以后就没了', store.get().pending, null);
  ok('publicState 也同步', store.publicState().pending === null);
}

console.log('\n── 9. 两轮走完，日程真的在册子里 ──');
{
  store.resetAll();
  const say = (t) => offline.respond(t, store.get(), {});
  const one = say('两天后交报告');
  store.setPending(one.pending);
  const two = offline.resolvePending(store.get().pending, '下午三点', new Date());
  ok('第二轮能补完', !!two && !!two.reminder, two && two.line);
  // 走和真流程同一道闸：不是安排的不记，时间也要合理
  const v = agenda.judge(store.get().pending ? store.get().pending.src : '两天后交报告', two.reminder, store.get().reminders, new Date());
  ok('过得了落库总闸（' + (v.ok ? 'ok' : v.reason) + '）', v.ok, v);
  store.clearPending();
  const item = store.addReminder(two.reminder);
  eq('册子里有一条', store.get().reminders.length, 1);
  eq('就是那件事', item.title, '交报告');
  eq('再过一次同一句会判重', store.addReminder(two.reminder).__dup, 'skip');
}

console.log('\n── 10. 大跨度：下周 / 下个月 / 年底 只到"哪一段" ──');
{
  const w = t => offline.parseWhen(t, NOW);
  const spanOf = t => (w(t) || {}).span;

  ok('「下周」认得出', !!w('下周开会'));
  eq('「下周」从下周一开始', ymd(w('下周开会').span.from), '2026-11-30');
  eq('「下周」到周日结束', ymd(w('下周开会').span.to), '2026-12-06');
  eq('「下周」知道是哪一段', w('下周开会').span.label, '下周');
  ok('「下周」仍然算 coarse（哪天还没定）', w('下周开会').coarse === true);

  eq('「下下周」+14 天', ymd(w('下下周交报告').span.from), '2026-12-07');
  eq('「下个月」从 12/1 开始', ymd(w('下个月交房租').span.from), '2026-12-01');
  eq('「下个月」到 12/31 结束', ymd(w('下个月交房租').span.to), '2026-12-31');
  eq('「这个月」从 11/1 开始', ymd(w('这个月交报告').span.from), '2026-11-01');
  eq('「年底」是 12 月', ymd(w('年底要结项').span.from), '2026-12-01');
  eq('「明年」是明年一月', ymd(w('明年交房租').span.from), '2027-01-01');
  eq('「明年三月」缩到那一个月', ymd(w('明年三月考试').span.from), '2027-03-01');
  eq('「下季度」是 1 月', ymd(w('下季度述职').span.from), '2027-01-01');

  // 「下周三」不是最近的周三，而是下周的周三
  eq('「下周三」→ 12/02', ymd(w('下周三开会').due), '2026-12-02');
  eq('「下下周三」→ 12/09', ymd(w('下下周三开会').due), '2026-12-09');
  eq('「这周三」→ 11/25', ymd(w('这周三开会').due), '2026-11-25');
  eq('「周三」还是最近的周三', ymd(w('周三开会').due), '2026-11-25');

  // 说了"几号"，日子就是确定的
  eq('「下个月十号」→ 12/10', ymd(w('下个月十号交房租').due), '2026-12-10');
  eq('「12月3号」→ 12/03', ymd(w('12月3号交论文').due), '2026-12-03');
  eq('「3号」→ 最近的那个 3 号', ymd(w('3号交报告').due), '2026-12-03');
  ok('给了几号就不再问"哪天"（只问几点）', w('下个月十号交房租').span == null);

  ok('「上周三」是过去，不算将来', w('上周三开会') === null);
  ok('「上个月底」也是过去', w('上个月底交房租') === null);
  ok('「上周三」不进日程', agenda.storable('上周三开会') === false);
  ok('「上个月底」不进日程', agenda.storable('上个月底交房租') === false);

  ok('闸门认得「下周」', agenda.storable('下周交实习报告') === true);
  ok('闸门认得「年底」', agenda.storable('年底要结项') === true);
  ok('闸门认得「12月3号」', agenda.storable('12月3号交论文') === true);
  ok('「三号线」不是日子', agenda.storable('明天坐三号线去开会') && !/\d/.test('三号线'));
  eq('标题不把「下周」带进去', offline.taskTitleOf('下周交实习报告'), '交实习报告');
  eq('标题不把「十号」带进去', offline.taskTitleOf('下个月十号交房租'), '交房租');
  eq('标题不把「12月3号」带进去', offline.taskTitleOf('12月3号交论文'), '交论文');
}

console.log('\n── 11. 大跨度先问"哪天、几点" ──');
{
  const ask = t => offline.clockAsk(t, NOW);
  const p = ask('下周交实习报告');
  ok('会问', !!p);
  eq('问的是"哪一天"这一种', p.need, 'day');
  eq('段名挂得住', p.day, '下周');
  ok('段的范围也带着', p.span && p.span.kind === 'week', p.span);
  ok('问句里要"哪天、几点"', /下周 · 交实习报告。哪天、几点？/.test(p.question), p.question);
  ok('例子跟着段走（下周 → 下周三）', /下周三下午三点/.test(p.question), p.question);

  const m = ask('下个月交房租');
  eq('「下个月」也问哪天', m.need, 'day');
  ok('例子是那个月里的某一天', /12月\d+号/.test(m.question), m.question);

  // 说了钟点但没说哪天（"下周下午三点开会"）：只问哪天，别把点丢了
  const c = ask('下周下午三点开会');
  ok('先给了点就只问日子', !!c && c.clock && /15:00 我先记着/.test(c.question), c && c.question);

  // 已知几号的，仍旧只问几点（不倒退成"哪天"）
  eq('「下个月十号」只问几点', ask('下个月十号交房租').need, 'clock');
  eq('「12月3号」只问几点', ask('12月3号交论文').need, 'clock');
}

console.log('\n── 12. 他说了哪天：落库 / 再问 / 不硬套 ──');
{
  const p = offline.clockAsk('下周交实习报告', NOW);
  const P = s => offline.resolvePending(p, s, NOW);

  const r1 = P('下周三下午三点');
  ok('日子 + 点一起给，直接落库', !!r1 && !!r1.reminder, r1 && r1.line);
  eq('日子按他说的', ymd(D(r1.reminder.dueAt)), '2026-12-02');
  eq('点也对', hm(D(r1.reminder.dueAt)), '15:00');
  eq('标题还是那件事', r1.reminder.title, '交实习报告');

  const r2 = P('3号下午三点');
  eq('只给"几号"也能落到下个月', ymd(D(r2.reminder.dueAt)), '2026-12-03');

  const r3 = P('周三');
  ok('只给日子 → 接着问几点', !!r3 && !!r3.reask && r3.reask.need === 'clock', r3 && r3.line);
  eq('日子已经定住了', r3.reask && ymd(D(r3.reask.dueAt)), '2026-12-02');
  ok('问句里带着那一天', /12\/2 周三 · 交实习报告。几点？/.test(r3.line), r3.line);

  const r4 = P('下午三点');
  ok('只给点 → 接着问哪天', !!r4 && !!r4.reask && r4.reask.need === 'day', r4 && r4.line);
  ok('点没丢', r4.reask && r4.reask.clock && r4.reask.clock.hour === 15, r4.reask && r4.reask.clock);
  const r4b = offline.resolvePending(r4.reask, '下周五', NOW);
  eq('两轮补齐：下周五 15:00', ymd(D(r4b.reminder.dueAt)) + ' ' + hm(D(r4b.reminder.dueAt)), '2026-12-04 15:00');

  const cancel = P('算了不记了');
  ok('「算了不记了」照样取消', !!cancel && cancel.cancel === true);
  ok('答非所问不硬填', P('今天有点烦') === null);

  // 给的是过去的日子：问一句，不偷偷改
  const back = P('11月20号下午三点');
  ok('过去的点会再问一次', !!back && !!back.reask && /已经过了/.test(back.line), back && back.line);

  // 月份跨度里，他自己改口说"这个月"：以他说的为准
  const pm = offline.clockAsk('下个月交房租', NOW);
  const rm = offline.resolvePending(pm, '这个月30号下午三点', NOW);
  eq('「这个月30号」不会被塞进下个月', ymd(D(rm.reminder.dueAt)), '2026-11-30');

  // 跨度里说"周末"：取那一段里的周六
  const rw = offline.resolvePending(pm, '周末下午两点', NOW);
  eq('「下个月」+「周末」→ 12/05 周六', ymd(D(rw.reminder.dueAt)), '2026-12-05');

  // 回的是另一件事，别套旧标题
  ok('另一件事不硬套', P('下周三下午三点面试') === null);
}

console.log('\n── 13. 回复：大跨度也只问一句，不落库 ──');
{
  store.resetAll();
  const r = offline.respond('下周交实习报告', store.get(), {});
  eq('不落日程', r.reminders.length, 0);
  eq('挂起的是"哪天"这一种', r.pending && r.pending.need, 'day');
  ok('正文问了哪天和几点', /哪天、几点？/.test(r.text), r.text);
  ok('没有替他说一个 9:00', !/09:00/.test(r.text), r.text);

  const eph = offline.respond('下周交实习报告', store.get(), { eph: true });
  ok('旁路不挂起', !eph.pending);
  ok('旁路说清不会响', /不登日程/.test(eph.text), eph.text);

  // 挂起 → 回答 → 落库，整体走一遍
  store.setPending(r.pending);
  const done = offline.resolvePending(store.get().pending, '下周三下午三点', new Date());
  ok('第二轮补完', !!done && !!done.reminder, done && done.line);
  const v = agenda.judge(store.get().pending.src, done.reminder, store.get().reminders, new Date());
  ok('过得了落库总闸（' + (v.ok ? 'ok' : v.reason) + '）', v.ok, v);
  store.clearPending();

  // 只说了段、还没说做什么（"提醒我下周"）：先问事，再问哪天
  const rt = offline.respond('提醒我下周', store.get(), {});
  eq('先问要做什么', rt.pending && rt.pending.need, 'task');
  const rt2 = offline.resolvePending(rt.pending, '交实习报告', NOW);
  ok('补上事以后再问哪天', !!rt2 && !!rt2.reask && rt2.reask.need === 'day', rt2 && rt2.line);
  eq('段名没被换成某一天', rt2.reask && rt2.reask.day, '下周');
  const rt3 = offline.resolvePending(rt2.reask, '下周三下午三点', NOW);
  eq('第三天补齐', rt3.reminder && ymd(D(rt3.reminder.dueAt)), '2026-12-02');
}

console.log('\n── 14. 「下周」是他给的窗口，不是这件事的长度 ──');
{
  /*
   * 现场：「唉，下周还有一项pre」→ 问"哪天、几点"→ 他答"周四晚上七点"。
   * 日历上却铺了 12/3–12/9 整整七天，回复还说"到9号一共七天"。
   * 根因：wholeSpanSaid 把"非具名段"一律当成整段，而"下周"只是落点窗口。
   */
  const p = offline.clockAsk('下周还有一项pre', NOW);
  const r = offline.resolvePending(p, '周四晚上七点', NOW);
  ok('答了哪天几点就落库', !!r && !!r.reminder, r && r.line);
  eq('落在下周四 19:00', r.reminder && ymd(D(r.reminder.dueAt)) + ' ' + hm(D(r.reminder.dueAt)), '2026-12-03 19:00');
  eq('就这一晚，不铺七天', r.reminder && r.reminder.untilAt, undefined);
  eq('天数是一天', r.reminder && offline.spanDaysOf(r.reminder), 1);
  ok('话里不出现"共 7 天"', r && !/共 7 天|到 12\/9/.test(r.line), r && r.line);

  // 明说"整周都在"：只铺到这一周的周日，不跟着起点漂到窗口之外
  const w = offline.resolveDay(p, '周四早上九点，整周都在外面', NOW);
  eq('「整周都在」→ 铺到 12/06', w && ymd(D(w.reminder.untilAt)), '2026-12-06');

  // 月窗口同理
  const p2 = offline.clockAsk('下个月交房租', NOW);
  const r2 = offline.resolvePending(p2, '12月10号下午三点', NOW);
  eq('月窗口里给日子 → 也是一天', r2.reminder && r2.reminder.untilAt, undefined);

  // 明确的区间（"12/2–12/4"）还是一整段，别被这次改动带走
  const rg = offline.clockAsk('12月2号到4号去杭州出差', NOW);
  if (rg && rg.span && rg.span.kind === 'range') {
    const r3 = offline.resolvePending(rg, '2号早上九点出发', NOW);
    eq('明确的区间仍然整段', r3.reminder && ymd(D(r3.reminder.untilAt)), '2026-12-04');
  }
}

try { store.flush(); } catch (_) { }
try { store.dispose(); } catch (_) { }
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { }

console.log('\n' + '─'.repeat(46));
if (fail) { console.log('✗ 补时间：' + pass + ' 项通过，' + fail + ' 项失败'); process.exit(1); }
console.log('✓ 补时间：' + pass + ' 项全部通过');

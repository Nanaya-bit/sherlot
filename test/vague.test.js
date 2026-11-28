'use strict';
/**
 * 「还没有具体时间」：先按整天/整段占着，不响铃
 *
 * 这组自测盯的是这条线：
 *   问「几点」→ 他答「还没有具体时间」
 *   → 不再追第二遍（追就是逼他编一个时间）
 *   → 按整天（"明天"）或整段（"下周""下个月"）记到日历上
 *   → 这条不响铃、不问提前量、不生成交付物
 *   → 他哪天说了「下周三下午三点」，占位那条自动收走，换成会提醒的那一条
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-vague-' + process.pid);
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

const NOW = new Date('2026-11-23T21:00:00+08:00');  // 周一晚上
const ymd = d => {
  const x = new Date(d);
  return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
};
const hm = d => {
  const x = new Date(d);
  return String(x.getHours()).padStart(2, '0') + ':' + String(x.getMinutes()).padStart(2, '0');
};

/* ------------------------------------------------------------------ */
console.log('\n① 哪些话算「还没定」');
/* ------------------------------------------------------------------ */

['还没有具体时间', '没定', '还没定', '不确定', '不知道', '说不准', '看情况', '待定', '都可以', '随便', '全天', '再说吧', '到时候再说', '再想想'].forEach(s => {
  ok('「' + s + '」算', offline.looksVague(s));
});
['下午三点', '三点', '明天下午两点', '下周三下午三点', '明天', '后天上午', '九点半'].forEach(s => {
  ok('「' + s + '」不算（这是给了时间）', !offline.looksVague(s));
});
ok('长句不算（不像在回答哪一句）', !offline.looksVague('我还没有具体时间，想等导师那边确认之后再定，先放着'));

/* ------------------------------------------------------------------ */
console.log('\n② 只知道"明天"：占那一整天');
/* ------------------------------------------------------------------ */

const askDay = offline.clockAsk('明天交报告', NOW);
ok('先问几点', !!askDay && askDay.need === 'clock', askDay && askDay.question);

const vDay = offline.resolvePending(askDay, '还没有具体时间', NOW);
ok('答"没有"之后给出占位', !!vDay && !!vDay.reminder);
eq('从那天 0 点开始', ymd(vDay.reminder.dueAt), '2026-11-24');
eq('到那天 23:59 结束', ymd(vDay.reminder.untilAt) + ' ' + hm(vDay.reminder.untilAt), '2026-11-24 23:59');
eq('标成预测性日程', vDay.reminder.vague, true);
eq('不响铃（notifyAt 为 null）', agenda.notifyAt(vDay.reminder), null);
ok('不问提前量', vDay.reminder.leadMinutes === null && vDay.reminder.leadAsked === true);
ok('也不备交付物', vDay.reminder.payload === null && vDay.reminder.payloadStatus === 'idle');
ok('话说清楚了：整天 + 不响铃', /整天/.test(vDay.line) && /不响铃/.test(vDay.line));
ok('不再追着问"几点"', !/几点？/.test(vDay.line));
ok('留下一个静默的等待', !!vDay.follow && vDay.follow.quiet === true && !vDay.follow.question);

/* ------------------------------------------------------------------ */
console.log('\n③ 只知道"下周/下个月"：占那一整段');
/* ------------------------------------------------------------------ */

const askWeek = offline.clockAsk('下周交实习报告', NOW);
const vWeek = offline.resolvePending(askWeek, '没有具体时间', NOW);
eq('从下周一开始', ymd(vWeek.reminder.dueAt), '2026-11-30');
eq('到下周日结束', ymd(vWeek.reminder.untilAt), '2026-12-06');
ok('问句里说了整段', /下周/.test(vWeek.line) && /整段/.test(vWeek.line));

const askMonth = offline.clockAsk('下个月交房租', NOW);
const vMonth = offline.resolvePending(askMonth, '时间还没定', NOW);
eq('下个月从 12/1 开始', ymd(vMonth.reminder.dueAt), '2026-12-01');
eq('到下个月最后一天', ymd(vMonth.reminder.untilAt), '2026-12-31');

/* ------------------------------------------------------------------ */
console.log('\n④ 存下来：不响、不问、不重复占格');
/* ------------------------------------------------------------------ */

const item = store.addReminder(vDay.reminder);
eq('存成占位', item.vague, true);
eq('存下来也不响', agenda.notifyAt(item), null);
eq('提前量仍为空', item.leadMinutes, null);
eq('交付物没开始做', item.payloadStatus, 'idle');

const again = store.addReminder(vDay.reminder);
eq('同一件事说两遍不占两格', again.__dup, 'skip');
eq('列表里只有一条', store.get().reminders.filter(r => r.vague && r.title === '交报告').length, 1);

/* ------------------------------------------------------------------ */
console.log('\n⑤ 他后来给了具体时间：占位收走，换成会提醒的那条');
/* ------------------------------------------------------------------ */

const done = offline.resolvePending(vDay.follow, '明天下午三点交报告', NOW);
ok('补时间能成一条', !!done && !!done.reminder, done && done.line);
eq('落在 15:00', ymd(done.reminder.dueAt) + ' ' + hm(done.reminder.dueAt), '2026-11-24 15:00');
ok('这一条没被标成占位', !done.reminder.vague);

const timed = store.addReminder(done.reminder);
ok('占位那条被收走了', Array.isArray(timed.__absorbed) && timed.__absorbed.includes(item.id), timed.__absorbed);
ok('列表里没有那条占位了', !store.get().reminders.some(r => r.id === item.id));
ok('只剩一条同名的', store.get().reminders.filter(r => r.title === '交报告').length === 1);
ok('新的这条会提醒', agenda.notifyAt(timed) !== null);
store.removeReminder(timed.id);

/*
 * 他改口换了日子（原本"下周"，后来"下下周"）：仍是回答占位那条，
 * 占位照样收走——不然日历上会留一条旧占位，跟新的那条并排。
 */
const vW = offline.resolvePending(offline.clockAsk('下周交实习报告', NOW), '还没定', NOW);
const holdW = store.addReminder(vW.reminder);
const moved = offline.resolvePending(vW.follow, '下下周三下午三点交实习报告', NOW);
eq('补出来的那条带"收占位"的戳', moved.reminder.settlePlaceholder, true);
ok('这个戳不写进 JSON', !JSON.stringify(moved.reminder).includes('settlePlaceholder'));
const movedItem = store.addReminder(moved.reminder);
ok('改口换了日子也收走占位', Array.isArray(movedItem.__absorbed) && movedItem.__absorbed.includes(holdW.id));
eq('不会留下两行', store.get().reminders.filter(r => r.title === '交实习报告').length, 1);
store.removeReminder(movedItem.id);

/* ------------------------------------------------------------------ */
console.log('\n⑥ 不该收走的别乱收');
/* ------------------------------------------------------------------ */

const v2 = offline.resolvePending(offline.clockAsk('明天交报告', NOW), '还不确定', NOW);
const hold2 = store.addReminder(v2.reminder);
const other = store.addReminder(offline.reminderOf('后天下午三点开会', NOW));
ok('别的事不会被收走', !other.__absorbed);
eq('两条都还在', store.get().reminders.filter(r => !r.done).length, 2);

/*
 * 补时间时改了口、挪到占位那一段之外的日子：仍然是同一件事换了日子，
 * 不是"又记了一件"。占位留着的话，日历上会一直挂着"待定"，
 * 下一轮还会追着问"哪天、几点"——他明明已经说清楚了。
 */
const far = store.addReminder(offline.reminderOf('大后天下午三点交报告', NOW));
ok('同一件事、改到占位范围外的日子 → 也收走占位', Array.isArray(far.__absorbed) && far.__absorbed.includes(hold2.id));
eq('占位不再留着', store.get().reminders.filter(r => r.id === hold2.id).length, 0);
eq('只剩改口后的那一条', store.get().reminders.filter(r => !r.done && r.title === '交报告').length, 1);

store.removeReminder(hold2.id);
store.removeReminder(other.id);
store.removeReminder(far.id);

/* ------------------------------------------------------------------ */
console.log('\n⑦ 判重与落库闸门');
/* ------------------------------------------------------------------ */

const vagueCand = { title: '交报告', dueAt: '2026-11-24T00:00:00+08:00', vague: true, untilAt: '2026-11-24T23:59:59+08:00' };
const timedCand = { title: '交报告', dueAt: '2026-11-24T15:00:00+08:00' };
eq('定时间和"整天占位"不算同一条（不是改期）', agenda.findDup(timedCand, [vagueCand], NOW), null);
eq('反过来也不合并', agenda.findDup(vagueCand, [timedCand], NOW), null);

const todayAsk = offline.clockAsk('今天下午开会', new Date('2026-11-23T14:00:00+08:00'));
const todayVague = offline.resolvePending(todayAsk, '没定', new Date('2026-11-23T14:00:00+08:00'));
ok('今天的占位还能记（整天还没过完）', agenda.judge('今天下午开会', todayVague.reminder, [], new Date('2026-11-23T14:00:00+08:00')).ok);
const ended = Object.assign({}, todayVague.reminder, {
  dueAt: '2026-11-20T00:00:00+08:00',
  untilAt: '2026-11-20T23:59:59+08:00'
});
eq('已经过去的那一段不收', agenda.judge('今天下午开会', ended, [], new Date('2026-11-23T14:00:00+08:00')).ok, false);

/* ------------------------------------------------------------------ */
console.log('\n⑧ 一句话里自己就说了"还没定"');
/* ------------------------------------------------------------------ */

const direct = offline.respond('明天开会，具体时间还没定', { clues: [], reminders: [], messages: [] }, {});
ok('直接记成整天占位', direct.reminders.length === 1 && direct.reminders[0].vague === true);
ok('不再问一遍"几点"', !/几点？/.test(direct.text));
ok('留下静默等待', !!direct.pending && direct.pending.quiet === true);

/* ------------------------------------------------------------------ */
console.log('\n⑨ 老规矩没坏');
/* ------------------------------------------------------------------ */

const cancel = offline.resolvePending(askDay, '算了不记了', NOW);
ok('"算了不记了"仍是取消', !!cancel && cancel.cancel === true);
const normal = offline.resolvePending(askDay, '下午三点', NOW);
ok('"下午三点"仍是正常补时间', !!normal && !!normal.reminder && !normal.reminder.vague);
ok('没有把"下午三点"当成没定', !offline.looksVague('下午三点'));

/* ------------------------------------------------------------------ */
console.log('\n⑩ 补完时间之后：占位收走、那一问作废');
/* ------------------------------------------------------------------ */

/*
 * 真正常见的那一句：「我知道具体时间了，是下周二下午三点」。
 * 前半句只是交代"我来回答那一问"，不是另一件事——
 * 以前会被当成"说了件别的事"，于是占位一直在、下一轮接着问。
 */
const metaAsk = offline.clockAsk('下周我有一场培训座谈会', NOW);
const metaVague = offline.resolvePending(metaAsk, '暂时没有确定的时间', NOW);
const metaHold = store.addReminder(metaVague.reminder);
const metaDone = offline.resolvePending(metaVague.follow, '我知道具体时间了，是下周二下午三点', NOW);
ok('铺垫一句也能补完', !!metaDone && !!metaDone.reminder);
eq('落在下周二 15:00', metaDone && (ymd(metaDone.reminder.dueAt) + ' ' + hm(metaDone.reminder.dueAt)), '2026-12-01 15:00');

store.setPending(metaVague.follow);
const metaItem = store.addReminder(metaDone.reminder);
ok('占位被收走', Array.isArray(metaItem.__absorbed) && metaItem.__absorbed.includes(metaHold.id));
eq('只剩定下来的那一条', store.get().reminders.filter(r => r.title.indexOf('培训座谈会') >= 0).length, 1);
eq('那一问自动作废', store.get().pending, null);

// 手动在记事簿里补上时间，也要让那一问作废
const manualAsk = offline.clockAsk('下个月我有一场重要的年终报告', NOW);
store.setPending(manualAsk);
store.addReminder({ title: '年终报告', dueAt: '2027-01-05T07:00:00+08:00', leadMinutes: 60 });
eq('手动新建同名日程 → 挂起作废', store.get().pending, null);

// 占位被删掉，也就不用再等他补时间了
const roomAsk = offline.clockAsk('明天在家整理房间', NOW);
const roomVague = offline.resolvePending(roomAsk, '没定', NOW);
const roomHold = store.addReminder(roomVague.reminder);
store.setPending(roomVague.follow);
ok('占位还在时那一问有效', store.pendingAlive() === true);
store.removeReminder(roomHold.id);
eq('占位删了 → 挂起作废', store.syncPending(), true);

// 别的事情还在等时间：不能顺手把那一问也抹了
const projVague = offline.resolvePending(offline.clockAsk('下周开个项目会', NOW), '没定', NOW);
store.addReminder(projVague.reminder);
store.setPending(projVague.follow);
store.addReminder({ title: '交房租', dueAt: '2026-12-05T09:00:00+08:00' });
ok('别的事的挂起不动', !!store.get().pending && store.get().pending.title.indexOf('项目会') >= 0);
store.clearPending();

/* ------------------------------------------------------------------ */
console.log('\n⑪ 起止都说了：按整段占着，别再问几点');
/* ------------------------------------------------------------------ */

/*
 * 「下周三到周五出差」不是"下周三这一天"，也不该问"几点"——
 * 出差、培训、旅行本来就是一段。这一段要真的记下来、到日子会响，
 * 而不是只在日历上占着：占位的那种只在"他自己说还没定"时才用。
 */
const trip = offline.respond('下周三到周五去杭州出差', { clues: [], reminders: [], messages: [] }, { now: NOW });
ok('记成一条会响的整段', trip.reminders.length === 1 && trip.reminders[0].vague !== true);
ok('带上了终点', !!trip.reminders[0].untilAt);
eq('从下周三开始', ymd(trip.reminders[0].dueAt), '2026-12-02');
eq('到周五结束', ymd(trip.reminders[0].untilAt), '2026-12-04');
ok('不问几点', !/几点？/.test(trip.text) && !/给我个时间点/.test(trip.text));
ok('话里说清一共几天', /共 3 天/.test(trip.text));
eq('标题把那个"到"去干净了', trip.reminders[0].title, '去杭州出差');
ok('开始那天早上会响', agenda.notifyAt(Object.assign({ leadMinutes: 0 }, trip.reminders[0])) === new Date(trip.reminders[0].dueAt).getTime());

const crossMonth = offline.respond('11月30日到12月2日去杭州出差', { clues: [], reminders: [], messages: [] }, { now: NOW });
eq('跨月也认', ymd(crossMonth.reminders[0].dueAt) + '~' + ymd(crossMonth.reminders[0].untilAt), '2026-11-30~2026-12-02');

const weekend = offline.respond('周五到周日去露营', { clues: [], reminders: [], messages: [] }, { now: NOW });
eq('同周的三天', ymd(weekend.reminders[0].dueAt) + '~' + ymd(weekend.reminders[0].untilAt), '2026-11-27~2026-11-29');

// 只有一天的不受影响：照样问几点
const oneDay = offline.clockAsk('下周三去杭州出差', NOW);
ok('单日仍然问几点', !!oneDay && oneDay.need === 'clock' && /几点/.test(oneDay.question));
// 起止认不出来的时候，退回原来那一套，不要乱造一段
eq('"下周"整段不算区间', offline.rangeOf('下周去杭州出差', NOW), null);

/* ------------------------------------------------------------------ */
console.log('\n⑫ 「三周后」「两个月后」是一段，不是某一天');
/* ------------------------------------------------------------------ */

// 现在：2026-11-23 周一；"三周后"落在 12/14–12/20，"两个月后"落在明年 1 月
const w3 = offline.relWindow('三周后交实习总结', NOW);
ok('"三周后"认成一段', !!w3 && w3.rel === true && w3.kind === 'week');
eq('从 12/14 起', ymd(w3.from), '2026-12-14');
eq('到 12/20 止', ymd(w3.to), '2026-12-20');

const p3 = offline.parseWhen('三周后交实习总结', NOW);
ok('parseWhen 也带着这一段', !!p3 && !!p3.span && p3.span.rel === true && p3.coarse === true);
ok('没折成"三周后的那一天"', ymd(p3.due) === '2026-12-14');

// 一周以内照旧按天算：那是数得清的近处
const w1 = offline.parseWhen('一周后交报告', NOW);
ok('"一周后"仍是某一天', !w1.span && ymd(w1.due) === '2026-11-30');
ok('"三天后"也是某一天', !offline.parseWhen('三天后交论文', NOW).span);

// 带"左右/前后"的，本来就是估，连"一周左右"也不挑日子
const wNear = offline.parseWhen('一周左右交报告', NOW);
ok('"一周左右"也是一段', !!wNear.span && wNear.span.label === '一周左右');
eq('"一周左右"照样占一周', ymd(wNear.span.from) + '~' + ymd(wNear.span.to), '2026-11-30~2026-12-06');
ok('"三周左右"也认', !!offline.relWindow('三周左右交报告', NOW));
eq('"三周左右"的标题', offline.taskTitleOf('三周左右交报告'), '交报告');
ok('"三周左右去出差"进得了闸', agenda.wantsReminder('三周左右去杭州出差'));

// 问的时候把范围说出来，而且问的是"哪天"
const ask3 = offline.clockAsk('三周后交实习总结', NOW);
ok('先问哪天', !!ask3 && ask3.need === 'day', ask3 && ask3.question);
ok('问句里带着那几天', /三周后/.test(ask3.question) && /12\/14/.test(ask3.question) && /12\/20/.test(ask3.question));
ok('不把日子说成某一天', !/^12\/\d+ 周[一二三四五六日]/.test(ask3.question));
ok('要的是日子，不是钟点倒计时', /哪天/.test(ask3.question));

// 他说"还没定"：整段占住，不响铃、也不问提前量
const keep3 = offline.resolvePending(ask3, '还没定', NOW);
ok('落成一条整段占位', !!keep3 && !!keep3.reminder && keep3.reminder.vague === true);
eq('占住 12/14–12/20', ymd(keep3.reminder.dueAt) + '~' + ymd(keep3.reminder.untilAt), '2026-12-14~2026-12-20');
eq('不问提前量', keep3.reminder.leadMinutes, null);
ok('占位不生成交付物', keep3.reminder.payloadStatus === 'idle');

// 他补了具体一天：原地落成会响的那条，整段占位收走
store.addReminder(keep3.reminder);
const settle3 = offline.resolvePending(keep3.follow, '12月17号上午十点', NOW);
ok('补完变成具体一天', !!settle3 && !!settle3.reminder && !settle3.reminder.vague);
eq('定在 12/17 10:00', ymd(settle3.reminder.dueAt) + ' ' + hm(settle3.reminder.dueAt), '2026-12-17 10:00');
store.addReminder(settle3.reminder, { settle: true });
eq('占位被收走，只留一条', store.get().reminders.filter(r => !r.done && r.title === '交实习总结').length, 1);
store.clearPending();

// 月的单位：估摸到"那一个月"里
const wm3 = offline.relWindow('两个月后交房租', NOW);
ok('"两个月后"是一段', !!wm3 && wm3.rel === true && wm3.kind === 'month');
eq('落在 1 月整月', ymd(wm3.from) + '~' + ymd(wm3.to), '2027-01-01~2027-01-31');

// 有准头的不算含糊：钟点 / 某号 / 周几
ok('"三周后下午三点"不拦', offline.fuzzyWindowOf('三周后下午三点开会', NOW) === null);
ok('"三周后的周三"不拦', offline.fuzzyWindowOf('三周后的周三开会', NOW) === null);
ok('"三周后，12月17号交报告"不拦', offline.fuzzyWindowOf('三周后，12月17号交报告', NOW) === null);
ok('"三周后"要拦', !!offline.fuzzyWindowOf('三周后交实习总结', NOW));

// 标题里不留估摸的语气
eq('"大概三周后交论文"的标题', offline.taskTitleOf('大概三周后交论文'), '交论文');

// 改口说"其实是两周后"：区间跟着挪，还是问哪一天
const ask4 = offline.clockAsk('三周后开会', NOW);
const again4 = offline.resolvePending(ask4, '其实是两周后', NOW);
ok('改口把区间挪过去', !!again4 && !!again4.reask && again4.reask.span.label === '两周后');
ok('挪完还是问哪一天', !!again4 && /哪天/.test(again4.line));

/* ------------------------------------------------------------------ */
console.log('\n⑬ 日子给了、钟点明说没定：占住那一天，别再问一遍');
/* ------------------------------------------------------------------ */

// 这一句既是回答、又分成两截：日子定了，钟点没定
ok('"12月17号，但几点还没定"算回答', offline.looksVague('12月17号，但几点还没定'));
ok('"12月17号，时间还没定"也算', offline.looksVague('12月17号，时间还没定'));
ok('"17号下午，几点还说不准"也算', offline.looksVague('17号下午，几点还说不准'));
ok('带了别的解释就不算', !offline.looksVague('12月17号交报告，导师那边还得确认'));
ok('只给日子、没提钟点的照旧不算', !offline.looksVague('17号交报告'));

const ask13 = offline.clockAsk('三周后交实习报告', NOW);
ok('先问"哪天、几点"', !!ask13 && ask13.need === 'day');
const two13 = offline.resolvePending(ask13, '12月17号，但几点还没定', NOW);
ok('不再追一句"几点"', !!two13 && !two13.reask, two13 && two13.line);
ok('落成不响铃的占位', !!two13.reminder && two13.reminder.vague === true);
eq('占住那一天', ymd(two13.reminder.dueAt) + '~' + ymd(two13.reminder.untilAt), '2026-12-17~2026-12-17');
eq('不问提前量', two13.reminder.leadMinutes, null);
ok('话里认下"日子记下了"', /日子记下了/.test(two13.line) && /12\/17/.test(two13.line));
ok('别再说"整段"', !/整段/.test(two13.line));

// 日子落在原来那一段之外（他自己改口到 12/2）：以他说的为准
const wk13 = offline.resolvePending(ask13, '下周三吧，不过具体几点还没想好', NOW);
eq('改口到 12/2', ymd(wk13.reminder.dueAt) + '~' + ymd(wk13.reminder.untilAt), '2026-12-02~2026-12-02');

// 说了"下午"就留着：半天也是信息，钟点仍然算没定
const pm13 = offline.resolvePending(ask13, '17号下午，几点还说不准', NOW);
eq('半天留着', pm13.follow && pm13.follow.part, '下午');
ok('话里带半天', /下午/.test(pm13.line));
eq('仍是整天的占位（半天没有钟点）', ymd(pm13.reminder.dueAt) + '~' + ymd(pm13.reminder.untilAt), '2026-12-17~2026-12-17');

// 两截都说成了"一段"：占住那一段，还是不问钟点
const rg13 = offline.resolvePending(ask13, '17号到19号，具体时间不清楚', NOW);
eq('占住 12/17–12/19', ymd(rg13.reminder.dueAt) + '~' + ymd(rg13.reminder.untilAt), '2026-12-17~2026-12-19');

// 他自己还在两可之间（"3号或者4号"）：别替他挑，接着铺着原来的段
const both13 = offline.resolvePending(ask13, '3号或者4号吧，还没定', NOW);
eq('两可时不动那一段', ymd(both13.reminder.dueAt) + '~' + ymd(both13.reminder.untilAt), '2026-12-14~2026-12-20');

// 真的什么都没定：还是整段
const none13 = offline.resolvePending(ask13, '还没定', NOW);
eq('"还没定"仍是整段', ymd(none13.reminder.dueAt) + '~' + ymd(none13.reminder.untilAt), '2026-12-14~2026-12-20');

// 库里那一条跟着收窄：占位不留两格，日历上不再是一整片"待定"
const hold13 = store.addReminder(none13.reminder);
store.setPending(none13.follow);
const nar13 = offline.resolvePending(store.get().pending, '12月17号，但几点还没定', NOW);
const narrowed = store.addReminder(nar13.reminder);
eq('认出是收窄', narrowed.__dup, 'narrow');
eq('还是同一条', narrowed.id, hold13.id);
eq('库里的占位收窄了', ymd(narrowed.dueAt) + '~' + ymd(narrowed.untilAt), '2026-12-17~2026-12-17');
eq('同名的只剩一格', store.get().reminders.filter(r => !r.done && r.vague && r.title === '交实习报告').length, 1);

// 之后再补钟点：原地换成会响的那条，占位收走
store.setPending(nar13.follow);
const clock13 = offline.resolvePending(store.get().pending, '下午三点', NOW);
store.addReminder(clock13.reminder, { settle: true });
eq('定在 12/17 15:00', ymd(clock13.reminder.dueAt) + ' ' + hm(clock13.reminder.dueAt), '2026-12-17 15:00');
ok('不再占位', !clock13.reminder.vague);
eq('只留一条', store.get().reminders.filter(r => !r.done && r.title === '交实习报告').length, 1);
store.clearPending();

// 新说的一件事，句子里自己就分了两截：也按那一天记着
const fresh13 = offline.respond('明天下午交报告，但几点还没定', { clues: [], reminders: [], messages: [] }, { now: NOW });
ok('当场落成占位', (fresh13.reminders || []).length === 1 && fresh13.reminders[0].vague === true);
eq('占住明天', ymd(fresh13.reminders[0].dueAt), '2026-11-24');

// 同一句里"哪天"和"还没定"并排：标题别被后半句顶掉
eq('区间句的标题', offline.taskTitleOf('17号到19号去杭州出差，时间还没定'), '去杭州出差');
eq('只给日子的那句没有事', offline.taskTitleOf('12月17号，几点还没定'), '');
eq('"还书"仍是件事', offline.taskTitleOf('明天还书'), '还书');
const trip13 = offline.respond('17号到19号去杭州出差，时间还没定', { clues: [], reminders: [], messages: [] }, { now: NOW });
eq('整段占住', (trip13.reminders || []).length, 1);
eq('占的是 12/17–12/19', ymd(trip13.reminders[0].dueAt) + '~' + ymd(trip13.reminders[0].untilAt), '2026-12-17~2026-12-19');

/* ------------------------------------------------------------------ */
try { store.flush(); } catch (_) { }
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { }

console.log('\n「还没定」：' + pass + ' 项通过，' + fail + ' 项失败');
process.exit(fail ? 1 : 0);

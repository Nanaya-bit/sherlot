'use strict';
/**
 * 长时间的事件：一段，不是一天
 *
 * 用户说「明早九点开始写论文，要写三天」「25号到30号去杭州出差」，
 * 这不是一个时刻，而是一段有头有尾的事。以前只记开头那一刻：
 * 日历只标第一天，提醒也只响一个点，后面几天像没发生过。
 *
 * 这一组盯的是：
 *   时长/终点能被认出来 → dueAt 是开头、untilAt 是结尾
 *   日历把整段连起来标，段首才写名字
 *   提醒在开始前响（不是只在开始那一刻），中途不逐天吵
 *   已经开始、还没结束的那段，仍然算数（不会被当成"过去的事"扔掉）
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-span-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;

const store = require('../lib/store');
const agenda = require('../lib/agenda');
const offline = require('../lib/offline');
const prompts = require('../lib/prompts');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'public', 'js', 'app.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'public', 'css', 'style.css'), 'utf8');
const SERVER = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

const NOW = new Date('2026-11-24T10:00:00+08:00');   // 周二上午
const ymd = d => {
  const x = new Date(d);
  return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
};
const hm = d => {
  const x = new Date(d);
  return String(x.getHours()).padStart(2, '0') + ':' + String(x.getMinutes()).padStart(2, '0');
};
const empty = () => ({ clues: [], reminders: [], messages: [] });

/* ------------------------------------------------------------------ */
console.log('\n① 认出"这件事要持续多久"');
/* ------------------------------------------------------------------ */

eq('「要写三天」', offline.durationOf('明早九点开始写论文，要写三天'), 3);
eq('「连续五天」', offline.durationOf('连续五天每天下午三点练琴'), 5);
eq('「为期一周」', offline.durationOf('下周一上午九点开始培训，为期一周'), 7);
eq('「出差三天」', offline.durationOf('明早九点出发去杭州出差，去三天'), 3);
eq('「为期三个月」', offline.durationOf('封闭开发，为期三个月'), 90);
eq('「半个月」', offline.durationOf('请半个月假'), 15);
eq('「三天后」是日子，不是时长', offline.durationOf('三天后交报告'), null);
eq('「三天左右」是日子', offline.durationOf('三天左右交报告'), null);
eq('「两个小时」还算不上一段', offline.durationOf('明早九点开始开会，开两个小时'), null);
eq('没提时长', offline.durationOf('明早九点交报告'), null);

eq('终点「到周五」', ymd(offline.endDayOf('明天下午三点开始改论文，改到周五', NOW)), '2026-11-27');
eq('终点「25号到30号」', ymd(offline.endDayOf('25号到30号去杭州出差', NOW)), '2026-11-30');
eq('跨月也认', ymd(offline.endDayOf('11月30日到12月2日去杭州出差', NOW)), '2026-12-02');
eq('「周五之前交完」是死线，不是终点', offline.endDayOf('明天九点交报告，周五之前交完', NOW), null);

/* ------------------------------------------------------------------ */
console.log('\n② 有钟点的一段：开头那一刻 + 到哪天');
/* ------------------------------------------------------------------ */

const three = offline.remindersOf('明早九点开始写论文，要写三天', NOW);
eq('记成一条', three.length, 1);
eq('从明早九点开始', ymd(three[0].dueAt) + ' ' + hm(three[0].dueAt), '2026-11-25 09:00');
eq('到 27 号结束', ymd(three[0].untilAt) + ' ' + hm(three[0].untilAt), '2026-11-27 23:59');
ok('标成跨天的一段', agenda.isSpan(three[0]) && agenda.spanDays(three[0]) === 3);
ok('标题只留事情本身', three[0].title === '写论文', three[0].title);

// 「三天」含头含尾：25 号开始写三天 = 25、26、27
eq('三天是含头含尾', agenda.spanDays(three[0]), 3);

const toFri = offline.remindersOf('明天下午三点开始改论文，改到周五', NOW);
eq('起点在带"开始"的那一句', ymd(toFri[0].dueAt) + ' ' + hm(toFri[0].dueAt), '2026-11-25 15:00');
eq('终点在后一句', ymd(toFri[0].untilAt), '2026-11-27');

const week = offline.remindersOf('下周一上午九点开始培训，为期一周', NOW);
eq('为期一周 = 7 天', agenda.spanDays(week[0]), 7);
eq('到周日结束', ymd(week[0].untilAt), '2026-12-06');

const daily = offline.remindersOf('从明天开始，连续五天每天下午三点练琴', NOW);
eq('起点、钟点、时长分在三处也能合起来', ymd(daily[0].dueAt) + ' ' + hm(daily[0].dueAt), '2026-11-25 15:00');
eq('连着五天', agenda.spanDays(daily[0]), 5);
eq('标题别剩下一个"从开始"', daily[0].title, '练琴');

/* ------------------------------------------------------------------ */
console.log('\n③ 没给钟点的一段：按开始那天早上记，会响');
/* ------------------------------------------------------------------ */

const trip = offline.respond('25号到30号去杭州出差', empty(), { now: NOW });
eq('记成一条', (trip.reminders || []).length, 1);
ok('不再是"只占着不响"的占位', trip.reminders[0].vague !== true);
eq('从 25 号早上开始', ymd(trip.reminders[0].dueAt) + ' ' + hm(trip.reminders[0].dueAt), '2026-11-25 09:00');
eq('到 30 号结束', ymd(trip.reminders[0].untilAt), '2026-11-30');
ok('话里说清共几天', /共 6 天/.test(trip.text), trip.text);
ok('不追着问"几点"', !/几点？|给我个时间点/.test(trip.text), trip.text);

const durNoClock = offline.respond('25号开始写论文，要写三天', empty(), { now: NOW });
eq('只说日子 + 时长也认', ymd(durNoClock.reminders[0].dueAt) + '~' + ymd(durNoClock.reminders[0].untilAt), '2026-11-25~2026-11-27');
ok('不问几点', !/几点？/.test(durNoClock.text));

// 他明说"时间还没定"的，仍是占位：只是这几天都占着
const vagueTrip = offline.respond('17号到19号去杭州出差，时间还没定', empty(), { now: NOW });
ok('明说没定的还是占位', vagueTrip.reminders[0].vague === true);
eq('占住 12/17–12/19', ymd(vagueTrip.reminders[0].dueAt) + '~' + ymd(vagueTrip.reminders[0].untilAt), '2026-12-17~2026-12-19');

/* ------------------------------------------------------------------ */
console.log('\n④ 提醒在"开始前"，不是只在开始那一刻');
/* ------------------------------------------------------------------ */

const lead = agenda.leadOf('提前一小时提醒我写论文');
eq('说得出的提前量', lead, 60);
const at = agenda.notifyAt({
  dueAt: '2026-11-25T09:00:00+08:00',
  untilAt: '2026-11-27T23:59:59+08:00',
  leadMinutes: 60,
  createdAt: '2026-11-24T10:00:00+08:00'
});
eq('提前一小时 → 08:00', hm(at), '08:00');
ok('提前量不会早于登记那一刻', at >= new Date('2026-11-24T10:00:00+08:00').getTime());

// 已经开始、还没结束的一段：仍然算数
const ongoing = { title: '去杭州出差', dueAt: '2026-11-23T09:00:00+08:00', untilAt: '2026-11-26T23:59:59+08:00' };
ok('进行中的一段不算过期', agenda.judge('25号到30号去杭州出差', ongoing, [], NOW).ok);
const ended = { title: '去杭州出差', dueAt: '2026-11-10T09:00:00+08:00', untilAt: '2026-11-15T23:59:59+08:00' };
eq('已经过完的一段不再记', agenda.judge('25号到30号去杭州出差', ended, [], NOW).reason, 'past-due');

/* ------------------------------------------------------------------ */
console.log('\n⑤ 落库：终点留得住，改期/改时长都对得上');
/* ------------------------------------------------------------------ */

store.clearAll ? store.clearAll() : null;
const saved = store.addReminder({
  title: '写论文', dueAt: '2026-11-25T09:00:00+08:00', untilAt: '2026-11-27T23:59:59+08:00',
  leadMinutes: 30
});
eq('终点进了库', ymd(saved.untilAt), '2026-11-27');
ok('库里的这条是一段', agenda.isSpan(saved));
eq('几天', agenda.spanDays(saved), 3);

const again = store.addReminder({
  title: '写论文', dueAt: '2026-11-25T09:00:00+08:00', untilAt: '2026-11-29T23:59:59+08:00'
});
ok('同一件事改了时长 → 就地改，不新增', again.id === saved.id);
eq('终点跟着换', ymd(again.untilAt), '2026-11-29');
eq('库里只有一条', store.get().reminders.filter(r => r.title === '写论文').length, 1);

// 短段改期：长度跟着走（25–27 三天挪到 26 号 → 26–28）
const short = store.addReminder({
  title: '改论文', dueAt: '2026-11-25T09:00:00+08:00', untilAt: '2026-11-27T23:59:59+08:00'
});
store.updateReminder(short.id, { dueAt: '2026-11-26T10:00:00+08:00' });
const short2 = store.get().reminders.find(r => r.id === short.id);
eq('短段整体挪，长度不变', ymd(short2.dueAt) + '~' + ymd(short2.untilAt), '2026-11-26~2026-11-28');

// 长段改点：终点是他给的日子，不跟着被推走
const long = store.addReminder({
  title: '去杭州出差', dueAt: '2026-12-02T09:00:00+08:00', untilAt: '2026-12-07T23:59:59+08:00'
});
store.updateReminder(long.id, { dueAt: '2026-12-02T15:00:00+08:00' });
const long2 = store.get().reminders.find(r => r.id === long.id);
eq('长段只挪起点', ymd(long2.untilAt), '2026-12-07');

// 五天的那条也是长段：改点保留终点
store.updateReminder(again.id, { dueAt: '2026-11-26T10:00:00+08:00' });
eq('五天的一段只挪起点', ymd(store.get().reminders.find(r => r.id === again.id).untilAt), '2026-11-29');

/* ------------------------------------------------------------------ */
console.log('\n⑥ 模型那边也看得见"这一段"');
/* ------------------------------------------------------------------ */

const digest = prompts.reminderDigest({
  reminders: [{
    title: '写论文', dueAt: '2026-11-25T09:00:00+08:00', untilAt: '2026-11-27T23:59:59+08:00'
  }]
}, NOW);
ok('摘要写出来头和尾', /11\/25 09:00 起，到 11\/27/.test(digest), digest);
ok('还报了一共几天', /共 3 天/.test(digest), digest);

ok('提示词要求给 untilAt', /untilAt/.test(prompts.buildAnalysis ? prompts.buildAnalysis({}, {}) : ''));
// 补终点这件事现在落在统一的时间解析里（lib/correct.dueFrom 调 offline.spanEnd），
// 服务端只是把原话喂给它——判据跟着搬家，意思没变。
ok('服务端会替模型补终点', /offline\.spanEnd\(/.test(fs.readFileSync(path.join(ROOT, 'lib/correct.js'), 'utf8')));
ok('手动添加也收 untilAt', /const untilAt = reminderDate\(body\.untilAt\)/.test(SERVER));

/* ------------------------------------------------------------------ */
console.log('\n⑦ 日历与记事簿：整段都标，段首才写名字');
/* ------------------------------------------------------------------ */

ok('日历算日子时认 untilAt', /function calRange\(rem\)[\s\S]{0,300}rem\.untilAt/.test(SRC));
ok('会响的一段单独分桶', /spans: \[\]/.test(SRC) && /else if \(spanned\) cell\.spans\.push/.test(SRC));
ok('段首有"几天"的小标', /class="cal-span">' \+ spanDaysOf\(bandHead\[0\]\) \+ '天</.test(SRC));
ok('只挂在看得见的段首，不是每天都重复', /const bandHead = mk\.spans\.filter/.test(SRC));
ok('格子连着涂色', /has-span/.test(SRC) && /\.cal-cell\.has-span\{/.test(CSS));
ok('点某天能看到"第 N 天"', /第 ' \+ idx \+ '\/' \+ spanDaysOf\(r\) \+ ' 天</.test(SRC));
ok('记事簿写出"到几号 · 共几天"', /共 ' \+ spanDaysOf\(r\) \+ ' 天/.test(SRC));
ok('进行中的标"进行中"', /running \? '进行中'/.test(SRC));
ok('到点弹窗也说清这一段', /这一段 <b>/.test(SRC));
ok('日程卡写出起止', /起，到 /.test(SRC));

/* ------------------------------------------------------------------ */
console.log('\n⑧ 并着说的两天：「周三和周四」也是一段');
/* ------------------------------------------------------------------ */

/*
 * 用户报的：说「周三和周四两天，具体时间还不清楚」，
 * 日历上只有周三那天被标上，周四空着。
 * 根因是只认「到/至」那种写法，并列的两个日子被压成第一天。
 */
const P12 = new Date('2026-12-01T10:00:00+08:00');   // 周二，正好在"下周"之前
const pair = s => offline.parseWhen(s, NOW);
eq('「周三和周四两天」到周四', ymd(pair('周三和周四两天').until), '2026-11-26');
eq('一共两天', pair('周三和周四两天').spanDays, 2);
eq('顿号也认', ymd(pair('周三、周四两天去参加志愿活动').until), '2026-11-26');
eq('日号并着说也认', ymd(pair('9号和10号两天去体检').until), '2026-12-10');
eq('不带连接词的「周五周六两天」也认', ymd(pair('周五周六两天去露营').until), '2026-11-28');
eq('隔了一天的不连成一段', pair('周三和周五').until, undefined);
eq('隔几天但天数对得上才算', ymd(pair('9号和12号四天').until), '2026-12-12');
eq('天数对不上就不算一段', pair('9号和12号两天').until, undefined);
eq('「周五之前」仍不算终点', pair('周三和周四之前交完').until, undefined);
eq('标题不留一个"和"', offline.taskTitleOf('周三和周四两天'), '');
eq('标题取到真正要做的事', offline.taskTitleOf('周三、周四两天去参加志愿活动'), '去参加志愿活动');
eq('标题不留"明"', offline.taskTitleOf('明后天两天去体检'), '去体检');
eq('标题不留"今明"', offline.taskTitleOf('今明两天交材料'), '交材料');

/* 同族的几种说法：两天缩在一个词里说、两个周几并着写、右端省了周次 */
eq('「明后天两天」从明天算', ymd(pair('明后天两天去体检').due) + '~' + ymd(pair('明后天两天去体检').until), '2026-11-25~2026-11-26');
eq('「明天和后天两天」起点不回退', ymd(pair('明天和后天两天去体检').due), '2026-11-25');
eq('「今明两天」从今天算', ymd(pair('今明两天交材料').due), '2026-11-24');
eq('「周三四两天」', ymd(pair('周三四两天去体检').until), '2026-11-26');
eq('「周末两天」到周日', ymd(pair('周末两天去露营').until), '2026-11-29');
eq('「下周三和周四」不再只记一天', ymd(pair('下周三和周四两天去参加志愿活动').until), '2026-12-03');
eq('「30号和1号」跨月', ymd(pair('30号和1号两天结账').until), '2026-12-01');
eq('「下周三到周五」右端顺延到那一周', ymd(pair('下周三到周五去杭州出差').until), '2026-12-04');
eq('「明早九点开始写论文，要写三天」不受影响', ymd(pair('明早九点开始写论文，要写三天').until), '2026-11-27');

ok('rangeOf 认出并着的两天', (() => {
  const r = offline.rangeOf('周三和周四两天', NOW);
  return r && r.days === 2 && ymd(r.from) === '2026-11-25' && ymd(r.to) === '2026-11-26';
})());
ok('rangeOf 不把「周三和周五」当一段', offline.rangeOf('周三和周五', NOW) === null);

/* 挂起的是"下周"，他答"周三和周四"：那两个日子得落在他说的那一周里 */
const pendWeek = {
  need: 'day', title: '去参加志愿活动',
  dueAt: new Date('2026-12-07T00:00:00+08:00').toISOString(),
  day: '下周（12/7–12/13）', part: '', src: '去参加志愿活动', quiet: true,
  span: {
    kind: 'week', label: '下周（12/7–12/13）',
    from: new Date('2026-12-07T00:00:00+08:00').toISOString(),
    to: new Date('2026-12-13T00:00:00+08:00').toISOString()
  }
};
const r1 = offline.resolvePending(pendWeek, '周三和周四两天，具体时间还不清楚', P12, empty());
ok('先落成一段占位', r1 && r1.reminder && r1.reminder.vague === true, r1 && r1.line);
eq('起点按他说的那一周算（12/9）', r1 && ymd(r1.reminder.dueAt), '2026-12-09');
eq('终点跟着到 12/10', r1 && ymd(r1.reminder.untilAt), '2026-12-10');
ok('话里说清是一段两天', r1 && /12\/9–12\/10/.test(r1.line) && /先不单独响铃/.test(r1.line), r1 && r1.line);

const r2 = offline.resolvePending(r1.follow, '我知道了，是早上九点开始', P12, empty());
ok('补钟点后转正', r2 && r2.reminder && !r2.reminder.vague, r2 && r2.line);
eq('起点落在 12/9 09:00', r2 && ymd(r2.reminder.dueAt) + ' ' + hm(r2.reminder.dueAt), '2026-12-09 09:00');
eq('尾巴没丢，还是到 12/10', r2 && ymd(r2.reminder.untilAt), '2026-12-10');
ok('念的时候说"09:00 开始"', r2 && /09:00 开始，到 12\/10/.test(r2.line), r2 && r2.line);

/* 占位本来铺着一段，补个钟点就只剩一天——这是最常见的那种"丢尾巴" */
const seed = store.addReminder(Object.assign(offline.mkReminder('去参加志愿活动',
  new Date('2026-12-09T00:00:00+08:00'), new Date('2026-12-10T23:59:59+08:00')), { vague: true }));
const vagueRem = (store.get().reminders || []).find(r => r.id === seed.id);
ok('占位在库里铺着两天', !!vagueRem && ymd(vagueRem.untilAt) === '2026-12-10', vagueRem && vagueRem.untilAt);
store.updateReminder(vagueRem.id, { dueAt: new Date('2026-12-09T09:00:00+08:00').toISOString(), vague: false });
const settled = (store.get().reminders || []).find(r => r.id === vagueRem.id);
eq('转正后终点还在', settled && ymd(settled.untilAt), '2026-12-10');
eq('转正后不再是占位', settled && settled.vague, false);
eq('转正后告诉日历天数', settled && offline.spanDaysOf(settled), 2);

/* ------------------------------------------------------------------ */
try { store.flush(); } catch (_) { }
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { }

console.log('\n长时间事件：' + pass + ' 项通过，' + fail + ' 项失败');
process.exit(fail ? 1 : 0);

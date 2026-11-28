'use strict';
/**
 * 有名字的时段：「周末」「工作日」「节假日」，以及元旦/春节/国庆……
 *
 * 要钉住的是四件事：
 *   ① 周末是**两天**（周六加周日），不是周六一天；下周末、下下周末各归各周
 *   ② 这些都是"一段"：落库时带着起止（untilAt），日历上整段连着标
 *   ③ 反馈不能自相矛盾：说的是周末就问"周六还是周日"，答"周六上午九点"
 *      就只占周六，答"两天都在"才占满两天
 *   ④ 认得出之后不能乱记：「工作日晚上跑步」是作息不是日程；
 *      「周六上午九点」这种纯时间句不能当成"目的地"写进档案
 *
 * 节假日按国务院办公厅公布的放假安排（2026、2027 两年），表里没有的年份不猜农历。
 * 不读写真档案，纯函数对表。
 */
const path = require('path');
const fs = require('fs');

const period = require('../lib/period');
const offline = require('../lib/offline');
const agenda = require('../lib/agenda');
const deepen = require('../lib/deepen');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

const THU = new Date('2026-11-26T19:00:00+08:00');   // 周四
const SAT = new Date('2026-11-28T10:00:00+08:00');   // 周六
const SUN_AM = new Date('2026-11-29T10:00:00+08:00');// 周日上午
const SUN_PM = new Date('2026-11-29T19:00:00+08:00');// 周日晚上
const md = d => { const x = new Date(d); return (x.getMonth() + 1) + '/' + x.getDate(); };
const ymd = d => { const x = new Date(d); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
const span = per => per ? md(per.from) + '–' + md(per.to) + '（' + per.days + '天）' : 'null';

/* ------------------------------------------------------------------ */
console.log('\n── 1. 周末是两天 ──');
/* ------------------------------------------------------------------ */
{
  /*
   * 现场：他说"这周末去爬山"，回复只提"周六 09:00"，
   * 周日那一整天凭空消失。周末本来就是周六加周日。
   */
  for (const t of ['周末去爬山', '这周末去爬山', '本周末', '双休去补觉', '双休日睡到中午']) {
    const per = period.of(t, THU);
    eq('周四说「' + t + '」→ 周六到周日', span(per), '11/28–11/29（2天）');
  }
  eq('下周末是下一周的周六周日', span(period.of('下周末去露营', THU)), '12/5–12/6（2天）');
  eq('下下周末再往后一周', span(period.of('下下周末', THU)), '12/12–12/13（2天）');
  eq('上周末是刚过去的那个', span(period.of('上周末', THU)), '11/21–11/22（2天）');
  // 周六说"周末"就是今天和明天
  eq('周六说「周末」→ 今天到明天', span(period.of('周末', SAT)), '11/28–11/29（2天）');
  // 周日上午还剩半天，说的是眼下这个；下午两点以后说的就是下一个
  eq('周日上午说「周末」→ 还是这个', span(period.of('周末', SUN_AM)), '11/28–11/29（2天）');
  eq('周日晚上说「周末」→ 下一个', span(period.of('周末', SUN_PM)), '12/5–12/6（2天）');
  ok('「周末愉快」不是日程', period.of('周末愉快', THU) === null);
}

/* ------------------------------------------------------------------ */
console.log('\n── 2. 工作日、节假日、具体节日 ──');
/* ------------------------------------------------------------------ */
{
  eq('周四说工作日 → 今天到周五', span(period.of('工作日去图书馆', THU)), '11/26–11/27（2天）');
  eq('周末说工作日 → 下周一整周', span(period.of('工作日', SAT)), '11/30–12/4（5天）');

  /*
   * 节假日按公布的放假安排走，不按"十月一号那一天"猜。
   * 2026：元旦 1/1–1/3、春节 2/15–2/23、清明 4/4–4/6、劳动节 5/1–5/5、
   *       端午 6/19–6/21、中秋 9/25–9/27、国庆 10/1–10/7
   * 2027：元旦 1/1–1/3、春节 2/5–2/13、清明 4/3–4/5、劳动节 5/1–5/5、
   *       端午 6/9、中秋 9/15、国庆 10/1–10/7
   */
  const at = d => new Date(d);
  eq('元旦（2026）', span(period.of('元旦回家', at('2025-12-20T10:00:00+08:00'))), '1/1–1/3（3天）');
  eq('春节（2026）', span(period.of('春节回老家', at('2026-01-20T10:00:00+08:00'))), '2/15–2/23（9天）');
  eq('清明（2026）', span(period.of('清明扫墓', at('2026-03-20T10:00:00+08:00'))), '4/4–4/6（3天）');
  eq('劳动节（2026）', span(period.of('五一去哪玩', at('2026-04-10T10:00:00+08:00'))), '5/1–5/5（5天）');
  eq('国庆（2026）', span(period.of('国庆去旅游', at('2026-09-10T10:00:00+08:00'))), '10/1–10/7（7天）');
  eq('十一也是国庆', span(period.of('十一去趟西安', at('2026-09-10T10:00:00+08:00'))), '10/1–10/7（7天）');
  eq('元旦（2027）', span(period.of('元旦', THU)), '1/1–1/3（3天）');
  eq('春节（2027）', span(period.of('过年回家', THU)), '2/5–2/13（9天）');
  eq('端午（2027）只放一天', span(period.of('端午', at('2026-12-20T10:00:00+08:00'))), '6/9–6/9（1天）');
  // 泛指"放假那几天"：给最近的一个假期
  eq('「节假日」= 最近的假期', span(period.of('节假日出去玩', THU)), '1/1–1/3（3天）');
  eq('「假期」同理', span(period.of('假期去趟海边', THU)), '1/1–1/3（3天）');
  ok('「十一月」不是十一国庆', period.of('十一月十号交报告', THU) === null);
  /*
   * 「国庆后一周」「春节前」说的不是假期本身。
   * 认成假期本身，日程会落到十月一号去，"后一周"直接被吃掉。
   */
  ok('「国庆后一周」不是国庆本身', period.of('国庆后一周交材料', THU) === null);
  ok('「春节前」不是春节本身', period.of('春节前买票', THU) === null);
  ok('「假期结束后」不是假期本身', period.of('假期结束后再说', THU) === null);
  ok('「元旦之后」同理', period.of('元旦之后开始复习', THU) === null);
  // 但带"期间""那几天"的还是这一段
  eq('「国庆期间」还是国庆', span(period.of('国庆期间值班', at('2026-09-10T10:00:00+08:00'))), '10/1–10/7（7天）');
  eq('「春节那几天」还是春节', span(period.of('春节那几天走亲戚', at('2026-12-20T10:00:00+08:00'))), '2/5–2/13（9天）');
}

/* ------------------------------------------------------------------ */
console.log('\n── 3. 落成日程：起止都带着 ──');
/* ------------------------------------------------------------------ */
{
  const w = offline.parseWhen('这周末去爬山', THU);
  eq('起点是周六早上九点', ymd(w.due) + ' ' + w.due.getHours(), '2026-11-28 9');
  eq('终点是周日结束', ymd(w.until), '2026-11-29');
  eq('一共两天', w.spanDays, 2);
  eq('这一段认得出来是周末', w.span && w.span.kind, 'weekend');

  const q = offline.clockAsk('这周末去爬山', THU);
  eq('没说几点 → 先问哪天、几点', q && q.need, 'day');
  ok('问句里两天都写出来', /这周末（11\/28–11\/29）/.test(q.question), q.question);
  ok('问法是"周六还是周日"', /周六还是周日/.test(q.question), q.question);
  ok('给的例子也在一段之内', /周六上午九点/.test(q.question), q.question);

  // 说了钟点的：直接按整段记（会响的那条），不再追问
  const w2 = offline.parseWhen('周末上午九点去爬山', THU);
  ok('说了钟点就算数', w2.clock && w2.clock.hour === 9, w2.clock);
}

/* ------------------------------------------------------------------ */
console.log('\n── 4. 他答一句，落在正确的那一天 ──');
/* ------------------------------------------------------------------ */
{
  const q = offline.clockAsk('这周末去爬山', THU);
  const p = Object.assign({}, q, { askedAt: THU.toISOString() });

  const sat = offline.resolvePending(p, '周六上午九点', THU, { reminders: [] });
  ok('周六上午九点 → 落库', !!(sat && sat.reminder), sat && sat.line);
  eq('落在 11/28', ymd(sat.reminder.dueAt), '2026-11-28');
  eq('时间是 09:00', sat.reminder.dueAt.slice(11, 16), '01:00');
  ok('只占周六这一天，不占满周末', !sat.reminder.untilAt, sat.reminder.untilAt);
  ok('回复说得清是哪一天', /11\/28/.test(sat.line), sat.line);

  const sun = offline.resolvePending(p, '周日下午三点', THU, { reminders: [] });
  eq('周日下午三点 → 落在 11/29', ymd(sun.reminder.dueAt), '2026-11-29');
  ok('也是单天', !sun.reminder.untilAt);

  const both = offline.resolvePending(p, '两天都在外面', THU, { reminders: [] });
  ok('"两天都在"→ 整段', !!(both && both.reminder && both.reminder.untilAt), both && both.reminder);
  eq('整段起点 11/28', ymd(both.reminder.dueAt), '2026-11-28');
  eq('整段终点 11/29', ymd(both.reminder.untilAt), '2026-11-29');

  // 假期也一样：说"1月2号走"就落那一天，不说就整段
  const hq = offline.clockAsk('元旦去滑雪', THU);
  const hp = Object.assign({}, hq, { askedAt: THU.toISOString() });
  const one = offline.resolvePending(hp, '1月2号', THU, { reminders: [] });
  eq('元旦里挑一天 → 落在 2027', one && one.reask && one.reask.day, '1/2 周六');
  const two = offline.resolvePending(hp, '1月2号上午十点', THU, { reminders: [] });
  eq('元旦第二天十点', two && ymd(two.reminder.dueAt), '2027-01-02');
  ok('不占满三天', two && !two.reminder.untilAt);
}

/* ------------------------------------------------------------------ */
console.log('\n── 5. 别把作息记成日程、别把时间记成答案 ──');
/* ------------------------------------------------------------------ */
{
  // 「工作日晚上跑步」是在说作息：不该落成"周四周五两天跑步"
  ok('工作日 + 晚上跑步 是习惯，不是日程', !agenda.wantsReminder('工作日晚上跑步'), agenda.analyze('工作日晚上跑步'));
  ok('也不该追着问几点', offline.clockAsk('工作日晚上跑步', THU) === null);

  // 节日名不是事的一部分
  eq('元旦回家 → 回家', offline.taskTitleOf('元旦回家'), '回家');
  eq('国庆去旅游 → 去旅游', offline.taskTitleOf('国庆去旅游'), '去旅游');
  eq('十一去西安 → 去西安', offline.taskTitleOf('十一去西安'), '去西安');
  eq('工作日晚上跑步 → 跑步', offline.taskTitleOf('工作日晚上跑步'), '跑步');
  eq('「十一点」不能当成十一国庆剥掉', offline.taskTitleOf('中午十一点'), '');
  eq('明天十一点开会 → 开会', offline.taskTitleOf('明天十一点开会'), '开会');

  /*
   * 三问没有时间那一格：以前问"去哪儿/去几天/和谁去"，
   * 他答一句"周六上午九点"就被记成「目的地：周六上午九点」，时间反而没落日历。
   */
  eq('周末这件事，三问先让路', deepen.plan('这周末去爬山', { clues: [], messages: [] }, { now: THU }), null);
  const sess = {
    id: 'deep_x', topic: 'travel', title: '出门', verb: '去', gen: false,
    src: '这周末去爬山', items: [
      { key: 'where', kind: 'free', dim: 'location', label: '目的地', ask: '去哪儿？' },
      { key: 'days', kind: 'dur', dim: 'routine', label: '出行天数', ask: '去几天？' }
    ], rounds: 0, askedAt: THU.toISOString()
  };
  const r = deepen.turn(sess, '周六上午九点', THU, { clues: [], messages: [] });
  ok('纯时间句不当成"目的地"', !r || !(r.clues || []).length, r && r.clues);
}

/* ------------------------------------------------------------------ */
console.log('\n── 6. 不许退回去 ──');
/* ------------------------------------------------------------------ */
{
  const OFF = fs.readFileSync(path.join(__dirname, '..', 'lib', 'offline.js'), 'utf8');
  const DEEP = fs.readFileSync(path.join(__dirname, '..', 'lib', 'deepen.js'), 'utf8');
  const AG = fs.readFileSync(path.join(__dirname, '..', 'lib', 'agenda.js'), 'utf8');
  const PER = fs.readFileSync(path.join(__dirname, '..', 'lib', 'period.js'), 'utf8');

  ok('时段解析只在一处（lib/period.js）', /function of\(text, now\)/.test(PER) && /HOLIDAYS/.test(PER));
  ok('parseWhen 先问时段，再问周几', OFF.indexOf('period.of(t, nowD)') < OFF.indexOf('const wm = t.match(/(下下|下|这|本)?'));
  ok('有名字的一段，日历上带起止', /period\.isNamed\(span\.kind\)/.test(OFF));
  ok('上班日/工作日当习惯，不当一次日程', /HABIT = \/[^/]*工作日/.test(AG));
  ok('三问遇到"周末没说几点"就让路', /period\.isNamed\(w0\.span\.kind\)/.test(DEEP));
  ok('开放题不收纯时间句', /offline\.taskTitleOf\(seg\)/.test(DEEP));
  // 2026/2027 的放假安排对着通知对表
  ok('2026 春节九天', /id: 'spring', name: '春节', from: \[2, 15\], to: \[2, 23\]/.test(PER));
  ok('2027 春节九天', /id: 'spring', name: '春节', from: \[2, 5\], to: \[2, 13\]/.test(PER));
}

/* ------------------------------------------------------------------ */
console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 项通过，' + fail + ' 项失败\n');
if (fail) process.exitCode = 1;

'use strict';
/**
 * 「我说明天下午三点，你记成三点二十」「我说的是明天，你记成今天」
 *
 * 用户报的现象：偶尔会出现日程时间不是他说的那个。
 * 查下来是两处：
 *   ① 模型偶尔会把钟点算歪——「下午三点」写成 03:00、「今晚八点」落到 08:00、
 *      「明天」算成今天；更隐蔽的一种是他只说了哪天，模型自己替他挑了个 9:00。
 *      这条路径以前只看"是不是过去""是不是一年以后"，从不和他原话对一遍。
 *   ② 本地解析器自己也有几处读错：「四点一刻」读成 4:01、「差五分十点」读成 10:05。
 *      离线模式下这就是唯一答案，一错就是一刻钟。
 *
 * 这一组盯的是：
 *   钟点读法（一刻/三刻/差几分/零几分/整）
 *   落库前对表：算错钟点的按原话改回来，算错日子的改回那天
 *   他根本没给钟点的，不许替他挑一个——按整天记着，不响铃
 *   多任务句里按标题对上是哪一件，对不上就不动
 *   本地也读不出来的，不猜（原样放行）
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-audit-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;

const store = require('../lib/store');
const agenda = require('../lib/agenda');
const offline = require('../lib/offline');

const ROOT = path.join(__dirname, '..');
const SERVER = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', JSON.stringify(got) === JSON.stringify(want), { got, want });
}

// 2026-11-25 周三 19:00（本地时区）
const NOW = new Date(2026, 10, 25, 19, 0, 0);
const at = (y, m, d, h, mi) => new Date(y, m - 1, d, h, mi, 0, 0);
const hm = v => {
  const d = new Date(v);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
};
const ymd = v => {
  const d = new Date(v);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
};

/* ------------------------------------------------------------------ */
console.log('\n① 钟点读法：差一个字，差一刻钟');
/* ------------------------------------------------------------------ */
eq('「四点一刻」是 4:15', offline.clockOf('明天四点一刻开会'), { hour: 4, minute: 15 });
eq('「四点三刻」是 4:45', offline.clockOf('明天四点三刻开会'), { hour: 4, minute: 45 });
eq('「差五分十点」是 9:55', offline.clockOf('明天差五分十点开会'), { hour: 9, minute: 55 });
eq('「十点差五分」也是 9:55', offline.clockOf('明天十点差五分开会'), { hour: 9, minute: 55 });
eq('「十点零五」是 10:05', offline.clockOf('明天上午十点零五开会'), { hour: 10, minute: 5 });
eq('「九点整」是 9:00', offline.clockOf('明天九点整开会'), { hour: 9, minute: 0 });
eq('「晚上差五分十二点」是 23:55', offline.clockOf('晚上差五分十二点睡'), { hour: 23, minute: 55 });
eq('「九点二十」还是 9:20', offline.clockOf('明天九点二十开会'), { hour: 9, minute: 20 });
eq('「下午三点半」还是 15:30', offline.clockOf('下午三点半'), { hour: 15, minute: 30 });
eq('冒号写法照旧（10:05）', offline.clockOf('10:05 开会'), { hour: 10, minute: 5 });

// 时间读对了，标题也别被"一刻"切坏（以前会剩个"刻开会"）
eq('「四点一刻」的标题是「开会」', offline.taskTitleOf('明天四点一刻开会'), '开会');
eq('「差五分十点」的标题是「开会」', offline.taskTitleOf('明天差五分十点开会'), '开会');
eq('「十点差五分」的标题是「开会」', offline.taskTitleOf('明天十点差五分开会'), '开会');

console.log('\n② 算错钟点：按原话改回来');
/* ------------------------------------------------------------------ */
{
  // 「下午三点」被写成 03:00
  const a = offline.auditWhen('明天下午三点开会', '开会', at(2026, 11, 26, 3, 0), NOW);
  ok('判为要改', a.action === 'fix', a);
  eq('时刻改回 15:00', hm(a.dueAt), '15:00');
  eq('日子还是明天', ymd(a.dueAt), '2026-11-26');
}
{
  // 「今晚八点」被写成 08:00（当天早上已经过去）
  const a = offline.auditWhen('今晚八点给家里打电话', '给家里打电话', at(2026, 11, 25, 8, 0), NOW);
  ok('判为要改', a.action === 'fix', a);
  eq('时刻改回 20:00', hm(a.dueAt), '20:00');
  eq('日子还是今天', ymd(a.dueAt), '2026-11-25');
}
{
  // 「明天」被算成今天
  const a = offline.auditWhen('明天上午十点开会', '开会', at(2026, 11, 25, 10, 0), NOW);
  ok('判为要改', a.action === 'fix', a);
  eq('日子改回明天', ymd(a.dueAt), '2026-11-26');
  eq('时刻还是 10:00', hm(a.dueAt), '10:00');
}
{
  // 「后天九点半」被写成 9:00
  const a = offline.auditWhen('后天九点半体检', '体检', at(2026, 11, 27, 9, 0), NOW);
  ok('判为要改', a.action === 'fix', a);
  eq('改回 09:30', hm(a.dueAt), '09:30');
}
{
  // 「四点一刻」：模型给 4:01（本地以前也这么读），现在两边都该是 4:15
  const a = offline.auditWhen('明天四点一刻开会', '开会', at(2026, 11, 26, 4, 1), NOW);
  ok('判为要改', a.action === 'fix', a);
  eq('改回 04:15', hm(a.dueAt), '04:15');
}
{
  // 跨天的一段：模型只给了起点，本地认出"要写三天"，尾巴要补上
  const a = offline.auditWhen('明早九点开始写论文，要写三天', '写论文', at(2026, 11, 26, 9, 0), NOW);
  ok('起点本来就对', a.action === 'ok', a);
  eq('起点 09:00', hm(a.dueAt), '09:00');
  ok('终点补到 11/28', a.untilAt && ymd(a.untilAt) === '2026-11-28', a.untilAt);
}

console.log('\n③ 本来就对：一个字都不动');
/* ------------------------------------------------------------------ */
{
  const due = at(2026, 11, 26, 15, 0);
  const a = offline.auditWhen('明天下午三点开会', '开会', due, NOW);
  ok('判为放行', a.action === 'ok', a);
  ok('时间原样', new Date(a.dueAt).getTime() === due.getTime(), a.dueAt);
}
{
  // 差不到一分钟：当成同一刻（别为了 20 秒把模型给的整点改掉）
  const a = offline.auditWhen('明天下午三点开会', '开会', at(2026, 11, 26, 15, 0), NOW);
  ok('同一分钟算对得上', a.action === 'ok', a);
}
{
  // 「三点多」这种本地只读到 15:00 的，模型给 15:20 更贴近他的话
  const a = offline.auditWhen('明天下午三点多开会', '开会', at(2026, 11, 26, 15, 20), NOW);
  ok('「三点多」认模型的 15:20', a.action === 'ok' && hm(a.dueAt) === '15:20', a);
}
{
  // 本地完全读不出时间：不猜
  const due = at(2026, 11, 26, 9, 0);
  const a = offline.auditWhen('就那个', '开会', due, NOW);
  ok('读不出就放行', a.action === 'ok', a);
  ok('时间不动', new Date(a.dueAt).getTime() === due.getTime(), a.dueAt);
}
{
  // 「三周后」是一段，server 那边由 fuzzy 接管，这里不插手
  const a = offline.auditWhen('三周后交报告', '交报告', at(2026, 12, 16, 9, 0), NOW);
  ok('估摸的段不碰', a.action === 'ok', a);
}

console.log('\n④ 多任务句：按标题对上是哪一件');
/* ------------------------------------------------------------------ */
{
  const text = '明早九点交报告，下午三点去体检';
  const a1 = offline.auditWhen(text, '交报告', at(2026, 11, 26, 9, 0), NOW);
  ok('第一条本来就对', a1.action === 'ok', a1);
  const a2 = offline.auditWhen(text, '去体检', at(2026, 11, 26, 3, 0), NOW);
  ok('第二条判为要改', a2.action === 'fix', a2);
  eq('第二条改回 15:00', hm(a2.dueAt), '15:00');
}
{
  // 标题对不上：宁可不动，也不把另一件事的时间扣到这条头上
  const text = '明早九点交报告，下午三点去体检';
  const a = offline.auditWhen(text, '买菜', at(2026, 11, 26, 9, 0), NOW);
  ok('标题沾不上就不动', a.action === 'ok', a);
}

console.log('\n⑤ 他没说几点：不许替他挑一个');
/* ------------------------------------------------------------------ */
{
  const a = offline.auditWhen('明天交报告', '交报告', at(2026, 11, 26, 9, 0), NOW);
  ok('判为按整天记', a.action === 'vague', a);
  eq('日子还是明天', ymd(a.dueAt), '2026-11-26');
  eq('时刻归零（不落 9:00）', hm(a.dueAt), '00:00');
  ok('带着"问几点"的那一问', a.ask && a.ask.need === 'clock', a.ask);
}
{
  const a = offline.auditWhen('下周三面试', '面试', at(2026, 12, 2, 9, 0), NOW);
  ok('「下周三」也只到日子', a.action === 'vague', a);
  eq('日子是 12/02', ymd(a.dueAt), '2026-12-02');
}
{
  // 一句话两件事时，clockAsk 的日子属于整句，不能拿来按整天记
  const text = '明早九点交报告，下午三点去体检';
  const a = offline.auditWhen(text, '去买菜', at(2026, 11, 26, 9, 0), NOW);
  ok('多任务句不乱降级', a.action === 'ok', a);
}

console.log('\n⑥ 落库：整天的那条不响铃');
/* ------------------------------------------------------------------ */
{
  store.clearMessages();
  const a = offline.auditWhen('明天交报告', '交报告', at(2026, 11, 26, 9, 0), NOW);
  const item = store.addReminder({
    title: '交报告', dueAt: a.dueAt, vague: true, leadMinutes: null, leadAsked: true
  }, { dedupe: false });
  ok('记上了', !!item, item);
  eq('标成整天', item.vague, true);
  ok('不排提醒时间', agenda.notifyAt(item) === null, agenda.notifyAt(item));
}

console.log('\n⑦ 服务端：对表发生在落库之前');
/* ------------------------------------------------------------------ */
ok('落库前调了对表', /r = auditReminderTime\(r, text, send\)/.test(SERVER));
ok('对表在总闸之前',
  SERVER.indexOf('auditReminderTime(r, text, send)') < SERVER.indexOf('agenda.judge(judgeText, r'));
ok('对表只看他这一句（不是拼了上文的 judgeText）',
  /auditReminderTime\(r, text, send\)/.test(SERVER));
ok('改过的时间写进日志，出事能查',
  /时间按原话订正/.test(SERVER));
ok('降级为整天的会给一句说明',
  /没说几点，我先按整天记着，不响铃/.test(SERVER));
ok('模糊的段（三周后）不经过对表',
  // 占位照旧整条放过；唯一例外是这句话本身就是期限（"下周一之前"），那是要响的全天
  /if \(r\.vague\) \{[\s\S]{0,220}?if \(!\(a && a\.allDay\)\) return r;/.test(SERVER));
{
  // 模型把「明天下午三点」算成今天 → 落到 sanitize 时已经是过去，会被整条扔掉。
  // 所以在进 sanitize 之前就得改回来，否则"时间错"最后变成"事也丢了"。
  const DET = fs.readFileSync(path.join(ROOT, 'lib/detective.js'), 'utf8');
  ok('进 sanitize 之前先对表', /\.map\(r => auditModelTime\(r, text\)\)/.test(DET));
  ok('对表排在 sanitize 前面',
    DET.indexOf('auditModelTime(r, text)') < DET.indexOf('sanitizeReminder(r)'));
}

/* ------------------------------------------------------------------ */
try { store.flush(); } catch (_) { }
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { }

console.log('\n时间对表：' + pass + ' 项通过，' + fail + ' 项失败');
process.exit(fail ? 1 : 0);

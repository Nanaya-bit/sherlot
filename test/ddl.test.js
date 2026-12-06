'use strict';
/**
 * 带截止的模糊时间：「下周一之前」「月底前」「三天内」「12月3号前」
 *
 * 以前这类话只有两种下场：
 *   折成"那天 09:00"——替他说了个他没说的钟点，到点一响就是在编；
 *   或者一路追问"几点"——他要的是"在这之前办完"，根本不是一个时刻。
 *
 * 现在统一按一套读法：
 *   截止日   那句话指到的那一天（「下周一之前」= 下周一）
 *   全天     日历上占的是整天，不写某个钟点
 *   20:00    默认在截止那天晚上八点提一次——再往后这一天就过去了
 *
 * 这份测试只钉四件事：读得对、不误伤、落库后真会响、界面与提示词说的是同一套。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), 'sherlot-ddl-test-' + Date.now().toString(36));
process.env.SHERLOT_DATA = DIR;
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

const ddl = require('../lib/ddl');
const offline = require('../lib/offline');
const agenda = require('../lib/agenda');
const store = require('../lib/store');
const push = require('../lib/push');
const ask = require('../lib/ask');
const correct = require('../lib/correct');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  fail++;
  console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : ''));
}
function eq(name, got, want) {
  ok(name + '（得到 ' + JSON.stringify(got) + '）', JSON.stringify(got) === JSON.stringify(want), got);
}

/** 2026-11-27 是周五，22:00——今晚八点已经过了，正好压一压边界 */
const NOW = new Date(2026, 10, 27, 22, 0, 0);
const at = (m, d, h, mi) => new Date(2026, m - 1, d, h || 0, mi || 0, 0, 0);
const same = (a, b) => a && b && Math.abs(a.getTime() - b.getTime()) < 60000;

function main() {
  /* ① 认得出：周几 / 哪一周 / 哪个月 / 哪一年 / 哪一天 / 几天内 */
  const HIT = [
    ['下周一之前', 'weekday', at(11, 30)],
    ['下周一以前', 'weekday', at(11, 30)],
    ['下周一前', 'weekday', at(11, 30)],
    ['下下周一之前', 'weekday', at(12, 7)],
    ['周五前', 'weekday', at(11, 27)],      // 今天就是周五：截止就是今天
    ['下周之前', 'week', at(11, 29)],      // 下周开始之前 = 这周日
    ['本周内', 'week', at(11, 29)],
    ['这周内', 'week', at(11, 29)],
    ['下周内', 'week', at(12, 6)],         // 下一周结束 = 下周日
    ['月底前', 'month', at(11, 30)],
    ['月底之前', 'month', at(11, 30)],
    ['下个月之前', 'month', at(11, 30)],
    ['下个月内', 'month', at(12, 31)],
    ['这个月内', 'month', at(11, 30)],
    ['年底之前', 'year', at(12, 31)],
    ['明年之前', 'year', at(12, 31)],
    ['12月3号前', 'date', at(12, 3)],
    ['3号之前', 'date', at(12, 3)],
    ['三天内', 'count', at(11, 30)],
    ['三天之内', 'count', at(11, 30)],
    ['一周内', 'count', at(12, 4)],
    ['两个月内', 'count', new Date(2027, 0, 31)],
    ['今天之内', 'today', at(11, 27)],
    ['今晚之前', 'today', at(11, 27)]
  ];
  for (const [t, kind, day] of HIT) {
    const r = ddl.detect(t, NOW);
    ok('认得出「' + t + '」', r && r.kind === kind, r && r.kind);
    ok('「' + t + '」落在 ' + (day.getMonth() + 1) + '/' + day.getDate(), r && same(r.day, day), r && r.day);
  }

  /* ② 不误伤：普通日子、过去的一段、钟点的前后 */
  const MISS = ['下周一', '月底', '周五', '三天前', '三个月之前', '上周三之前', '上个月月底前',
    '下午三点之前', '一周年之前', '下周', '12月3号', '明天下午三点'];
  for (const t of MISS) ok('「' + t + '」不算期限', ddl.detect(t, NOW) === null, ddl.detect(t, NOW));

  /* ③ 读成"截止那天 20:00"，不是 09:00 */
  const w = offline.parseWhen('下周一之前', NOW);
  ok('parseWhen：due 是截止那天 20:00', same(w.due, at(11, 30, 20, 0)), w.due);
  ok('parseWhen：带上了期限信息', !!(w.deadline && w.deadline.word === '下周一之前'), w.deadline);
  ok('parseWhen：不算"只知道哪天"（不再追问几点）', w.coarse === false, w.coarse);
  ok('parseWhen：也不会被当成"还没定"（不占位不响铃）', w.vague === undefined);

  /* 八点已经过了的那一天：别记一条永远不响的，五分钟后就提 */
  const soon = ddl.detect('今晚之前', NOW);
  ok('今晚 22:00 说"今晚之前"：就在几分钟后响', soon && soon.at.getTime() <= NOW.getTime() + 6 * 60000, soon && soon.at);
  ok('这种会标 soon，回执里说清"八点已经过了"', soon && soon.soon === true);

  /* ④ 本地落库：标题不带"之前"，三样属性一起挂上 */
  const rems = offline.remindersOf('提醒我下周一之前充饭卡', NOW);
  eq('一句话记成一条', rems.length, 1);
  eq('标题是事本身', rems[0].title, '充饭卡');
  ok('标成全天', rems[0].allDay === true);
  eq('期限原话留着，日后说得清', rems[0].deadline, '下周一之前');
  eq('到点就提，不问提前量', rems[0].leadMinutes, 0);
  ok('不是占位：占位不响，这条要响', rems[0].vague !== true);
  ok('dueAt 落在 20:00', same(new Date(rems[0].dueAt), at(11, 30, 20, 0)), rems[0].dueAt);

  const line = offline.reminderLine(rems[0], new Date(rems[0].dueAt), NOW);
  ok('回执说了"全天"', /全天/.test(line), line);
  ok('回执说了"晚上八点提你"', /晚上八点我提你/.test(line), line);
  ok('回执把期限那句还给他', /下周一之前/.test(line), line);
  ok('回执没有编一个 09:00', !/09:00/.test(line), line);

  /* ⑤ 挂起：先问"几点"，他答一个期限，照样接得上 */
  const pend = offline.clockAsk('提醒我明天九点开会', NOW) || {
    need: 'clock', title: '充饭卡', dueAt: null, day: '', part: '', src: '提醒我充饭卡'
  };
  const p2 = Object.assign({}, pend, { title: '充饭卡', dueAt: null, src: '提醒我充饭卡' });
  const done = offline.resolvePending(p2, '下周一之前', NOW, { reminders: [] });
  ok('挂起的那条补上了', !!(done && done.reminder), done);
  eq('补出来还是那件事', done && done.reminder.title, '充饭卡');
  ok('补出来是全天', done && done.reminder.allDay === true);
  ok('补出来的 dueAt 是截止日 20:00', done && same(new Date(done.reminder.dueAt), at(11, 30, 20, 0)), done && done.reminder.dueAt);

  /* 连日子都没有，他答"还没定"：不许写一条 1969 的日程 */
  const vague = offline.resolvePending(p2, '还没定', NOW, { reminders: [] });
  ok('没日子时说"还没定"：只再问一句，不落库', !!(vague && vague.reask && !vague.reminder), vague);
  ok('这一问不追第三遍', (() => {
    const again = offline.resolvePending(Object.assign({}, p2, { asks: 1 }), '还没定', NOW, { reminders: [] });
    return again && again.dropPending === true;
  })());

  /* ⑥ 模型给的时间对表：09:00 必须改回 20:00，并补上"全天" */
  const modelDue = at(11, 30, 9, 0).toISOString();
  const a1 = offline.auditWhen('下周一之前', '充饭卡', modelDue, NOW);
  eq('模型写 09:00：改成 fix', a1.action, 'fix');
  ok('改成 20:00', same(new Date(a1.dueAt), at(11, 30, 20, 0)), a1.dueAt);
  ok('同时带上"全天"', a1.allDay === true);
  eq('期限原话一起带回来', a1.deadline, '下周一之前');

  const exact = at(11, 30, 20, 0).toISOString();
  const a2 = offline.auditWhen('下周一之前', '充饭卡', exact, NOW);
  eq('模型正好写 20:00：不动时间', a2.action, 'ok');
  ok('但仍然要标成全天', a2.allDay === true);

  const a3 = offline.auditWhen('明天下午三点开会', '开会', at(11, 28, 15, 0).toISOString(), NOW);
  eq('普通日程照旧放行，不被期限逻辑碰', a3.action, 'ok');
  ok('普通日程不会被标成全天', !a3.allDay);

  /* ⑥b 模型把期限标成"待定"：这条也得响，不能安静地挂在日历上 */
  // 规则挪到了 lib/settle.js（落库前对表），server.js 只做调用
  const SETTLE = fs.readFileSync(path.join(__dirname, '..', 'lib', 'settle.js'), 'utf8');
  const SERVER = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  ok('落库前：标成待定的期限不再直接放行',
    /if \(r\.vague\) \{[\s\S]{0,220}?if \(!\(a && a\.allDay\)\) return r;/.test(SETTLE));
  ok('订正时连"等他说钟点"的身份一起摘掉',
    /vague: false,\s*\n\s*allDay: true, deadline:/.test(SETTLE));
  ok('落库前真的过了这一道', /settle\.time\(r, text, now/.test(SERVER));

  /* ⑥c 期限已经把日子说死了：三问里不再追问"这周几点" */
  const deepen = require('../lib/deepen');
  const dp = deepen.plan('这周内复习完高数', NOW);
  ok('期限句不再追问"这周几点"', dp && !dp.asks.some(s => /几点/.test(s)), dp && dp.asks);
  const dp2 = deepen.plan('下周一去打羽毛球', NOW);
  ok('不是期限的「下周一」照样问几点', dp2 && dp2.asks.some(s => /几点/.test(s)), dp2 && dp2.asks);
  const dp3 = deepen.plan('提醒我下周一之前充饭卡', NOW);
  ok('期限句照样往下问别的事', dp3 && dp3.asks.length > 0, dp3 && dp3.asks);

  /* ⑦ 闸门与存储 */
  ok('「三天内交报告」能过闸', agenda.storable('三天内交报告'), agenda.storable('三天内交报告'));
  ok('「下周一之前要充饭卡」能过闸', agenda.storable('下周一之前要充饭卡'));
  ok('「下周一之前」本身（没说事）过不了闸', !agenda.storable('下周一之前'));

  const due = new Date(Date.now() + 3 * 864e5);
  due.setHours(20, 0, 0, 0);
  const item = store.addReminder({
    title: '充饭卡', dueAt: due.toISOString(),
    allDay: true, deadline: '下周一之前', leadMinutes: 0, leadAsked: true
  }, { dedupe: false });
  ok('落库后还留着"全天"', item.allDay === true);
  eq('落库后还留着期限原话', item.deadline, '下周一之前');
  ok('不是占位', item.vague === false);
  eq('提醒时刻就是 20:00', agenda.notifyAt(item), due.getTime());

  /* 日记里说"全天"，不写 20:00 */
  ok('问句回答里说"全天"', /全天/.test(ask.itemLine(item, new Date())), ask.itemLine(item, new Date()));
  ok('纠正回执里说"全天"', /全天/.test(correct.whenText(item, new Date())), correct.whenText(item, new Date()));

  /* 推送：期限到点那一条说的是"今天就到期"，不是"20:00 有件事" */
  const st = {
    reminders: [Object.assign({}, item, { createdAt: new Date().toISOString() })],
    clues: [], messages: [], pushLog: {}, pushes: []
  };
  const soonItem = Object.assign({}, st.reminders[0], {
    dueAt: new Date(Date.now() + 10 * 60000).toISOString(),
    createdAt: new Date().toISOString()
  });
  const duePush = push.evaluate(Object.assign({}, st, { reminders: [soonItem] }), new Date())
    .find(p => p.kind === 'due');
  ok('期限到点会推一条', !!duePush, duePush);
  ok('推的那条说"今天就到期"', duePush && /今天就到期/.test(duePush.body), duePush && duePush.body);

  /* 他后来给了具体钟点：全天与期限都作废，别再写着"全天" */
  store.updateReminder(item.id, { dueAt: new Date(due.getTime() + 3600000).toISOString() });
  const after = (store.get().reminders || []).find(x => x.id === item.id);
  ok('改成具体钟点后不再标全天', after && after.allDay === false, after && after.allDay);
  ok('期限那句也清掉', after && !after.deadline, after && after.deadline);

  /* 占位不会被误标成全天（占位不响，期限要响，两件事） */
  const placeholder = store.addReminder({
    title: '交房租', dueAt: new Date(due.getTime() + 864e5).toISOString(),
    allDay: true, vague: true
  }, { dedupe: false });
  ok('占位不因为 allDay 变成"要响的全天"', placeholder.allDay === false && placeholder.vague === true);

  /* ⑧ 接线：提示词与前端都必须认得这个字段 */
  const APP = fs.readFileSync(path.join(__dirname, '..', 'public/js/app.js'), 'utf8');
  const PROMPT = fs.readFileSync(path.join(__dirname, '..', 'lib/prompts.js'), 'utf8');
  ok('日历格子会写"全天"', /r\.allDay \? '全天'/.test(APP));
  ok('记事簿里会写"全天"', /r\.vague \|\| r\.allDay/.test(APP));
  ok('提示词里有期限这一档', /带截止的模糊时间（期限）/.test(PROMPT));
  ok('提示词里说清"填截止那天 20:00"', /截止那天 20:00/.test(PROMPT));
  ok('模型看的日程摘要里写"期限"', /全天（期限：/.test(PROMPT));

  console.log('\n截止时间：' + pass + ' 项通过，' + fail + ' 项失败');
  if (fail) process.exitCode = 1;
  fs.rmSync(DIR, { recursive: true, force: true });
}

main();

'use strict';
/**
 * 「今晚八点我要给家里人打电话」——说了，却没记进记事簿
 *
 * 用户报的现象：他交代了一件带钟点的事，回复说"记上了"，
 * 记事簿里却没有这一条；再补一句"把这一项也计入日程中"，
 * 回复说"已经放进日程里了"，记事簿还是空着。
 *
 * 两个洞：
 *   ① 动作词表只认"写交做开考"，"打电话""吃药""遛狗"全不在里面，
 *      于是这句话时间有、事情有，却被判成"没在交代日程"，落库前被扔了；
 *   ② 指代上一句的话（"把这一项也计入日程中"）自己不带时间，
 *      而上文只在"上一句追问了几点"时才借——上一句是"记上了"，借不到，
 *      于是被判"没时间"，又扔一次。
 *
 * 这一组盯的是：
 *   日常动作认得出来，回复说记上了就真记上
 *   指代上一句时把上文接上（该记的记、已在的直说在、不重复记）
 *   别把"我今天好累""今晚八点才睡""微信上看到一篇文章"记成日程
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-everyday-' + process.pid);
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
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

const NOW = new Date('2026-11-24T17:18:00+08:00');   // 周二傍晚
const hm = d => {
  const x = new Date(d);
  return String(x.getHours()).padStart(2, '0') + ':' + String(x.getMinutes()).padStart(2, '0');
};
const ymd = d => {
  const x = new Date(d);
  return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
};
const empty = () => ({
  persona: { name: 'Sherlot', gender: 'female', style: 'warm', userName: '' },
  clues: [], reminders: [], messages: []
});

/* ------------------------------------------------------------------ */
console.log('\n① 日常动作：不只"写交做开考"');
/* ------------------------------------------------------------------ */
ok('「今晚八点我要给家里人打电话」是交代日程', agenda.wantsReminder('今晚八点我要给家里人打电话'));
ok('「明天八点吃药」', agenda.wantsReminder('明天八点吃药'));
ok('「今晚八点遛狗」', agenda.wantsReminder('今晚八点遛狗'));
ok('「明早九点陪妈妈去医院」', agenda.wantsReminder('明早九点陪妈妈去医院'));
ok('「20:00 给客户回电话」', agenda.wantsReminder('20:00 给客户回电话'));
ok('「明天上午十点发消息给导师」', agenda.wantsReminder('明天上午十点发消息给导师'));

console.log('\n── 别把闲聊认成日程 ──');
ok('「我今天好累」不是日程', !agenda.wantsReminder('我今天好累'));
ok('「今晚八点才睡」不是日程', !agenda.wantsReminder('今晚八点才睡'));
ok('「我每天八点跑步」不是日程（习惯）', !agenda.wantsReminder('我每天八点跑步'));
ok('「明天几点上课？」不是日程（问句）', !agenda.wantsReminder('明天几点上课？'));
ok('「明天不用交报告」不是日程（否定）', !agenda.wantsReminder('明天不用交报告'));
ok('「今天微信上看到一篇文章」不是日程（裸名词不算动作）', !agenda.wantsReminder('今天微信上看到一篇文章'));
ok('「我昨天给他打了电话」不是日程（过去）', !agenda.wantsReminder('我昨天给他打了电话'));
ok('clockTask 也不收「今晚八点才睡」', !agenda.clockTask('今晚八点才睡'));

/* ------------------------------------------------------------------ */
console.log('\n② 落库前的闸：钟点明确就收下');
/* ------------------------------------------------------------------ */
const cand = { title: '给家里人打电话', dueAt: '2026-11-24T12:00:00.000Z' };  // 20:00 +08
eq('「今晚八点我要给家里人打电话」放行', agenda.judge('今晚八点我要给家里人打电话', cand, [], NOW).ok, true);
eq('「今晚八点才睡」照样拦', agenda.judge('今晚八点才睡', cand, [], NOW).ok, false);
eq('拦的理由是 not-agenda', agenda.judge('今晚八点才睡', cand, [], NOW).reason, 'not-agenda');
eq('没有钟点的「给家里人打电话」不硬记', agenda.judge('给家里人打电话', cand, [], NOW).ok, false);

/* ------------------------------------------------------------------ */
console.log('\n③ 指代上一句：「把这一项也计入日程中」');
/* ------------------------------------------------------------------ */
const thread = [
  { role: 'user', content: '今晚八点我要给家里人打电话' },
  { role: 'sherlot', content: '今晚 20:00 · 给家里人打电话，记上了。' },
  { role: 'user', content: '把这一项也计入日程中' }
];
const ctx = agenda.contextFor('把这一项也计入日程中', thread);
ok('上文接上了', ctx.includes('今晚八点') && ctx.includes('这一项'), ctx);
eq('带上下文后过闸', agenda.judge(ctx, cand, [], NOW).ok, true);
ok('不带上下文就过不去（这就是原来的 bug）',
  !agenda.judge('把这一项也计入日程中', cand, [], NOW).ok);
ok('不指代的句子不乱借上文', !agenda.contextFor('明天九点交报告',
  [{ role: 'user', content: '今晚八点我要给家里人打电话' },
   { role: 'sherlot', content: '记上了。' },
   { role: 'user', content: '明天九点交报告' }]).includes('｜'));
ok('上一句追问了几点时，照旧借（老路子不能坏）', agenda.contextFor('九点',
  [{ role: 'user', content: '明天要交报告' },
   { role: 'sherlot', content: '几点？' },
   { role: 'user', content: '九点' }]).includes('明天要交报告'));

/* ------------------------------------------------------------------ */
console.log('\n④ 本地引擎：说记上了，就真记上');
/* ------------------------------------------------------------------ */
{
  const st = empty();
  const a = offline.respond('今晚八点我要给家里人打电话', st, { now: NOW });
  eq('落了一条', (a.reminders || []).length, 1);
  eq('标题干净', a.reminders[0] && a.reminders[0].title, '给家里人打电话');
  eq('时间是今晚 20:00', a.reminders[0] && hm(a.reminders[0].dueAt), '20:00');
  eq('日子是今天', a.reminders[0] && ymd(a.reminders[0].dueAt), '2026-11-24');
  // 打电话属社交类，口气放软后不再念"记下了"，只要确认了这件事和钟点就算
  ok('回复说记下了', /记下了|给家里人打电话/.test(a.text) && /20:00/.test(a.text), a.text);

  // 已经记上了，再让"也计入"：直说已在，不重复记
  const st2 = Object.assign(empty(), {
    reminders: [Object.assign({}, a.reminders[0], { id: 'r1' })],
    messages: [
      { role: 'user', content: '今晚八点我要给家里人打电话' },
      { role: 'sherlot', content: a.text },
      { role: 'user', content: '把这一项也计入日程中' }
    ]
  });
  const b = offline.respond('把这一项也计入日程中', st2, { now: NOW });
  ok('直说已经在记事簿里', /已经在记事簿里了/.test(b.text), b.text);
  ok('没再编一条新的', (b.reminders || []).length === 1);
  eq('念的还是那一条', b.reminders[0] && b.reminders[0].id, 'r1');
}

console.log('\n── 上一轮真漏了：指代时把上文补记上 ──');
{
  const st = Object.assign(empty(), {
    reminders: [],
    messages: [
      { role: 'user', content: '今晚八点我要给家里人打电话' },
      { role: 'sherlot', content: '今晚 20:00 · 给家里人打电话，记上了。' },
      { role: 'user', content: '把这一项也计入日程中' }
    ]
  });
  const b = offline.respond('把这一项也计入日程中', st, { now: NOW });
  eq('补记了一条', (b.reminders || []).length, 1);
  eq('补的是上文那件事', b.reminders[0] && b.reminders[0].title, '给家里人打电话');
  eq('时间也对', b.reminders[0] && hm(b.reminders[0].dueAt), '20:00');
}

/* ------------------------------------------------------------------ */
console.log('\n⑤ 服务端：模型没给、指代时也得兜住');
/* ------------------------------------------------------------------ */
ok('兜底会先拆出上文那句',
  /POINT_BACK\.test\(text\)/.test(SERVER) && /split\('｜'\)/.test(SERVER), SERVER.length);

/* ------------------------------------------------------------------ */
try { store.flush(); } catch (_) { }
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { }

console.log('\n日常日程：' + pass + ' 项通过，' + fail + ' 项失败');
process.exit(fail ? 1 : 0);

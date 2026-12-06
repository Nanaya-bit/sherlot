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
const net = require('node:net');
const http = require('node:http');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sherlot-audit-'));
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
  // 约略钟点不是让模型代填分钟的许可。
  const a = offline.auditWhen('明天下午三点多开会', '开会', at(2026, 11, 26, 15, 20), NOW);
  eq('「三点多」拒绝猜测的 15:20', [a.action, ymd(a.dueAt), hm(a.dueAt), a.ask?.approxClock],
    ['vague', '2026-11-26', '00:00', '三点多']);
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

console.log('\n⑥ 事项分段：标题、钟点和跨度不能串到下一条');
{
  const candidates = text => offline.remindersOf(text, NOW);
  const tasks = candidates('明天上午九点交报告，下午四点查验');
  eq('短标题不拼进前一件事的报告', tasks.map(r => r.title), ['交报告', '查验']);
  eq('只承接日期，不承接钟点', tasks.map(r => [ymd(r.dueAt), hm(r.dueAt)]), [
    ['2026-11-26', '09:00'], ['2026-11-26', '16:00']
  ]);
  const spans = candidates('明天九点开会，为期五天，下午四点交材料');
  eq('为期五天只属于开会', spans.map(r => [r.title, r.untilAt ? ymd(r.untilAt) : null]), [
    ['开会', '2026-11-30'], ['交材料', null]
  ]);
  const paper = candidates('明早九点开始写论文，要写三天');
  eq('同一事项的下一小句仍能补跨度', paper.map(r => [r.title, ymd(r.untilAt)]), [['写论文', '2026-11-28']]);
  eq('前句是文档请求时，明确托付的「交」可以补对象',
    candidates('帮我写一份工科导论报告，明早九点提醒我交').map(r => r.title), ['交工科导论报告']);
  eq('路线号不是日期，标题要保留', candidates('明天12点坐三号线去开会').map(r => r.title), ['坐三号线去开会']);
  eq('「开始对表」和「跟进部署窗口」是独立的动作',
    candidates('明天15:40开始对表，16:20跟进部署窗口').map(r => [r.title, hm(r.dueAt)]),
    [['对表', '15:40'], ['跟进部署窗口', '16:20']]);
  eq('明确托付可把时间和事项分开说', candidates('提醒我：明天上午九点，校友签到')
    .map(r => [r.title, hm(r.dueAt)]), [['校友签到', '09:00']]);
  eq('带「中午」的回顾不创建日程', candidates('中午已经吃过饭了'), []);
  eq('电影推荐不是日程', candidates('明天中午推荐一部电影'), []);
  const left = offline.respond('明天九点开会，交报告', { messages: [], clues: [], reminders: [] }, { now: NOW });
  eq('第二件没有钟点，保留为待补而不偷用九点', [left.pending?.title, left.pending?.day], ['交报告', '明天']);
  const approximate = offline.respond('明天下午三点多开会', { messages: [], clues: [], reminders: [] }, { now: NOW });
  eq('「三点多」不冒充已给准确的分钟', [approximate.reminders.length, approximate.pending?.title], [0, '开会']);
  ok('追问保留用户说的钟点范围', /三点多/.test(approximate.text), approximate.text);
}

{
  const ask = offline.clockAsk('明天开会', NOW);
  const approx = offline.resolvePending(ask, '下午三点多', NOW);
  eq('补钟点仍是约数，不写入整点', [approx?.reminder, approx?.reask?.approxClock], [undefined, '三点多']);
  const exact = offline.resolvePending(approx?.reask || ask, '三点二十', NOW);
  eq('等给出精确分钟，沿用约略回答里的下午', exact?.reminder && [ymd(exact.reminder.dueAt), hm(exact.reminder.dueAt)],
    ['2026-11-26', '15:20']);
  const next = offline.clockAsk('下周开会', NOW);
  const day = offline.resolvePending(next, '周三大约15:00', NOW);
  eq('按窗口确定周三，约数不写进提醒', [day?.reminder, day?.reask?.need, day?.reask?.approxClock],
    [undefined, 'clock', '大约15:00']);
  eq('约数一轮不丢已经明确的日期', day?.reask?.dueAt && ymd(day.reask.dueAt), '2026-12-02');
  const other = offline.resolvePending(ask, '后天下午三点多体检', NOW);
  eq('另一件带约数的事不能答进旧事项', other, null);
}

console.log('\n⑦ 落库：整天的那条不响铃');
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

// 真走聊天 SSE，直接重读主档案。只有内存里出现 reminder 不算记成功。
async function withApp(run, config, reminders = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sherlot-agenda-http-'));
  const file = path.join(dir, 'state.json');
  const readDisk = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const root = path.join(__dirname, '..');
  let child, exited, stderr = '';
  try {
    fs.writeFileSync(file, JSON.stringify({ messages: [], clues: [], reminders }), 'utf8');
    if (config) fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config), 'utf8');
    const socket = net.createServer();
    await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
    const port = socket.address().port;
    await new Promise(resolve => socket.close(resolve));
    const base = 'http://127.0.0.1:' + port;
    child = spawn(process.execPath, ['server.js'], {
      cwd: root,
      env: { ...process.env, PORT: String(port), SHERLOT_HOST: '127.0.0.1', SHERLOT_DATA: dir,
        SHERLOT_OFFLINE: config ? '0' : '1', SHERLOT_NO_OPEN: '1', SHERLOT_KEY_ALL: '0' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    exited = new Promise(resolve => child.once('close', resolve));
    child.stderr.setEncoding('utf8').on('data', s => { stderr += s; });
    await new Promise((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(new Error('启动超时：' + out)), 8000);
      child.stdout.setEncoding('utf8').on('data', s => {
        out += s;
        if (out.includes('地址') && out.includes(base)) { clearTimeout(timer); resolve(); }
      });
      child.once('close', code => { clearTimeout(timer); reject(new Error('服务已退出：' + code)); });
      child.once('error', e => { clearTimeout(timer); reject(e); });
    });
    async function request(route, method = 'GET', data) {
      return fetch(base + route, {
        method, headers: { 'content-type': 'application/json' },
        body: data === undefined ? undefined : JSON.stringify(data), signal: AbortSignal.timeout(10000)
      });
    }
    async function chat(text, opt = {}) {
      const response = await request('/api/chat', 'POST', { text, mode: 'chat', conv: 'agenda-http', ...opt });
      assert.equal(response.status, 200);
      const events = [...(await response.text()).matchAll(/^event: (\w+)\r?\ndata: ([^\r\n]+)/gm)]
        .map(m => ({ name: m[1], data: JSON.parse(m[2]) }));
      const message = events.find(e => e.name === 'message')?.data.message;
      assert.ok(message && events.at(-1)?.name === 'done', JSON.stringify(events.map(e => e.name)));
      return { events, reply: message.content, message, regs: events.filter(e => e.data.registered === true) };
    }
    async function state() {
      const res = await request('/api/state');
      assert.equal(res.status, 200);
      return res.json();
    }
    await run({ chat, state, request, readDisk, blocker: file + '.tmp' });
  } catch (e) {
    if (stderr) console.error(stderr);
    throw e;
  } finally {
    if (child) { child.kill(); await exited; }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// 只收回环请求和虚拟 Key；不读用户的配置，也不调用真实模型。
async function withGateway(run) {
  const apiKey = 'sherlot-local-test-key-not-real';
  const calls = [];
  const gateway = http.createServer(async (req, res) => {
    try {
      assert.equal(req.url, '/v1/chat/completions');
      assert.equal(req.headers.authorization, 'Bearer ' + apiKey);
      let input = '';
      for await (const chunk of req.setEncoding('utf8')) input += chunk;
      const body = JSON.parse(input);
      const system = body.messages[0].content;
      const analysis = system.includes('只输出 JSON 对象的推理内核');
      calls.push(analysis ? 'analysis' : body.stream ? 'stream' : 'other');
      if (body.stream) {
        // 若把日程确认交给自由正文，即使故障也会先发出这句。
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        for (const content of ['已经记', '进日历，明天一定会提醒你。']) {
          res.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n');
        }
        return res.end('data: [DONE]\n\n');
      }
      const content = analysis ? JSON.stringify({
        reminders: [
          { title: '标准校准', dueAt: '2000-01-01T03:20:00Z', untilAt: '2099-01-01T00:00:00Z',
            cat: 'work', repeat: 'daily', detail: '未提及的外地地址' },
          { title: '买机票', dueAt: '2099-01-01T15:00:00Z', cat: 'life' }
        ]
      }) : '{}';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    } catch (err) {
      res.writeHead(500);
      res.end(err.message);
    }
  });
  await new Promise((resolve, reject) => gateway.once('error', reject).listen(0, '127.0.0.1', resolve));
  try {
    await run({ calls, config: { apiKey, model: 'sherlot-test', baseUrl: 'http://127.0.0.1:' + gateway.address().port } });
  } finally {
    await new Promise(resolve => gateway.close(resolve));
  }
}

async function main() {
  console.log('\n⑧ 真实接口：写不进主档案，不能报成功，原回答仍可重试');
  await withApp(async ({ chat, state, readDisk, blocker }) => {
    const asked = await chat('提醒我交报告');
    assert.match(asked.reply, /几点|什么时候|时间/);
    assert.equal((await state()).pending.title, '交报告');
    fs.mkdirSync(blocker);
    const failed = await chat('明天上午九点');
    assert.match(failed.reply, /没存进本地档案/);
    assert.equal(failed.regs.length, 0);
    assert.equal((await state()).pending.title, '交报告');
    assert.equal(readDisk().reminders.length, 0);
    fs.rmdirSync(blocker);
    const retried = await chat('明天上午九点');
    assert.equal(retried.regs.length, 1);
    assert.match(retried.reply, /记(?:下|进)|日历/);
    assert.ok(retried.events.indexOf(retried.regs[0]) < retried.events.findIndex(e => e.name === 'delta'));
    const item = retried.regs[0].data.reminder;
    const view = await state();
    const disk = readDisk();
    assert.equal(view.reminders.find(r => r.id === item.id)?.dueAt, item.dueAt);
    assert.equal(disk.reminders.find(r => r.id === item.id)?.dueAt, item.dueAt);
    assert.equal(view.pending, null);
    assert.equal(disk.pending, null);
    assert.equal(hm(item.dueAt), '09:00');
    ok('失败保留待补；重试先登记再回复，状态接口与磁盘是同一条', true);
  });

  console.log('\n⑧ 手动录入：失败不吞占位，成功回执返回实际保存的记录');
  await withApp(async ({ chat, state, request, readDisk, blocker }) => {
    await chat('我想去吃Wallis 中餐');
    const { regs } = await chat('今天就去吃');
    assert.equal(regs.length, 1);
    const slot = regs[0].data.reminder;
    const due = new Date();
    due.setDate(due.getDate() + 1);
    due.setHours(18, 20, 0, 0);
    const body = { title: slot.title, dueAt: due.toISOString(), leadMinutes: 30, repeat: 'none' };

    const invalid = await request('/api/reminders', 'POST', { ...body, dueAt: 'not-a-date' });
    assert.equal(invalid.status, 400);
    fs.mkdirSync(blocker);
    const failed = await request('/api/reminders', 'POST', body);
    assert.equal(failed.status, 503);
    const error = await failed.json();
    assert.match(error.error, /没存进本地档案/);
    assert.notEqual(error.registered, true);
    for (const records of [(await state()).reminders, readDisk().reminders]) {
      assert.deepEqual(records.map(r => [r.id, r.dueAt, r.vague]), [[slot.id, slot.dueAt, true]]);
    }
    fs.rmdirSync(blocker);

    const response = await request('/api/reminders', 'POST', body);
    assert.equal(response.status, 200);
    const saved = await response.json();
    assert.equal(saved.registered, true);
    assert.deepEqual(saved.absorbed, [slot.id]);
    const item = saved.reminder;
    assert.notEqual(item.id, slot.id);
    assert.deepEqual([item.title, item.dueAt, item.leadMinutes, item.cat, item.vague],
      [slot.title, body.dueAt, 30, 'life', false]);
    const again = await request('/api/reminders', 'POST', body).then(r => r.json());
    assert.deepEqual([again.registered, again.duplicate, again.reminder.id], [true, 'skip', item.id]);
    assert.equal(again.absorbed, undefined, '重复回执不能重报此前已被吸收的占位');
    for (const records of [(await state()).reminders, readDisk().reminders]) {
      assert.deepEqual(records.map(r => [r.id, r.dueAt, r.leadMinutes]), [[item.id, body.dueAt, 30]]);
    }
    ok('无效日期与写入失败不改列表；重试吸收占位，重复提交不新增也不误报', true);
  });

  console.log('\n⑨ 真实接口：承接 Wallis，保留今天，不从回顾里登记');
  await withApp(async ({ chat, state, readDisk, request }) => {
    const before = await chat('我想去吃Wallis 中餐');
    assert.equal(before.regs.length, 0);
    const decided = await chat('今天就去吃');
    assert.equal(decided.regs.length, 1, decided.reply);
    const item = decided.regs[0].data.reminder;
    const start = decided.events.find(e => e.name === 'start').data;
    assert.match(item.title, /吃\s*Wallis\s*中餐/i);
    assert.equal(item.cat, 'life');
    assert.equal(ymd(item.dueAt), ymd(start.at));
    assert.equal(item.vague, true);
    assert.equal(agenda.notifyAt(item), null);
    assert.match(decided.reply, /已记进日历：今天/);
    assert.ok(decided.events.indexOf(decided.regs[0]) < decided.events.findIndex(e => e.name === 'delta'));
    for (const snapshot of [await state(), readDisk(), decided.events.at(-1).data.state]) {
      const records = snapshot.reminders.filter(r => r.id === item.id);
      assert.deepEqual(records.map(r => [r.title, r.cat, r.dueAt, r.vague]), [[item.title, 'life', item.dueAt, true]]);
      assert.equal(snapshot.messages.find(m => m.id === start.messageId)?.content, '今天就去吃');
    }
    for (const text of ['今天中午开会了', '今天下午开完会了', '中午刷到一条有人开会的视频']) {
      const review = await chat(text);
      assert.equal(review.regs.length, 0, review.reply);
      assert.doesNotMatch(review.reply, /已记进日历|已登记/);
    }
    assert.equal((await state()).reminders.length, 1);
    assert.equal(readDisk().reminders.length, 1);
    assert.equal((await request('/api/reminders/due').then(r => r.json())).due.length, 0);
    ok('Wallis 标题、生活分类、当天日期和静默状态在三份记录一致；回顾不新增', true);
  });

  console.log('\n⑩ 回环模型：只信能对回原话的事项，正式回执必须晚于落盘');
  await withGateway(async ({ calls, config }) => withApp(async ({ chat, state, readDisk, blocker }) => {
    const text = '明天下午三点举行标准校准，为期三天';
    fs.mkdirSync(blocker);
    const failed = await chat(text);
    assert.ok(calls.includes('analysis'), '正式活动应实际调用结构化模型候选');
    assert.equal(calls.includes('stream'), false, '登记不依赖自由正文');
    assert.equal(failed.regs.length, 0);
    assert.match(failed.reply, /没存进本地档案/);
    assert.doesNotMatch(failed.reply, /已经记进日历|一定会提醒/);
    assert.equal((await state()).reminders.length, 0);
    assert.equal(readDisk().reminders.length, 0);
    fs.rmdirSync(blocker);

    const result = await chat(text);
    const start = result.events.find(e => e.name === 'start').data;
    const startDay = new Date(start.at);
    startDay.setDate(startDay.getDate() + 1);
    const lastDay = new Date(startDay);
    lastDay.setDate(lastDay.getDate() + 2);
    assert.equal(result.regs.length, 1);
    assert.ok(result.events.indexOf(result.regs[0]) < result.events.findIndex(e => e.name === 'delta'));
    const item = result.regs[0].data.reminder;
    assert.deepEqual([item.title, ymd(item.dueAt), hm(item.dueAt), ymd(item.untilAt), item.cat, item.repeat],
      ['举行标准校准', ymd(startDay), '15:00', ymd(lastDay), 'work', 'none']);
    assert.doesNotMatch(`${result.reply} ${item.detail}`, /2000|2099|买机票|外地地址/);
    for (const snapshot of [await state(), readDisk(), result.events.at(-1).data.state]) {
      assert.deepEqual(snapshot.reminders.map(r => [r.id, r.dueAt, r.untilAt, r.cat]), [[item.id, item.dueAt, item.untilAt, 'work']]);
    }
    const separate = await chat('后天下午四点举行标准校准，中午刷到有人培训五天的消息');
    assert.equal(separate.regs.length, 1);
    assert.equal(separate.regs[0].data.reminder.untilAt, null, '旁话里的五天不能补给校准');
    ok('模型标题能得到原话证实才采用；实际时刻、跨度、回执和磁盘一致', true);
  }, config));

  console.log('\n⑪ 改期与删除：不猜钟点，提交失败时不改旧记录');
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(11, 0, 0, 0);
  const original = {
    id: 'local-audit-appointment', title: '体检', dueAt: tomorrow.toISOString(), untilAt: null,
    leadMinutes: 30, leadAsked: true, done: false, vague: false, repeat: 'none', cat: 'health',
    createdAt: new Date().toISOString(), firedAt: new Date().toISOString(),
    payload: { type: 'note', title: '体检清单', body: '带身份证' }, payloadStatus: 'ready', payloadTried: true
  };
  await withApp(async ({ chat, state, request, readDisk, blocker }) => {
    const route = '/api/reminders/' + original.id;
    const apiMove = text => request(route + '/postpone', 'POST', { text });
    const select = r => [r.id, r.dueAt, r.untilAt ?? null, !!r.vague, r.leadMinutes, r.firedAt, r.payload];
    const snapshots = async (want, turn) => {
      const states = [await state(), readDisk()];
      if (turn) states.push(turn.events.at(-1).data.state);
      for (const s of states) assert.deepEqual(s.reminders.map(select), want ? [select(want)] : []);
    };
    const approximate = await chat('体检改到明天下午三点多');
    assert.equal(approximate.regs.length, 0, approximate.reply);
    assert.match(approximate.reply, /三点多/);
    assert.doesNotMatch(approximate.reply, /改好了|已经改|15:00/);
    assert.equal((await state()).pending.moveId, original.id);
    await snapshots(original, approximate);

    const webApprox = await apiMove('明天下午三点多');
    assert.equal(webApprox.status, 400);
    assert.match((await webApprox.json()).error, /三点多/);
    const webPast = await apiMove('昨天上午九点');
    assert.equal(webPast.status, 400);
    assert.match((await webPast.json()).error, /已经过了/);
    await snapshots(original);

    fs.mkdirSync(blocker);
    const failed = await chat('三点二十');
    assert.equal(failed.regs.length, 0);
    assert.match(failed.reply, /没存进本地档案/);
    assert.equal((await state()).pending.moveId, original.id);
    assert.equal((await apiMove('后天下午四点')).status, 503);
    assert.equal((await request(route, 'DELETE')).status, 503);
    await snapshots(original, failed);
    fs.rmdirSync(blocker);

    const fixed = await chat('三点二十');
    const moved = fixed.regs[0]?.data.reminder;
    assert.ok(moved && fixed.regs[0].name === 'reminder_update', fixed.reply);
    assert.ok(fixed.events.indexOf(fixed.regs[0]) < fixed.events.findIndex(e => e.name === 'delta'));
    assert.deepEqual([moved.id, ymd(moved.dueAt), hm(moved.dueAt), moved.leadMinutes, moved.firedAt, moved.payload],
      [original.id, ymd(tomorrow), '15:20', 30, null, original.payload]);
    await snapshots(moved, fixed);

    const span = await chat('体检改到明天下午三点二十，为期三天');
    const ranged = span.regs[0]?.data.reminder;
    const tail = new Date(tomorrow);
    tail.setDate(tail.getDate() + 2);
    assert.ok(ranged, span.reply);
    assert.deepEqual([ranged.dueAt, ymd(ranged.untilAt), ranged.vague, ranged.leadMinutes, ranged.payload],
      [moved.dueAt, ymd(tail), false, 30, original.payload]);
    assert.match(span.reply, /15:20.*起，到/);
    await snapshots(ranged, span);

    const past = await chat('体检改到昨天下午两点，为期三天');
    assert.equal(past.regs.length, 0, past.reply);
    assert.match(past.reply, /已经过了/);
    await snapshots(ranged, past);

    const quiet = await apiMove('后天下午');
    assert.equal(quiet.status, 200);
    const slot = (await quiet.json()).reminder;
    assert.equal(slot.vague, true);
    assert.equal(agenda.notifyAt(slot), null);
    assert.deepEqual([slot.id, hm(slot.dueAt), slot.leadMinutes, slot.payload], [original.id, '00:00', null, original.payload]);
    await snapshots(slot);
    const precise = await apiMove('后天下午四点，为期三天');
    assert.equal(precise.status, 200);
    const ready = (await precise.json()).reminder;
    assert.deepEqual([ready.id, hm(ready.dueAt), ready.vague, agenda.spanDays(ready), ready.payload],
      [original.id, '16:00', false, 3, original.payload]);
    await snapshots(ready);

    fs.mkdirSync(blocker);
    const failedDelete = await chat('取消体检');
    assert.equal(failedDelete.events.some(e => e.name === 'reminder_remove'), false);
    assert.match(failedDelete.reply, /没存进本地档案/);
    await snapshots(ready, failedDelete);
    fs.rmdirSync(blocker);
    const deleted = await chat('取消体检');
    assert.equal(deleted.events.find(e => e.name === 'reminder_remove')?.data.id, original.id, deleted.reply);
    await snapshots(null, deleted);
    ok('聊天和网页共用改期精度；真实接口、聊天回执、磁盘及删除结果一致', true);
  }, null, [original]);
}

main().catch(e => {
  fail++;
  console.error(e);
}).finally(() => {
  store.dispose();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('\n时间对表：' + pass + ' 项通过，' + fail + ' 项失败');
  process.exitCode = fail ? 1 : 0;
});

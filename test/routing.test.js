'use strict';
/**
 * 这几件"答非所问 / 嘴上记了手上没记"的毛病
 *
 * 用户报的六种现象，其实落在四个口子上：
 *   ① 「你只能改动日程不能改档案吗」→ 被"日程"两个字拽进日程那一支，
 *      回一张"接下来有 N 件"的清单（asksCapability）；
 *   ② 「马上就要到一千句对话了，有没有什么感想」→ 靠"马上"当成有日子，
 *      答"今天没有安排，空着"（REAL_DAY）；
 *   ③ 「其实今天有竞赛闭幕式」→ 闸门认不出"闭幕式"这种整场活动，
 *      模型嘴上说"记下了"，记事簿空着（EVENT 补词 + 本地落库）；
 *   ④ 「没有啊，我在夸你很可爱」「其他两个猜错了」→ 掉进"撤档/改口"，
 *      被夸一句回一张收条（TO_ME / 猜错让路）；
 *   ⑤ 「把见女友的时间改到下下周周六」→ 把最早三条不相干的日程摊出来挑，
 *      真正那条排在第 7 位没露脸；顺口把"下下周周六"读成了下周六（叠词归一）；
 *   ⑥ 「下午三点半」→ 上一句问的是新说的闭幕式，却被扣到两格待定的旧事上
 *      （settlePlan 要有上一句做锚点）。
 *
 * 单测走纯函数，最后一段起一个真服务，按用户原话把整轮走一遍。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('node:net');
const { spawn } = require('node:child_process');

const ask = require('../lib/ask');
const correct = require('../lib/correct');
const offline = require('../lib/offline');
const agenda = require('../lib/agenda');
const plan = require('../lib/plan');

let pass = 0, fail = 0;
const ok = (label, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
};

const STATE = {
  messages: [],
  clues: [
    { id: 'c1', dim: 'interest', title: '喜欢幽灵系', kind: 'fact', confidence: 0.9 },
    { id: 'c2', dim: 'identity', title: '在上海读大一', kind: 'fact', confidence: 0.9 }
  ],
  reminders: []
};

/* ------------------------------------------------------------------ */
console.log('\n① 问"你能做什么"：照实答，别摊日程清单');
{
  const now = new Date('2026-12-06T09:15:00+08:00');
  const capl = ask.turn('你只能改动日程不能改档案吗', STATE, now);
  ok('认出这是在问能力', !!capl && capl.kind === 'howto', capl);
  ok('答的是"档案也能改"', /档案也能改/.test(capl.line), capl.line);
  ok('不再说"接下来有 N 件"', !/接下来有/.test(capl.line), capl.line);

  const same = ask.turn('我问你，你只能改动日程不能改档案吗', STATE, now);
  ok('前面带"我问你"也认得出', same && same.kind === 'howto', same);

  ok('「有没有什么感想」不再答成日程',
    ask.turn('马上就要到一千句对话了，有没有什么感想', STATE, now) === null);
  ok('「明天有安排吗」照旧答日程',
    /明天(有|没有)安排/.test((ask.turn('明天有安排吗', STATE, now) || {}).line || ''));
  ok('「能帮我把日程改到明天吗」是托付，不是打听',
    ask.turn('你能帮我把日程改到明天吗', STATE, now) === null);
}

/* ------------------------------------------------------------------ */
console.log('\n② 陈述式日程：闸门认得出来，标题也不再是半截');
{
  const now = new Date('2026-12-06T09:18:00+08:00');
  ok('「今天下午三点半有竞赛闭幕式」算一件事',
    agenda.wantsReminder('今天下午三点半有竞赛闭幕式'));
  const r1 = offline.remindersOf('今天下午三点半有竞赛闭幕式', now)[0] || {};
  ok('标题是「竞赛闭幕式」', r1.title === '竞赛闭幕式', r1.title);
  ok('时间是今天 15:30', r1.dueAt && new Date(r1.dueAt).getHours() === 15
    && new Date(r1.dueAt).getMinutes() === 30, r1.dueAt);

  ok('「我的表彰大会在下午三点」算一件事', agenda.wantsReminder('我的表彰大会在下午三点'));
  const r2 = offline.remindersOf('我的表彰大会在下午三点', now)[0] || {};
  ok('标题是「表彰大会」', r2.title === '表彰大会', r2.title);
  ok('时间是今天 15:00', r2.dueAt && new Date(r2.dueAt).getHours() === 15, r2.dueAt);

  ok('「其实今天有竞赛闭幕式」只到天，会追问几点', agenda.wantsReminder('其实今天有竞赛闭幕式'));
  ok('听歌不是待办',
    !agenda.wantsReminder("所以现在我要听T'aimer est une galère来陶冶情操"));
  ok('「我要听歌」也不是待办', !agenda.wantsReminder('我要听歌'));
}

/* ------------------------------------------------------------------ */
console.log('\n③ 叠着说的"下下周周六"：不许读成下周六');
{
  const now = new Date('2026-12-06T09:06:00+08:00');
  const w = offline.parseWhen('下下周周六', now);
  ok('下下周周六 = 12/19', w && w.due.getMonth() === 11 && w.due.getDate() === 19,
    w && w.due.toISOString());
  const w2 = offline.parseWhen('下下周六', now);
  ok('下下周六 = 12/19', w2 && w2.due.getDate() === 19, w2 && w2.due.toISOString());
  const w3 = offline.parseWhen('下周六', now);
  ok('下周六还是 12/12', w3 && w3.due.getDate() === 12, w3 && w3.due.toISOString());
}

/* ------------------------------------------------------------------ */
console.log('\n④ 夸我一句，不是让我撤档');
{
  const now = new Date('2026-12-06T09:18:00+08:00');
  ok('「没有啊，我在夸你很可爱」不接管', correct.plan('没有啊，我在夸你很可爱', STATE, now) === null);
  ok('「猜你没听说过 X」不接管', correct.plan("猜你没听说过T'aimer est une galère", STATE, now) === null);
  ok('「其他两个猜错了」让给对话',
    correct.plan('可以，我确实很喜欢幽灵系，但是其他两个猜错了！', STATE, now) === null);
  ok('「我不在上海」照旧改口',
    (correct.plan('我不在上海', STATE, now) || {}).kind === 'clue');
  const hit = correct.plan('明天不用交报告', STATE, now);
  ok('「明天不用交报告」仍是撤掉', hit && /不往日程里记|没有/.test(hit.line), hit && hit.line);
}

/* ------------------------------------------------------------------ */
console.log('\n⑤ 改期：点不到名就说没记过，但把这一问挂住');
{
  const now = new Date('2026-12-06T09:06:00+08:00');
  const st = {
    messages: [],
    clues: [],
    reminders: [
      { id: 'a', title: '上线代课', dueAt: new Date('2026-12-07T08:00:00+08:00').toISOString(), vague: false, done: false },
      { id: 'b', title: '去打球', dueAt: new Date('2026-12-07T19:00:00+08:00').toISOString(), vague: false, done: false },
      { id: 'c', title: '去机场接女友', dueAt: new Date('2026-12-12T18:00:00+08:00').toISOString(), vague: false, done: false }
    ]
  };
  const r = correct.plan('把见女友的时间改到下下周周六', st, now);
  ok('不摊不相干的清单', !/挂着好几条/.test(r.line), r.line);
  ok('如实说没记过「见女友」', /没记过「见女友」/.test(r.line), r.line);
  ok('这一问还挂着（moveText 带走了"下下周周六"）', !!r.pending && r.pending.need === 'which', r.pending);

  const pend = Object.assign({ askedAt: now.toISOString() }, r.pending);
  const got = offline.resolvePending(pend, '去机场接女友', now, st);
  ok('他点名"去机场接女友"：认得出', !!(got && got.act && got.act.id === 'c'), got);
  const due = got && got.act && new Date(got.act.patch.dueAt);
  ok('改到下下周（12/19），不是原来那天', due && due.getDate() === 19, due && due.toISOString());
  ok('原来的钟点 18:00 留着', due && due.getHours() === 18, due && due.toISOString());
}

/* ------------------------------------------------------------------ */
console.log('\n⑥ 光说"下午三点半"：上一句没唱名，就别扣到旧事上');
{
  const now = new Date('2026-12-06T09:18:00+08:00');
  const st = {
    messages: [],
    clues: [],
    reminders: [
      { id: 'v1', title: '参加表彰大会', dueAt: new Date('2026-12-10T00:00:00+08:00').toISOString(), vague: true, done: false },
      { id: 'v2', title: '参加招聘会', dueAt: new Date('2026-12-14T00:00:00+08:00').toISOString(), vague: true, done: false }
    ]
  };
  ok('上一句没提这两件事 → 不接管',
    correct.settlePlan('下午三点半', st, now, { lastAsst: '今天有闭幕式。几点开始？' }) === null);
  const hit = correct.settlePlan('下午三点半', st, now, { lastAsst: '参加表彰大会还没定几点，几点？' });
  ok('上一句点的是表彰大会 → 接着补时间', !!hit, hit && hit.line);
}

/* ------------------------------------------------------------------ */
console.log('\n⑦ 交付物：认得出是哪件事，就不再给套话');
{
  const pick = plan.build({ title: '去机场接女友' });
  const txt = [pick.title, pick.intro].concat(...pick.sections.map(s => [s.heading].concat(s.items))).join(' ');
  ok('「去机场接女友」按接人给（查航班/碰头点/等太久）',
    /航站楼|碰头点|航班/.test(txt) && !/先定"做完"/.test(txt), pick.title);

  const att = plan.build({ title: '参加表彰大会' });
  const atx = [att.title, att.intro].concat(...att.sections.map(s => [s.heading].concat(s.items))).join(' ');
  ok('「参加表彰大会」按到场给', /到场|流程单/.test(atx) && !/先定"做完"/.test(txt), att.title);

  ok('「参加面试」还是面试那一套', /面试/.test(plan.build({ title: '参加面试' }).title));
  const gen = plan.build({ title: '陪猫玩', detail: '它最近总挠沙发' });
  ok('认不出的会把备注摆到最前面', /挠沙发/.test(gen.intro), gen.intro);
}

/* ------------------------------------------------------------------ */
console.log('\n⑧ 嘴上说记下了、日历里没有：当场更正');
{
  const SERVER = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  ok('认回执的函数在', /function claimsScheduleWrite/.test(SERVER));
  ok('只在模型那条路、且这句带时间时才触发',
    /!\(ctx && ctx\.agendaIntent\) && agenda\.TIME\.test\(text\)\s*\n\s*&& claimsScheduleWrite\(full\)/.test(SERVER));
  ok('更正那句说清了该补什么', /这条其实没落进日历/.test(SERVER));
}

/* ------------------------------------------------------------------ */
/* 真服务：按用户原话走一整轮                                           */

const ymd = v => {
  const d = new Date(v);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
};
const at = (dayOffset, h, mi = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  d.setHours(h, mi, 0, 0);
  return d;
};

const BASE = {
  untilAt: null, leadAsked: true, done: false, vague: false, repeat: 'none',
  cat: 'study', firedAt: null, payload: null, payloadStatus: 'idle', payloadTried: true,
  createdAt: new Date().toISOString()
};

async function withApp(reminders, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sherlot-route-'));
  const root = path.join(__dirname, '..');
  let child;
  try {
    fs.writeFileSync(path.join(dir, 'state.json'),
      JSON.stringify({ messages: [], clues: [], reminders, assists: [] }), 'utf8');
    const sock = net.createServer();
    await new Promise((resolve, reject) => sock.once('error', reject).listen(0, '127.0.0.1', resolve));
    const port = sock.address().port;
    await new Promise(resolve => sock.close(resolve));
    const url = 'http://127.0.0.1:' + port;
    child = spawn(process.execPath, ['server.js'], {
      cwd: root,
      env: {
        ...process.env, PORT: String(port), SHERLOT_HOST: '127.0.0.1', SHERLOT_DATA: dir,
        SHERLOT_OFFLINE: '1', SHERLOT_NO_OPEN: '1', SHERLOT_KEY_ALL: '0'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    await new Promise((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(new Error('启动超时：' + out)), 9000);
      child.stdout.setEncoding('utf8').on('data', s => {
        out += s;
        if (out.includes(url)) { clearTimeout(timer); resolve(); }
      });
      child.once('close', code => { clearTimeout(timer); reject(new Error('服务已退出：' + code)); });
    });
    const request = (route, method = 'GET', data) => fetch(url + route, {
      method, headers: { 'content-type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data),
      signal: AbortSignal.timeout(20000)
    });
    const state = async () => (await request('/api/state')).json();
    const chat = async text => {
      const res = await request('/api/chat', 'POST', { text, mode: 'chat' });
      const body = await res.text();
      const events = [...body.matchAll(/^event: (\w+)\r?\ndata: ([^\r\n]+)/gm)]
        .map(m => ({ n: m[1], d: JSON.parse(m[2]) }));
      const msg = events.find(e => e.n === 'message');
      return msg ? String(msg.d.message.content || '') : '';
    };
    await run({ chat, state, request });
  } finally {
    if (child) child.kill();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { }
  }
}

(async () => {
  console.log('\n⑨ 真跑一轮：陈述句落进日历、能力问题不被日程抢答');
  await withApp([], async ({ chat, state }) => {
    let say = await chat('今天下午三点半有竞赛闭幕式');
    let st = await state();
    const ev = st.reminders.find(r => r.title === '竞赛闭幕式');
    ok('记进日历了（不再只在嘴上）', !!ev, st.reminders.map(r => r.title));
    ok('时间是今天 15:30', ev && ymd(ev.dueAt) === ymd(new Date())
      && new Date(ev.dueAt).getHours() === 15 && new Date(ev.dueAt).getMinutes() === 30,
      ev && ev.dueAt);
    ok('回执说了"记下了"', /记下|已记进/.test(say), say.slice(0, 80));

    say = await chat('你只能改动日程不能改档案吗');
    ok('答的是能力，不是排期', /档案也能改/.test(say) && !/接下来有/.test(say), say.slice(0, 120));

    const before = (await state()).reminders.length;
    say = await chat('马上就要到一千句对话了，有没有什么感想');
    ok('闲聊不会被答成"今天没有安排"', !/今天(没有|空着)/.test(say), say.slice(0, 80));
    ok('也没多记出一条日程', (await state()).reminders.length === before);
  });

  console.log('\n⑩ 真跑一轮：改期点不到名 → 他点名后按原话改');
  await withApp([
    Object.assign({}, BASE, { id: 'rmd_a', title: '上线代课', dueAt: at(1, 8).toISOString(), leadMinutes: 60 }),
    Object.assign({}, BASE, { id: 'rmd_b', title: '去打球', dueAt: at(1, 19).toISOString(), leadMinutes: 60 }),
    Object.assign({}, BASE, { id: 'rmd_c', title: '去机场接女友', dueAt: at(6, 18).toISOString(), leadMinutes: 180 })
  ], async ({ chat, state }) => {
    let say = await chat('把见女友的时间改到下下周周六');
    ok('不摊最早的几条，直说没记过', /没记过「见女友」/.test(say), say.slice(0, 90));
    say = await chat('去机场接女友');
    const c = (await state()).reminders.find(r => r.id === 'rmd_c');
    const d = new Date(c.dueAt);
    const want = new Date();
    want.setDate(want.getDate() + 13);            // 下下周的周六（今天周日）
    ok('日程真的改了（不是只在对话里改）', ymd(c.dueAt) !== ymd(at(6, 18)), c.dueAt);
    ok('改到了下下周周六', d.getDay() === 6 && ymd(c.dueAt) === ymd(want), [ymd(c.dueAt), ymd(want)]);
    ok('钟点沿用原来的 18:00', d.getHours() === 18, c.dueAt);
    ok('没有多出一条"机场接女友"', (await state()).reminders.filter(r => /接女友/.test(r.title)).length === 1);
  });

  console.log('\n⑪ 真跑一轮：同一件事说定了时间，是改那条，不是再记一条');
  await withApp([
    Object.assign({}, BASE, {
      id: 'rmd_t', title: '参加表彰大会', dueAt: at(2, 0).toISOString(),
      untilAt: at(2, 23, 59).toISOString(), vague: true, leadMinutes: null
    })
  ], async ({ chat, state }) => {
    await chat('我的表彰大会在明天下午三点');
    const list = (await state()).reminders.filter(r => /表彰大会/.test(r.title));
    ok('只剩一条（旧的占位被收走）', list.length === 1, list.map(r => [r.title, r.dueAt, r.vague]));
    const one = list[0] || {};
    ok('不再是"全天/待定"', one.vague === false, one.vague);
    ok('时间是明天 15:00', ymd(one.dueAt) === ymd(at(1, 15))
      && new Date(one.dueAt).getHours() === 15, one.dueAt);
    ok('有交付物可给（不再是空的）', !!one.payload, one.payloadStatus);
  });

  console.log('\n' + (fail ? '有失败：' : '全部通过：') + pass + ' 项通过，' + fail + ' 项失败');
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error(e);
  process.exit(1);
});

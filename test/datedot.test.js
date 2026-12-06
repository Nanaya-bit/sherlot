'use strict';
/**
 * 「12.19」这种点分日期
 *
 * 故障：手打日历最常用的写法之一（12.19 / 12-19 / 12/19）以前只有斜杠和横杠认，
 * 点分完全不认——「改到12.19」被当成"没给日子"，系统只能反问或者干脆不动。
 *
 * 这里验三件事：
 *  ① 点分（以及斜杠、横杠）能解析成那一天，带不带年份、带不带钟点都行；
 *  ② 小数不能误伤：「3.5 折」「版本 1.5」「2.5 小时」不是日子；
 *  ③ 真跑服务：改期能把日程挪到 12/19，登记会先问几点再落库。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');

const offline = require('../lib/offline');
const agenda = require('../lib/agenda');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}
const ymd = d => {
  const x = new Date(d);
  return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
};

const NOW = new Date('2026-12-06T10:40:00+08:00');

console.log('\n── 1. 点分日期要认得出来 ──');
{
  eq('12.19 是 12 月 19 日', JSON.stringify(offline.domOf('12.19')), '{"month":12,"day":19,"text":"12.19"}');
  eq('12．19（全角点）也认', JSON.stringify(offline.domOf('12．19')), '{"month":12,"day":19,"text":"12．19"}');
  eq('12/19 照旧认', JSON.stringify(offline.domOf('12/19')), '{"month":12,"day":19,"text":"12/19"}');
  eq('12-19 照旧认', JSON.stringify(offline.domOf('12-19')), '{"month":12,"day":19,"text":"12-19"}');

  const w = offline.parseWhen('12.19', NOW);
  eq('12.19 → 2026-12-19', w && ymd(w.due), '2026-12-19');
  eq('没给钟点时是当天 09:00 的占位', w && new Date(w.due).getHours(), 9);

  const wc = offline.parseWhen('12.19 18:00', NOW);
  eq('12.19 18:00 → 当天 18:00', wc && ymd(wc.due) + ' ' + new Date(wc.due).getHours(), '2026-12-19 18');

  const wy = offline.parseWhen('2027.1.5', NOW);
  eq('带年份就按他说的那一年落', wy && ymd(wy.due), '2027-01-05');

  const wr = offline.parseWhen('12.19到12.21', NOW);
  eq('起止都说了 → 从 12/19 到 12/21', wr && ymd(wr.due) + '~' + ymd(wr.until), '2026-12-19~2026-12-21');
}

console.log('\n── 2. 小数和版本号不能当成日子 ──');
{
  for (const s of ['3.5折', '3.5 折', '版本1.5', '第1.5版', '2.5小时', '1.5倍', '版本 3.5 更新']) {
    // 日期解析器不许把它当天数；DAY（"哪一天"）也不许。
    // 注意 agenda.TIME 里另有"时长"词（2.5 小时确实是时间词），所以这里只压 DAY。
    ok('「' + s + '」不是日子', offline.domOf(s) === null && !agenda.DAY.test(s), offline.domOf(s));
  }
  ok('「12.19」是日子', agenda.TIME.test('12.19') && agenda.DAY.test('12.19'));
}

console.log('\n── 3. 闸门：点分日期也算"说了时间" ──');
{
  const st = { reminders: [], messages: [], clues: [] };
  eq('「12.19 英语四级考试」该记', agenda.wantsReminder('12.19 英语四级考试', st), true);
  eq('「12月19日 英语四级考试」也记（成对，说明点分没比中文写法差）',
    agenda.wantsReminder('12月19日 英语四级考试', st), true);
  eq('「版本3.5 更新」不该记', agenda.wantsReminder('版本3.5 更新', st), false);
}

console.log('\n── 4. 标题里不许留下日期 ──');
{
  const r = offline.remindersOf('提醒我12.19下午三点开会', NOW);
  eq('点分日期从标题里剥干净', r && r[0] && r[0].title, '开会');
  eq('日子落在 12/19 15:00', r && r[0] && ymd(r[0].dueAt) + ' ' + new Date(r[0].dueAt).getHours(), '2026-12-19 15');
}

/* ---- 真起服务 ---- */

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject).listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

async function withApp(reminders, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sherlot-datedot-'));
  fs.writeFileSync(path.join(dir, 'state.json'),
    JSON.stringify({ messages: [], clues: [], reminders, assists: [] }), 'utf8');
  const port = await freePort();
  const url = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, {
      PORT: String(port), SHERLOT_HOST: '127.0.0.1', SHERLOT_DATA: dir,
      SHERLOT_OFFLINE: '1', SHERLOT_NO_OPEN: '1', SHERLOT_KEY_ALL: '0'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  child.stdout.setEncoding('utf8').on('data', s => { log += s; });
  child.stderr.setEncoding('utf8').on('data', s => { log += s; });
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('启动超时：' + log)), 12000);
      const tick = setInterval(() => {
        if (log.includes(url)) { clearInterval(tick); clearTimeout(t); resolve(); }
      }, 80);
      child.once('close', c => { clearInterval(tick); clearTimeout(t); reject(new Error('服务退出 ' + c + '：' + log)); });
    });
    const chat = async text => {
      const res = await fetch(url + '/api/chat', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, mode: 'chat' }), signal: AbortSignal.timeout(20000)
      });
      const body = await res.text();
      const msg = [...body.matchAll(/^event: message\r?\ndata: ([^\r\n]+)/gm)][0];
      return msg ? String(JSON.parse(msg[1]).message.content || '') : '';
    };
    const state = async () => (await fetch(url + '/api/state')).json();
    await run({ chat, state });
  } finally {
    child.kill();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { }
  }
}

(async () => {
  console.log('\n── 5. 真跑一轮：改期到 12.19 ──');
  await withApp([{
    id: 'r_airport', title: '去机场接女友', dueAt: '2026-12-12T10:00:00.000Z',
    createdAt: '2026-12-01T00:00:00.000Z', leadMinutes: 180, done: false
  }], async ({ chat, state }) => {
    const say = await chat('把去机场接女友改到12.19 18:00');
    const st = await state();
    const r = st.reminders.find(x => x.title === '去机场接女友');
    eq('日程真挪到了 12/19', r && ymd(r.dueAt), '2026-12-19');
    eq('钟点还是 18:00', r && new Date(r.dueAt).getHours(), 18);
    ok('回执说了改好', /改好|改成/.test(say), say);
    eq('没多记出一条', st.reminders.filter(x => /接女友/.test(x.title)).length, 1);
  });

  console.log('\n── 6. 真跑一轮：点分日期的新日程，先问几点再落库 ──');
  await withApp([], async ({ chat, state }) => {
    const ask = await chat('12.19 英语四级考试');
    ok('先问几点，而不是把 09:00 当成他说的', /几点|时间点/.test(ask), ask);
    const say = await chat('下午三点');
    const st = await state();
    const r = st.reminders.find(x => x.title === '英语四级考试');
    ok('落库了', !!r, st.reminders.map(x => x.title));
    eq('日子是 12/19', r && ymd(r.dueAt), '2026-12-19');
    eq('钟点是 15:00', r && new Date(r.dueAt).getHours(), 15);
    ok('回执说记下了', /记下|已记进/.test(say), say);
  });

  console.log('\n' + (fail ? '有失败：' : '全部通过：') + pass + ' 项通过，' + fail + ' 项失败');
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error(e);
  process.exit(1);
});

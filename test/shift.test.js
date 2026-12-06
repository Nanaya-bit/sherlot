'use strict';
/**
 * 「延后」把日程改到了现在，还提前响了一次
 *
 * 用户报的原话：在交付物弹窗里给日程延期，日程被改到"当前的时间点"，
 * 而且马上就触发了一次提醒。两个口子叠在一起：
 *   ① 「其他 → 延后」的快捷片写的是"半小时后""一小时后"——那是**相对现在**，
 *      明晚八点的事点一下就变成今天此刻；
 *   ② 改完 dueAt 却留着原来的提前量：原来设的"提前一天"，新时间在明天上午九点，
 *      提醒时刻正好是今天此刻，下一轮轮询就当成"到点了"再弹一次。
 *
 * 这一组用真服务验：相对位移按这条自己的时间加减、挪到过去一律不成、
 * 改期之后的提醒时刻不许落在过去。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('node:net');
const { spawn } = require('node:child_process');

let pass = 0, fail = 0;
const ok = (label, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
};

const ymd = v => {
  const d = new Date(v);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
};
const hm = v => {
  const d = new Date(v);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
};
const at = (dayOffset, h, mi = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  d.setHours(h, mi, 0, 0);
  return d;
};

const base = {
  title: '写调研报告', untilAt: null, leadAsked: true, done: false, vague: false,
  repeat: 'none', cat: 'work', firedAt: null, payload: null, payloadStatus: 'idle', payloadTried: true
};

const FUTURE = {
  ...base, id: 'rmd_future', dueAt: at(1, 20).toISOString(), leadMinutes: 60,
  createdAt: new Date(Date.now() - 3 * 864e5).toISOString()
};
const VAGUE = {
  ...base, id: 'rmd_vague', title: '期末复习', dueAt: at(2, 0).toISOString(),
  untilAt: at(2, 23, 59).toISOString(), vague: true, leadMinutes: null
};
// 已经响过、时间已经过去的那条（到点弹窗上点「延后」就是它）
const FIRED = {
  ...base, id: 'rmd_fired', title: '体检', dueAt: at(0, 0).toISOString(),
  leadMinutes: 0, firedAt: new Date().toISOString(),
  createdAt: new Date(Date.now() - 2 * 864e5).toISOString()
};
const LEADDAY = {
  ...base, id: 'rmd_leaday', title: '交房租', dueAt: at(1, 21).toISOString(), leadMinutes: 1440,
  createdAt: new Date(Date.now() - 4 * 864e5).toISOString()
};

async function withApp(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sherlot-shift-'));
  const root = path.join(__dirname, '..');
  let child;
  try {
    fs.writeFileSync(path.join(dir, 'state.json'),
      JSON.stringify({ messages: [], clues: [], reminders: [FUTURE, VAGUE, FIRED, LEADDAY], assists: [] }), 'utf8');
    const sock = net.createServer();
    await new Promise((resolve, reject) => sock.once('error', reject).listen(0, '127.0.0.1', resolve));
    const port = sock.address().port;
    await new Promise(resolve => sock.close(resolve));
    const url = 'http://127.0.0.1:' + port;
    child = spawn(process.execPath, ['server.js'], {
      cwd: root,
      env: { ...process.env, PORT: String(port), SHERLOT_HOST: '127.0.0.1', SHERLOT_DATA: dir,
        SHERLOT_OFFLINE: '1', SHERLOT_NO_OPEN: '1', SHERLOT_KEY_ALL: '0' },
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
      signal: AbortSignal.timeout(10000)
    });
    const state = async () => (await request('/api/state')).json();
    const one = async id => (await state()).reminders.find(r => r.id === id);
    const shift = async (id, body) => {
      const res = await request('/api/reminders/' + id + '/shift', 'POST', body);
      let json = {};
      try { json = await res.json(); } catch (_) { }
      return { status: res.status, json };
    };
    const postpone = async (id, text) => {
      const res = await request('/api/reminders/' + id + '/postpone', 'POST', { text });
      let json = {};
      try { json = await res.json(); } catch (_) { }
      return { status: res.status, json };
    };
    await run({ shift, postpone, one, state, request });
  } finally {
    if (child) child.kill();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { }
  }
}

(async () => {
  console.log('\n① 延后 / 提前：按这条自己的时间加减');
  await withApp(async ({ shift, one }) => {
    const before = new Date(FUTURE.dueAt);
    let r = await shift('rmd_future', { minutes: 30 });
    ok('+30 分钟：接口成功', r.status === 200, r);
    let now = await one('rmd_future');
    ok('明晚八点 → 八点半（不是"现在 + 30 分钟"）',
      ymd(now.dueAt) === ymd(before) && hm(now.dueAt) === '20:30', [ymd(now.dueAt), hm(now.dueAt)]);
    ok('还没到的条，提前量照旧留着', Number(now.leadMinutes) === 60, now.leadMinutes);

    r = await shift('rmd_future', { minutes: -45 });
    now = await one('rmd_future');
    ok('-45 分钟：19:45', hm(now.dueAt) === '19:45', hm(now.dueAt));

    r = await shift('rmd_future', { days: 1 });
    now = await one('rmd_future');
    const nextDay = new Date(before);
    nextDay.setDate(nextDay.getDate() + 1);
    ok('+1 天：同一钟点的第二天', ymd(now.dueAt) === ymd(nextDay) && hm(now.dueAt) === '19:45',
      [ymd(now.dueAt), hm(now.dueAt)]);
    ok('改完不再标"提醒过了"（新时刻还能响）', now.firedAt == null, now.firedAt);
  });

  console.log('\n② 往回挪到过去：不成，原样不动');
  await withApp(async ({ shift, one }) => {
    const before = await one('rmd_future');
    const r = await shift('rmd_future', { minutes: -400000 });
    ok('返回 400', r.status === 400, r);
    ok('把话说清楚（原日程没有改动）', /原日程没有改动/.test(r.json.error || ''), r.json.error);
    const after = await one('rmd_future');
    ok('档案里一个字没变', after.dueAt === before.dueAt, [before.dueAt, after.dueAt]);
  });

  console.log('\n③ 只占着整天的占位：按天挪，不许按分钟');
  await withApp(async ({ shift, one }) => {
    const r = await shift('rmd_vague', { minutes: 15 });
    ok('按分钟挪被打回', r.status === 400, r);
    ok('说明只能按天', /按天挪/.test(r.json.error || ''), r.json.error);

    const before = await one('rmd_vague');
    const ok2 = await shift('rmd_vague', { days: 2 });
    const after = await one('rmd_vague');
    ok('按天挪成功', ok2.status === 200, ok2);
    ok('还是占位（没被顺手改成 00:00 要办的事）', after.vague === true, after);
    const want = new Date(before.untilAt);
    want.setDate(want.getDate() + 2);
    ok('整天一起往后挪', ymd(after.untilAt) === ymd(want), [ymd(before.untilAt), ymd(after.untilAt)]);
    ok('占位仍然不响', after.firedAt == null, after.firedAt);
  });

  console.log('\n④ 已经响过的那条：以现在为底往后挪，且不会立刻再响');
  await withApp(async ({ shift, one, request }) => {
    await shift('rmd_fired', { minutes: 15 });
    const now = await one('rmd_fired');
    const gap = (new Date(now.dueAt).getTime() - Date.now()) / 60000;
    ok('挪到"现在 + 15 分钟"（不是"过去 + 15 分钟"）', gap > 13 && gap < 17, gap);
    const due = await (await request('/api/reminders/due')).json();
    ok('没有立刻进"该提醒了"的队列', !(due.due || []).some(x => x.id === 'rmd_fired'),
      (due.due || []).map(x => x.id));
  });

  console.log('\n⑤ 改期之后提前量不能把提醒时刻留在过去');
  await withApp(async ({ postpone, one, request }) => {
    const r = await postpone('rmd_leaday', '明天上午九点');
    ok('改期成功', r.status === 200, r);
    const now = await one('rmd_leaday');
    ok('时间改到明天 09:00', ymd(now.dueAt) === ymd(at(1, 9)) && hm(now.dueAt) === '09:00',
      [ymd(now.dueAt), hm(now.dueAt)]);
    ok('原来"提前一天"会把提醒拉到今天此刻 → 收成准时', Number(now.leadMinutes) === 0, now.leadMinutes);
    const due = await (await request('/api/reminders/due')).json();
    ok('改完不会立刻响一次', !(due.due || []).some(x => x.id === 'rmd_leaday'),
      (due.due || []).map(x => x.id));
  });

  console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 项通过，' + fail + ' 项失败\n');
  process.exit(fail ? 1 : 0);
})();

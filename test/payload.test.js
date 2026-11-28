'use strict';
/**
 * 到点交付物的兜底（lib/payload.js）
 *
 * 这一份盯的是一个真实翻车：
 *   模型给的那条日程被标成 generating（正在准备交付物），
 *   可补交付物那一步只认 local / idle —— 没人接手，
 *   日历上那句"正在准备交付物…"从早挂到晚，到点也拿不出东西。
 *
 * 这里不联网：隔离档案里没有 Key，模型这一路自动回退到本地模板，
 * 正好用来验"模型不在也得给一份"。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-payload-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;

const store = require('../lib/store');
const detective = require('../lib/detective');
const payload = require('../lib/payload');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', JSON.stringify(got) === JSON.stringify(want), { got, want });
}

const future = (h) => new Date(Date.now() + (h || 24) * 3600 * 1000).toISOString();
const past = (h) => new Date(Date.now() - (h || 3) * 3600 * 1000).toISOString();
const mk = (title, extra) => store.addReminder(Object.assign({
  title, dueAt: future(), source: 'chat', payloadStatus: 'generating'
}, extra || {}));

/* 数一数问了几次模型：把它换成一个不联网的假实现 */
let calls = 0;
const realBuild = detective.buildDeliverable;
function stub(fn) {
  detective.buildDeliverable = async (...a) => { calls++; return fn ? fn(...a) : realBuild(...a); };
}

(async () => {
  console.log('\n【一】标着"正在准备"的日程，要真的补上');

  const r1 = mk('交实验报告');
  eq('落库时就是 generating', r1.payloadStatus, 'generating');
  ok('这时候确实没有交付物', !r1.payload);

  const sent = [];
  const done1 = await payload.ensure(r1, store.get(), (ev, data) => sent.push({ ev, data }));
  const saved1 = store.get().reminders.find(x => x.id === r1.id);
  ok('补上了交付物', !!saved1.payload && Array.isArray(saved1.payload.sections));
  eq('不再是 generating', saved1.payloadStatus, 'local');
  eq('记着试过了', saved1.payloadTried, true);
  eq('推了一张更新后的卡片', sent.length === 1 && sent[0].ev + '|' + (sent[0].data.reminder || {}).id, 'reminder_update|' + r1.id);

  console.log('\n【二】不该重复补的，一次都不多问');

  calls = 0;
  stub();
  await payload.ensure(store.get().reminders.find(x => x.id === r1.id), store.get());
  eq('已经补过的，不再问模型', calls, 0);

  const ready = mk('已经备好的事');
  store.updateReminder(ready.id, { payload: { title: '现成的', sections: [{ heading: 'a', items: ['b'] }] }, payloadStatus: 'ready' });
  calls = 0;
  await payload.ensure(store.get().reminders.find(x => x.id === ready.id), store.get());
  eq('ready 的不动', calls, 0);

  const localTried = mk('本地那份已经试过');
  store.updateReminder(localTried.id, {
    payload: { title: '本地', sections: [{ heading: 'a', items: ['b'] }] },
    payloadStatus: 'local', payloadTried: true
  });
  calls = 0;
  await payload.ensure(store.get().reminders.find(x => x.id === localTried.id), store.get());
  eq('local + 试过 的不动', calls, 0);

  console.log('\n【三】模型写不出来，也不能空着');

  stub(async () => { throw new Error('模型超时'); });
  const r2 = mk('模型写不出来的事');
  await payload.ensure(r2, store.get());
  const saved2 = store.get().reminders.find(x => x.id === r2.id);
  ok('还是给了本地那份', !!saved2.payload && Array.isArray(saved2.payload.sections));
  ok('状态不是"准备中"', saved2.payloadStatus !== 'generating', saved2.payloadStatus);

  stub(async () => null);
  const r3 = mk('模型回了空的事');
  await payload.ensure(r3, store.get());
  const saved3 = store.get().reminders.find(x => x.id === r3.id);
  ok('空返回也落本地那份', !!saved3.payload);
  ok('也没停在准备中', saved3.payloadStatus !== 'generating', saved3.payloadStatus);

  realBuildReset();

  console.log('\n【四】同一条同时被两处补，只问一次模型');

  const r4 = mk('并发的那条');
  calls = 0;
  stub();
  const fresh = () => store.get().reminders.find(x => x.id === r4.id);
  await Promise.all([payload.ensure(fresh(), store.get()), payload.ensure(fresh(), store.get())]);
  eq('只问了一次', calls, 1);
  ok('交付物在', !!fresh().payload);

  realBuildReset();

  console.log('\n【五】启动兜底：老档案里卡住的，扫一遍就补上');

  const stuckA = mk('给导师发邮件');
  const stuckB = mk('去银行办卡');
  store.updateReminder(stuckB.id, { payloadStatus: 'idle' });
  const futureReady = mk('本来就好的');
  store.updateReminder(futureReady.id, { payload: { title: 'x', sections: [{ heading: 'a', items: ['b'] }] }, payloadStatus: 'ready' });
  const oldOne = store.addReminder({ title: '很久以前的事', dueAt: past(3), source: 'chat', payloadStatus: 'generating' });

  const n = await payload.sweep(10);
  ok('扫到了卡住的（至少两条）', n >= 2, n);
  ok('generating 的补上了', !!store.get().reminders.find(x => x.id === stuckA.id).payload);
  ok('idle 的也补上了', !!store.get().reminders.find(x => x.id === stuckB.id).payload);
  eq('过去的不管', store.get().reminders.find(x => x.id === oldOne.id).payload, null);
  eq('本来就好的不动', store.get().reminders.find(x => x.id === futureReady.id).payloadStatus, 'ready');

  console.log('\n【六】占位的、没有时间的，不掺和');

  const vague = store.addReminder({ title: '还没定几点的事', dueAt: future(), untilAt: future(30), vague: true, source: 'chat' });
  calls = 0;
  stub();
  await payload.ensure(store.get().reminders.find(x => x.id === vague.id), store.get());
  eq('占位不备交付物', calls, 0);
  eq('占位也没有交付物', store.get().reminders.find(x => x.id === vague.id).payload, null);
  realBuildReset();

console.log('\n【七】接线：落库之后就补，不再把 generating 当门');

const SERVER = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
ok('新日程落库后统一走 payload.ensure', /await payload\.ensure\(item, st, send\)/.test(SERVER));
ok('重复（skip）的那条也会补', /dup === 'skip'[\s\S]{0,220}?payload\.ensure\(item, st, send\)/.test(SERVER));
ok('到点那条不再拿 generating 当门', !/r\.payloadStatus !== 'generating'/.test(SERVER));
ok('启动时扫一遍卡住的', /payload\.sweep\(\)/.test(SERVER));
ok('补交付物的逻辑收在 lib/payload.js 里', /module\.exports = \{ ensure, sweep, localFallback, busy \}/.test(fs.readFileSync(path.join(__dirname, '..', 'lib', 'payload.js'), 'utf8')));

  console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 项通过，' + fail + ' 项失败\n');

  try { store.flush(); } catch (_) { }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { }
  process.exit(fail ? 1 : 0);
})();

function realBuildReset() {
  detective.buildDeliverable = realBuild;
}

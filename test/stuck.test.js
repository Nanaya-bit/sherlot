'use strict';
/**
 * 卡住自测：一句"哪一条？"不能把人堵死
 *
 * 现场是这样：他说"我明天不想高数小测"，系统摊开三条不相干的日程问他要动哪一条；
 * 之后他改聊咖啡、聊甜食、聊好累，屏幕上永远是同一行「哪一条？说序号（第一条/第二条）或者事项名都行。」
 * 一句都进不去，像坏了。
 *
 * 这里钉四件事：
 *   ① 序号得真是序号——"下午三点开会"里的三不是"第三条"；
 *   ② 同一句话只问一次，第二次让路；
 *   ③ 明显在说别的（说自己、说时间）当场让路，不当成"没听懂"；
 *   ④ 他嘴里那件清单里根本没有时，不摆一张对不上的清单。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP_DATA = path.join(os.tmpdir(), 'sherlot-stuck-test-' + process.pid);
process.env.SHERLOT_DATA = TMP_DATA;
process.env.SHERLOT_OFFLINE = '1';
process.env.SHERLOT_NO_OPEN = '1';
fs.rmSync(TMP_DATA, { recursive: true, force: true });

const offline = require('../lib/offline');
const correct = require('../lib/correct');
const agenda = require('../lib/agenda');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

const NOW = new Date('2026-11-25T19:40:00+08:00');
// 落库的是 UTC 的 ISO 串，比时间一律折回东八区，别被跑测试那台机器的时区影响
const hmCN = iso => {
  const d = new Date(iso);
  return String((d.getUTCHours() + 8) % 24).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
};

// 现场那三条：都在明天，谁也不像"小测"
const ITEMS = [
  { id: 'r1', title: '欠室友20块钱', when: '明天 00:00', dueAt: '2026-11-26T00:00:00+08:00' },
  { id: 'r2', title: '有考试', when: '明天 17:00', dueAt: '2026-11-26T17:00:00+08:00' },
  { id: 'r3', title: '还想干', when: '明天 17:00', dueAt: '2026-11-26T17:00:00+08:00' }
];
const WHICH = {
  need: 'which', op: 'move', items: ITEMS,
  src: '我明天不想高数小测', question: '哪一条？'
};
const STATE = {
  clues: [],
  reminders: ITEMS.map(x => ({ id: x.id, title: x.title, dueAt: x.dueAt, done: false }))
};

/* ------------------------------------------------------------------ */
console.log('\n① 序号得真是序号');
/* ------------------------------------------------------------------ */
{
  eq('"第一条"', (correct.pickWhich(WHICH, '第一条') || {}).id, 'r1');
  eq('"第二条"', (correct.pickWhich(WHICH, '第二条') || {}).id, 'r2');
  eq('"第2条"', (correct.pickWhich(WHICH, '第2条') || {}).id, 'r2');
  eq('单说"2"', (correct.pickWhich(WHICH, '2') || {}).id, 'r2');
  eq('"说第二条吧"', (correct.pickWhich(WHICH, '说第二条吧') || {}).id, 'r2');
  eq('"后者"', (correct.pickWhich(WHICH, '后者') || {}).id, 'r2');

  /*
   * 这一组是这次的真凶：「下午三点」里的"三"曾对上"第三条"，
   * 于是"明天下午三点开会"被读成"把第三条挪到三点"，还顺手把标题换成了别人的。
   */
  ok('"明天下午三点开会"不是在点清单', correct.pickWhich(WHICH, '明天下午三点开会') === null,
    correct.pickWhich(WHICH, '明天下午三点开会'));
  ok('"四点半开会"不是在点清单', correct.pickWhich(WHICH, '四点半开会') === null);
  ok('"明天一点开会"不是在点清单', correct.pickWhich(WHICH, '明天一点开会') === null);
  ok('"两个人开会"不是在点清单', correct.pickWhich(WHICH, '两个人开会') === null);
  ok('"三十分钟后开会"不是在点清单', correct.pickWhich(WHICH, '三十分钟后开会') === null);
  ok('"我不喜欢咖啡"不是在点清单', correct.pickWhich(WHICH, '我不喜欢咖啡') === null);

  // 点名说事项照旧认：像就行，不必一模一样
  eq('"考试那个"认第二条', (correct.pickWhich(WHICH, '考试那个') || {}).id, 'r2');
  eq('去掉"那个"也算', (correct.pickWhich(WHICH, '考试') || {}).id, 'r2');
  eq('"欠室友那个"认第一条', (correct.pickWhich(WHICH, '欠室友那个') || {}).id, 'r1');
}

/* ------------------------------------------------------------------ */
console.log('\n② 问一次，第二次让路');
/* ------------------------------------------------------------------ */
{
  const d1 = offline.resolvePending(Object.assign({ askedAt: NOW.toISOString() }, WHICH), '随便吧', NOW, STATE);
  ok('第一遍没听懂：再问一次', d1 && d1.reask && d1.reask.need === 'which', d1 && d1.line);
  eq('记下"已经问过一次"', d1 && d1.reask.asks, 1);

  const d2 = offline.resolvePending(d1.reask, '随便吧', NOW, STATE);
  ok('第二遍还是没点名：不再问第三遍', d2 && !d2.reask, d2 && d2.line);
  ok('让路（结果里没有 line，交给下面正常处理）', d2 && d2.dropPending === true && !d2.line, d2);

  // 真点名仍然起作用：点中之后接着问"改成哪天、几点"，不是再摊一次清单
  const d3 = offline.resolvePending(Object.assign({ askedAt: NOW.toISOString() }, WHICH), '第二条', NOW, STATE);
  ok('真点名 → 认下的是第二条', d3 && d3.reask && d3.reask.moveId === 'r2', d3);
  ok('问的是"改成哪天、几点"，不是又问一遍哪一条',
    d3 && !/哪一条/.test(String(d3.line || '')), d3 && d3.line);
}

/* ------------------------------------------------------------------ */
console.log('\n③ 明显在说别的：当场让路');
/* ------------------------------------------------------------------ */
{
  for (const t of ['我不喜欢咖啡', '我喜欢生椰拿铁', '我喜欢吃甜食', '我不想去公司']) {
    const d = offline.resolvePending(Object.assign({ askedAt: NOW.toISOString() }, WHICH), t, NOW, STATE);
    ok('「' + t + '」在说自己 → 让路', d && d.dropPending === true && !d.line && !d.reask, d);
  }
  for (const t of ['今天好累', '明天下午三点开会', '后天上午十点面试']) {
    const d = offline.resolvePending(Object.assign({ askedAt: NOW.toISOString() }, WHICH), t, NOW, STATE);
    ok('「' + t + '」说了时间 → 让路', d && d.dropPending === true && !d.line, d);
  }
  // 问他事：让路但清单留着，回头"第一条"还认
  const q = offline.resolvePending(Object.assign({ askedAt: NOW.toISOString() }, WHICH), '我这周还有安排吗', NOW, STATE);
  ok('问别的事 → 让路，但清单留着', q && q.dropPending === true && q.keep === true, q);
  // 说"算了"：明确收工
  const c = offline.resolvePending(Object.assign({ askedAt: NOW.toISOString() }, WHICH), '算了不用了', NOW, STATE);
  ok('"算了" → 不再追着问', c && !c.reask, c && c.line);
}

/* ------------------------------------------------------------------ */
console.log('\n④ 一整套走下来：不再出现同一句话连发');
/* ------------------------------------------------------------------ */
{
  let p = Object.assign({ askedAt: NOW.toISOString() }, WHICH);
  const said = ['我不喜欢咖啡', '我喜欢生椰拿铁', '我喜欢吃甜食', '今天好累', '明天下午三点开会'];
  const lines = [];
  let stuck = 0;
  for (const t of said) {
    if (!p) break;
    const r = offline.resolvePending(p, t, NOW, STATE);
    const line = r && r.line ? r.line : null;
    lines.push(line);
    if (line) stuck++;
    p = (r && r.reask) ? r.reask : null;
  }
  eq('五句话里最多只回一句"哪一条"', stuck, 0);
  ok('五句都没被堵回去', p === null, p && p.need);
  ok('没有连续两句是一模一样的',
    lines.every((l, i) => i === 0 || l !== lines[i - 1]), lines);
}

/* ------------------------------------------------------------------ */
console.log('\n⑤ 清单里根本没有他要说的那件：不摆清单');
/* ------------------------------------------------------------------ */
{
  /*
   * 现场那句"我明天不想高数小测"：明天挂着三条，一条也不像"小测"。
   * 以前会把三条摊开问"你要动哪一条"——三个选项都不对，怎么答都错。
   */
  const p = correct.plan('我明天不想高数小测', STATE, NOW);
  ok('不再摊开一张对不上的清单', !(p && p.pending && p.pending.need === 'which'), p && p.line);
  ok('给他一句实话', p && /没有|不往|没动|没有对应/.test(String(p.line || '')), p && p.line);
  ok('说的是"没有高数小测这条"，不是"我不往日程里记"',
    p && /高数小测/.test(String(p.line)) && /没有/.test(String(p.line)), p && p.line);

  // 只是报了个状态（没点名）：还是原来那句，别硬编一个"没有XX这条"
  const st1 = correct.plan('明天不用上班', STATE, NOW);
  ok('"明天不用上班"照旧收一句', st1 && /不往日程里记/.test(String(st1.line)), st1 && st1.line);

  // 反过来：清单里真有那一件，摊开问仍然是对的（他只说"那个"、没点名）
  const st2 = {
    clues: [],
    reminders: [
      { id: 'a', title: '交报告', dueAt: '2026-11-26T09:00:00+08:00', done: false },
      { id: 'b', title: '开会', dueAt: '2026-11-26T15:00:00+08:00', done: false }
    ]
  };
  const two = correct.plan('明天那个改到后天', st2, NOW);
  ok('真有两件、他没点名 → 照旧摊开问',
    two && two.pending && two.pending.need === 'which', two && two.line);

  // 点名点了其中一件：直接办，不问
  const one = correct.plan('把明天的会取消', st2, NOW);
  ok('点名"会" → 不问，直接取消', one && !one.pending && one.kind === 'schedule', one && one.line);
  ok('取消的是"开会"', one && /开会/.test(String(one.line || '')), one && one.line);
  // "把"字是说法，不是事项名：以前会答"没有「把」这条日程"
  const baz = correct.plan('把明天那个取消', st2, NOW);
  ok('"把明天那个取消"不再答成"没有「把」这条"', !/「把」/.test(String(baz && baz.line)), baz && baz.line);
}

/* ------------------------------------------------------------------ */
console.log('\n⑥ 点名之后，时间按他的原话重算');
/* ------------------------------------------------------------------ */
{
  /*
   * "明天那个改到后天" → 他点"第二条"。
   * 只说日子没说点：17:00 的考试该挪到后天 17:00，不是后天 00:00。
   */
  const p = correct.plan('明天那个改到后天', STATE, NOW);
  ok('先摊清单', p && p.pending && p.pending.need === 'which', p && p.line);
  const r2 = offline.resolvePending(p.pending, '第二条', NOW, STATE);
  ok('改过去还是 17:00', r2 && r2.act && hmCN(r2.act.patch.dueAt) === '17:00', r2 && r2.act);
  ok('日子是后天', r2 && /11\/27/.test(String(r2.line)), r2 && r2.line);
  ok('不再冒出一个 00:00', r2 && !/00:00/.test(String(r2.line)), r2 && r2.line);

  // 他自己说了钟点，就按他的
  const p2 = correct.plan('明天那个改到后天下午三点', STATE, NOW);
  const r3 = offline.resolvePending(p2.pending, '第二条', NOW, STATE);
  ok('说了三点就是三点', r3 && r3.act && hmCN(r3.act.patch.dueAt) === '15:00', r3 && r3.act);
}

/* ------------------------------------------------------------------ */
console.log('\n⑦ 一处也不能退回去：抽出源码里的判据');
/* ------------------------------------------------------------------ */
{
  const SRC = fs.readFileSync(path.join(__dirname, '..', 'lib', 'offline.js'), 'utf8');
  ok('"哪一条"那一问带着"问过几次"',
    /asks: asked \+ 1/.test(SRC) && /asked >= 1 \|\| offWhich\(t\)/.test(SRC));
  ok('走题判定用上了', /function offWhich\(t\)/.test(SRC));
  const CORRECT = fs.readFileSync(path.join(__dirname, '..', 'lib', 'correct.js'), 'utf8');
  ok('序号不再允许省略"第"和量词',
    !/\(\?:第\)\?一\(\?:条\|个\|项\)\?/.test(CORRECT));
}

console.log('\n' + (fail ? '✗ ' + fail + ' 项失败，' : '') + pass + ' 项通过');
try { require('../lib/store').dispose(); } catch (e) { /* 没起库就算了 */ }
fs.rmSync(TMP_DATA, { recursive: true, force: true });
process.exit(fail ? 1 : 0);

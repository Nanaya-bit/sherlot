'use strict';
/**
 * 「删除所有已逾期或已完成的日程」——他说的是一批，不是某一条
 *
 * 用户报的现象：在对话框里说这么一句，AI 认不出来，已完成的事项一直赖在记事簿里。
 *
 * 原因：这句话确实进了纠正那条路（"删除"是撤单的说法），但纠正要指名道姓——
 * `targetOf` 拿"所有已逾期或已完成"去比对每一条的**标题**，当然对不上，
 * 于是回一句"我这边没有对应的那条，先不动"。他明明是在清空。
 *
 * 这一组盯的是：
 *   各种"清一片"的说法认得出（已完成 / 已逾期 / 整本清空）
 *   选得准：做完了的、过了期的清掉；还没到的、正进行的一段、没定钟点的占位都留着
 *   单条删除（"删掉明天的会议"）不受影响
 *   清完说实话：清了几条、都是哪些类
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-sweep-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;

const store = require('../lib/store');
const correct = require('../lib/correct');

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

const NOW = new Date('2026-11-24T22:00:00+08:00');
const at = s => new Date(s).toISOString();
const rem = (title, dueAt, extra) => Object.assign({
  id: 'id-' + title, title, dueAt: at(dueAt),
  vague: false, leadMinutes: 0, done: false
}, extra || {});

/** 一副典型的本子：做完的、过期的、明天的、还没定钟点的、正进行的一段 */
function book() {
  return {
    reminders: [
      rem('做完了的报告', '2026-11-20T09:00:00+08:00', { done: true }),
      rem('过期的会议', '2026-11-22T15:00:00+08:00'),
      rem('明天交报告', '2026-11-25T09:00:00+08:00'),
      rem('占位体检', '2026-11-26T00:00:00+08:00', { vague: true }),
      rem('杭州出差', '2026-11-23T09:00:00+08:00', { untilAt: at('2026-11-27T23:59:59+08:00') })
    ]
  };
}
const ids = r => ((r && r.acts) || []).map(a => a.id).sort();

/* ------------------------------------------------------------------ */
console.log('\n① 认得出「清一片」');
/* ------------------------------------------------------------------ */
{
  const r = correct.plan('删除所有已逾期或已完成的日程', book(), NOW);
  eq('是你说的那句', r && r.kind, 'sweep');
  const got = ids(r).join(' / ');
  ok('清的是这两条（' + got + '）',
    got === ['id-过期的会议', 'id-做完了的报告'].sort().join(' / '), got);
  ok('说了清几条', /清掉了 2 条/.test(r.line), r.line);
  ok('分得清哪条是哪类', /1 条已完成/.test(r.line) && /1 条已逾期/.test(r.line), r.line);

  const say = (t) => correct.plan(t, book(), NOW);
  const hit = (t, want) => {
    const got = ids(say(t));
    ok('「' + t + '」→ ' + got.join(' / '), got.join('|') === want.slice().sort().join('|'), { got, want });
  };

  hit('删除所有已逾期或已完成的事项', ['id-过期的会议', 'id-做完了的报告']);
  hit('把过期的日程都删掉', ['id-过期的会议']);
  hit('把逾期和完成的都清掉', ['id-过期的会议', 'id-做完了的报告']);
  hit('删掉已经过去的和做完了的', ['id-过期的会议', 'id-做完了的报告']);
  hit('清理已完成的任务', ['id-做完了的报告']);
  hit('删除所有逾期的提醒', ['id-过期的会议']);
  hit('清理一下记事簿', ['id-过期的会议', 'id-做完了的报告']);
  hit('把日程收拾一下', ['id-过期的会议', 'id-做完了的报告']);
  hit('清一下记事簿', ['id-过期的会议', 'id-做完了的报告']);
  hit('清空记事簿', ['id-杭州出差', 'id-占位体检', 'id-过期的会议', 'id-做完了的报告', 'id-明天交报告']);
}

/* ------------------------------------------------------------------ */
console.log('\n② 选得准：该留的留着');
/* ------------------------------------------------------------------ */
{
  const r = correct.plan('删除所有已逾期或已完成的日程', book(), NOW);
  const gone = ids(r);
  ok('还没到的留着', gone.indexOf('id-明天交报告') < 0);
  ok('没定钟点的占位（日子还没到）留着', gone.indexOf('id-占位体检') < 0);
  ok('正在进行的一段留着（到 11/27 才结束）', gone.indexOf('id-杭州出差') < 0);

  // 一段已经过完：才算逾期
  const b = book();
  b.reminders[4].untilAt = at('2026-11-23T23:59:59+08:00');
  ok('一段事过完了才算逾期',
    ids(correct.plan('删除所有逾期的日程', b, NOW)).indexOf('id-杭州出差') >= 0);

  // 已完成又过期：只算一次
  const b2 = book();
  b2.reminders[0].dueAt = at('2026-11-01T09:00:00+08:00');
  const r2 = correct.plan('删除所有已逾期或已完成的日程', b2, NOW);
  eq('已完成 + 已过期不重复计', ids(r2).length, 2);
  ok('文案里也没重复', /清掉了 2 条：1 条已完成、1 条已逾期/.test(r2.line), r2.line);
}

/* ------------------------------------------------------------------ */
console.log('\n③ 不该动的别动');
/* ------------------------------------------------------------------ */
{
  eq('「删掉明天的会议」还是单条撤单', (correct.plan('删掉明天的会议', book(), NOW) || {}).kind, 'schedule');
  eq('「逾期未完成的」别当成已完成',
    ids(correct.plan('把逾期未完成的日程删掉', book(), NOW)).join('|'), 'id-过期的会议');
  eq('「清理一下桌面」不归本子管', correct.plan('清理一下桌面', book(), NOW), null);
  eq('「我明天要清理书房」不是在清日程', correct.plan('我明天要清理书房', book(), NOW), null);
  eq('「我今天完成了很多事」不是清理', correct.plan('我今天完成了很多事', book(), NOW), null);
  // "把"是说法，不是事项名：洗掉之后"报告"才对得上"明天交报告"那一条，撤单条而不是清一片
  const del = correct.plan('把报告删掉', book(), NOW);
  eq('「把报告删掉」是撤那一条，不是清一片', del && del.kind, 'schedule');
  ok('撤的是"明天交报告"', /交报告/.test(String(del && del.line)), del && del.line);
}

/* ------------------------------------------------------------------ */
console.log('\n④ 清完说实话');
/* ------------------------------------------------------------------ */
{
  const empty = { reminders: [] };
  const r = correct.plan('删除所有已逾期或已完成的日程', empty, NOW);
  eq('空本子也认得出这是清理', r && r.kind, 'sweep');
  eq('没有可清的就不编', ids(r).length, 0);
  ok('直说本子是干净的', /干净/.test(r.line), r.line);

  const clean = { reminders: [rem('明天交报告', '2026-11-25T09:00:00+08:00')] };
  const r2 = correct.plan('删除所有已逾期或已完成的日程', clean, NOW);
  eq('只有未来的：一条都不清', ids(r2).length, 0);
  ok('说没有已完成和已逾期的', /已完成和已逾期/.test(r2.line), r2.line);
}

/* ------------------------------------------------------------------ */
console.log('\n⑤ 真落库：删掉就是删掉');
/* ------------------------------------------------------------------ */
{
  store.resetAll();
  const a = store.addReminder({ title: '过期的会议', dueAt: at('2026-11-20T15:00:00+08:00'), source: 'chat' });
  const b = store.addReminder({ title: '做完了的报告', dueAt: at('2026-11-21T09:00:00+08:00'), source: 'chat' });
  const c = store.addReminder({ title: '明天交报告', dueAt: at('2026-11-25T09:00:00+08:00'), source: 'chat' });
  store.updateReminder(b.id, { done: true });
  eq('先有三条', (store.get().reminders || []).length, 3);

  const plan = correct.plan('删除所有已逾期或已完成的日程', store.get(), NOW);
  eq('认出两条', (plan.acts || []).length, 2);
  for (const act of plan.acts) store.removeReminder(act.id);
  const left = (store.get().reminders || []).map(r => r.title);
  eq('本子里只剩明天那条', JSON.stringify(left), JSON.stringify(['明天交报告']));
  eq('清掉的是那两条', ids(plan).sort().join(','), [a.id, b.id].sort().join(','));

  // 再清一次：说实话，不再乱动
  const again = correct.plan('删除所有已逾期或已完成的日程', store.get(), NOW);
  eq('再清一次没有可清的', (again.acts || []).length, 0);
  ok('本子还是干净的', /干净/.test(again.line), again.line);
  eq('一条没动', (store.get().reminders || []).length, 1);
  void c;
}

/* ------------------------------------------------------------------ */
console.log('\n⑥ 接在对话里：走的是纠正那条路');
/* ------------------------------------------------------------------ */
{
  // 服务端在叫模型之前先问 correct.plan；批量清理就在这一步被接住
  ok('server 调 correct.plan', /correct\.plan\(text, st/.test(SERVER));
  ok('清理的 acts 照常逐条落库', /for \(const act of \(fix\.acts \|\| \[\]\)\) \{[\s\S]{0,80}?applyAct\(act, send, st\)/.test(SERVER));
  ok('删除会推 reminder_remove', /op === 'delete'[\s\S]{0,200}reminder_remove/.test(SERVER));
}

/* ------------------------------------------------------------------ */
try { store.flush(); } catch (_) { }
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { }

console.log('\n批量清理：' + pass + ' 项通过，' + fail + ' 项失败');
process.exit(fail ? 1 : 0);

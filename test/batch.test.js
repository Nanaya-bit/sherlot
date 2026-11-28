'use strict';
/**
 * 批量处理的单元测试
 * 跑在临时目录里（SHERLOT_DATA），不碰 data/state.json
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-batch-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;

const store = require('../lib/store');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra ? '  → ' + JSON.stringify(extra) : '')); }
}

function seed() {
  store.resetAll();
  const a = store.mergeClue({ dim: 'identity', kind: 'fact', title: '同济在读', detail: '本科三年级', confidence: 0.95 }).clue;
  const b = store.mergeClue({ dim: 'identity', kind: 'inference', title: '经管方向', detail: '调研报告+经济', confidence: 0.72 }).clue;
  const c = store.mergeClue({ dim: 'health', kind: 'inference', title: '作息在拖身体', detail: '头疼+三点睡', confidence: 0.68 }).clue;
  const d = store.mergeClue({ dim: 'interest', kind: 'inference', title: '嗜甜', detail: '想吃甜品', confidence: 0.6 }).clue;
  const e = store.mergeClue({ dim: 'interest', kind: 'inference', title: '预算敏感', detail: '那家太贵了', confidence: 0.58 }).clue;
  return { a, b, c, d, e };
}

console.log('\n── 1. 批量遗忘 ──');
{
  const { c, d, e } = seed();
  const before = store.get().clues.length;
  const r = store.batchForget([c.id, d.id]);
  ok('删掉 2 条', r.affected.length === 2, r.affected);
  ok('总数对得上', store.get().clues.length === before - 2);
  ok('没被选中的还在', !!store.findClue(e.id));
  ok('空 ids 不报错也不删', store.batchForget([]).affected.length === 0);
  ok('不存在的 id 不误伤', store.batchForget(['nope', 'nope2']).affected.length === 0 && store.get().clues.length === before - 2);
}

console.log('\n── 2. 撤销 ──');
{
  const { a, c } = seed();
  store.batchForget([a.id, c.id]);
  ok('删完了', store.get().clues.length === 3);
  const u = store.undoBatch();
  ok('撤销拿回 5 条', store.get().clues.length === 5, u);
  ok('内容原样回来', !!store.findClue(a.id) && store.findClue(a.id).confidence === 0.95);
  ok('撤销只给一次', store.undoBatch() === null);
}

console.log('\n── 3. 批量改维度 ──');
{
  const { d, e } = seed();
  const r = store.batchPatch([d.id, e.id], { dim: 'finance' });
  ok('两条都改了', r.affected.length === 2);
  ok('维度真的变了', store.findClue(d.id).dim === 'finance' && store.findClue(e.id).dim === 'finance');
  ok('留下改过的记号', !!store.findClue(d.id).editedAt);
  ok('非法维度被忽略', (() => {
    store.batchPatch([d.id], { dim: '不存在的维度' });
    return store.findClue(d.id).dim === 'finance';
  })());
}

console.log('\n── 4. 改维度撞车后自动去重 ──');
{
  const { d, e } = seed();
  store.batchPatch([d.id], { title: '预算敏感' }); // 让 d 与 e 同维度同标题
  const dup = store.get().clues.filter(c => c.dim === 'interest' && c.title === '预算敏感');
  ok('合并成一条', dup.length === 1, dup.map(x => x.id));
  ok('置信度按互证提升', dup[0].confidence > 0.58, dup[0].confidence);
  ok('hits 累加', (dup[0].hits || 1) >= 2, dup[0].hits);
}

console.log('\n── 5. 事实 / 推断互转 + 置信度 ──');
{
  const { b, c } = seed();
  store.batchPatch([b.id, c.id], { kind: 'fact' });
  ok('都成了事实', store.findClue(b.id).kind === 'fact' && store.findClue(c.id).kind === 'fact');
  store.batchPatch([c.id], { confidence: 0.9 });
  ok('绝对值生效', store.findClue(c.id).confidence === 0.9);
  store.batchPatch([c.id], { confidenceDelta: -0.2 });
  ok('相对值生效', Math.abs(store.findClue(c.id).confidence - 0.7) < 1e-9, store.findClue(c.id).confidence);
  store.batchPatch([c.id], { confidence: 5 });
  ok('上限压到 0.99', store.findClue(c.id).confidence === 0.99);
  store.batchPatch([c.id], { confidence: -3 });
  ok('下限抬到 0.05', store.findClue(c.id).confidence === 0.05);
  ok('白名单外的字段不认', (() => {
    store.batchPatch([c.id], { id: 'hacked', source: 'evil' });
    const x = store.findClue(c.id);
    return x && x.source !== 'evil';
  })());
}

console.log('\n── 6. 合并成一条 ──');
{
  const { d, e } = seed();
  const r = store.mergeClues([d.id, e.id], d.id);
  ok('回一个存活 id', r.affected.length === 1 && r.affected[0] === d.id, r);
  const left = store.get().clues.filter(x => x.id === d.id || x.id === e.id);
  ok('只剩一条', left.length === 1);
  ok('置信度互证提升', left[0].confidence > 0.6, left[0].confidence);
  ok('记得合并了几条', left[0].mergedFrom === 2, left[0].mergedFrom);
  ok('少于两条不合并', store.mergeClues([d.id], d.id).affected.length === 0);
}

console.log('\n── 7. 合并后也能撤销 ──');
{
  const { d, e } = seed();
  store.mergeClues([d.id, e.id], d.id);
  const u = store.undoBatch();
  ok('撤销回到 5 条', store.get().clues.length === 5, u && u.total);
  ok('两条都回来了', !!store.findClue(d.id) && !!store.findClue(e.id));
}

console.log('\n── 8. 批量修改单条也成立 ──');
{
  const { a } = seed();
  const r = store.batchPatch([a.id], { title: '同济 · 本科三年级' });
  ok('改成功', r.affected.length === 1 && store.findClue(a.id).title.startsWith('同济'));
  ok('标题超长被截断', (() => {
    store.batchPatch([a.id], { title: 'x'.repeat(80) });
    return store.findClue(a.id).title.length === 30;
  })());
  ok('空标题不生效', (() => {
    const t = store.findClue(a.id).title;
    store.batchPatch([a.id], { title: '   ' });
    return store.findClue(a.id).title === t;
  })());
}

console.log('\n' + (fail ? '✗ ' + fail + ' 项失败 / ' : '') + '✓ ' + pass + ' 项通过\n');
try { store.dispose(); } catch (_) { }
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { }
process.exit(fail ? 1 : 0);

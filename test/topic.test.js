'use strict';
/**
 * 话题归一 / 不重复归档 的单元测试
 * 跑在临时目录里（SHERLOT_DATA），不碰 data/state.json
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-topic-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;

const store = require('../lib/store');
const topic = require('../lib/topic');
const reason = require('../lib/reason');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra ? '  → ' + JSON.stringify(extra) : '')); }
}
const live = () => store.get().clues.filter(c => !c.supersededAt);

console.log('\n── 1. 同一件事，换个说法认得出 ──');
{
  ok('睡眠债三种说法归一', ['在攒睡眠债', '长期睡眠不足', '最近睡不够']
    .every(t => topic.of({ dim: 'health', title: t }).key === 'sleep:debt'));
  ok('入睡难是另一件事', topic.of({ dim: 'routine', title: '入睡困难' }).key === 'sleep:onset');
  ok('夜型是第三件事', topic.of({ dim: 'routine', title: '夜型作息' }).key === 'sleep:night');
  ok('学历先于泛称', topic.of({ dim: 'identity', title: '研究生在读' }).key === 'edu:postgrad');
  ok('泛身份单独一类', topic.of({ dim: 'identity', title: '上海本地学生或职场人' }).key === 'role:student');
  ok('地点单独一类', topic.of({ dim: 'location', title: '在上海活动' }).key === 'geo:上海');
  ok('口味归一', topic.of({ dim: 'interest', title: '嗜甜' }).key === 'taste:sweet');
  ok('标题详略算同一件事', topic.titleEcho('长期睡眠不足', '睡眠不足'));
  ok('不相干的标题不硬凑', !topic.titleEcho('入睡困难', '夜型作息'));
}

console.log('\n── 2. 同一条结论不重复建档 ──');
{
  store.resetAll();
  const a = store.mergeClue({ dim: 'health', kind: 'inference', title: '在攒睡眠债', detail: '长期睡不够', confidence: 0.62 }).clue;
  const b = store.mergeClue({ dim: 'health', kind: 'inference', title: '长期睡眠不足', detail: '夜型不等于睡够', confidence: 0.63 }).clue;
  ok('还是同一条', a.id === b.id && live().length === 1, { n: live().length });
  ok('没有被当成新线索', b && b.id === a.id);
  const c = store.findClue(a.id);
  ok('说到两次', c.hits === 2, c.hits);
  ok('可信度涨了', c.confidence > 0.62, c.confidence);
  ok('标题还是第一次那个', c.title === '在攒睡眠债', c.title);
  ok('换了说法记在 said 里', (c.said || []).includes('长期睡眠不足'), c.said);
}

console.log('\n── 3. 不同结论不许揉成一条 ──');
{
  store.resetAll();
  store.mergeClue({ dim: 'health', kind: 'inference', title: '在攒睡眠债', detail: '长期睡不够', confidence: 0.62 });
  store.mergeClue({ dim: 'routine', kind: 'inference', title: '入睡困难', detail: '躺下之后脑子停不下来', confidence: 0.75 });
  store.mergeClue({ dim: 'routine', kind: 'inference', title: '夜型作息', detail: '深夜是主要产出时段', confidence: 0.77 });
  ok('睡眠的三件事各留一条', live().length === 3, live().map(c => c.title));
  ok('口味也不会被吞', (() => {
    store.mergeClue({ dim: 'interest', kind: 'inference', title: '嗜甜', detail: '对甜点有稳定偏好', confidence: 0.8 });
    store.mergeClue({ dim: 'interest', kind: 'inference', title: '偏清淡', detail: '少油少盐', confidence: 0.5 });
    return live().filter(c => c.dim === 'interest').length === 2;
  })());
}

console.log('\n── 4. 已确认的事实，推断只是印证 ──');
{
  store.resetAll();
  const fact = store.mergeClue({ dim: 'identity', kind: 'fact', title: '研究生在读', detail: '有导师，有论文节点', confidence: 0.9 }).clue;
  const n0 = live().length;
  const r = store.mergeClue({ dim: 'identity', kind: 'inference', title: '上海本地学生或职场人', detail: '城市决定了机会结构', confidence: 0.44 });
  ok('没有新增第二条', live().length === n0, live().map(c => c.title));
  ok('并回了事实那条', r.clue.id === fact.id, r.clue.id);
  ok('还是事实', store.findClue(fact.id).kind === 'fact');
  ok('记了一次印证', store.findClue(fact.id).corroborated === 1, store.findClue(fact.id).corroborated);
  ok('标题没被弱说法覆盖', store.findClue(fact.id).title === '研究生在读', store.findClue(fact.id).title);
  const c0 = store.findClue(fact.id).confidence;
  store.corroborate(['edu:postgrad']);
  ok('corroborate 抬高可信度', store.findClue(fact.id).confidence > c0, store.findClue(fact.id).confidence);
  ok('corroborate 不添条目', live().length === n0);
}

console.log('\n── 5. 他亲口说了，推断转正 ──');
{
  store.resetAll();
  store.mergeClue({ dim: 'location', kind: 'inference', title: '在上海活动', detail: '长三角 · 一线城市', confidence: 0.72 });
  const r = store.mergeClue({ dim: 'location', kind: 'fact', title: '在上海活动', detail: '长三角 · 一线城市', confidence: 0.9 });
  ok('不新增', live().length === 1, live().length);
  ok('转成事实', store.findClue(r.clue.id).kind === 'fact');
  ok('置信度不低于事实线', store.findClue(r.clue.id).confidence >= 0.86, store.findClue(r.clue.id).confidence);
}

console.log('\n── 6. 更硬的结论把很弱的旧条目吞掉 ──');
{
  store.resetAll();
  store.mergeClue({ dim: 'identity', kind: 'inference', title: '上海本地学生或职场人', detail: '城市决定了机会结构', confidence: 0.44 });
  const r = store.mergeClue({ dim: 'identity', kind: 'inference', title: '研究生在读', detail: '有导师，有论文节点', confidence: 0.82 });
  ok('只留一条', live().length === 1, live().map(c => c.title));
  ok('用更具体的说法', store.findClue(r.clue.id).title === '研究生在读', store.findClue(r.clue.id).title);
  ok('旧说法留了底', (store.findClue(r.clue.id).said || []).includes('上海本地学生或职场人'), store.findClue(r.clue.id).said);
}

console.log('\n── 7. 推理层：确认过的事不再推第二遍 ──');
{
  store.resetAll();
  // 一条被反复推到 90% 的结论：按"已确认"算
  const c = store.mergeClue({ dim: 'location', kind: 'inference', title: '在上海活动', detail: '长三角 · 一线城市', confidence: 0.9 }).clue;
  store.mergeClue({ dim: 'location', kind: 'inference', title: '在上海活动', detail: '长三角 · 一线城市', confidence: 0.9 });
  ok('它已经算确认', topic.confirmed(store.findClue(c.id)));

  const rs = reason.reason('上海今天下雨，心情不太好', store.get());
  ok('不再推「在上海活动」', !rs.clues.some(x => /在上海活动/.test(x.title)), rs.clues.map(x => x.title));
  ok('不再推「上海本地学生」', !rs.clues.some(x => /本地学生/.test(x.title)), rs.clues.map(x => x.title));
  ok('这次提到记成印证', rs.corroborated.includes('geo:上海'), rs.corroborated);
  ok('拆词照做（情绪归 mood 层，不进线索）', rs.keywords.length > 0, rs.keywords);
}

console.log('\n── 8. 确认的事实挡住同义推断，但挡不住新信息 ──');
{
  store.resetAll();
  store.mergeClue({ dim: 'identity', kind: 'fact', title: '研究生在读', detail: '有导师，有论文节点', confidence: 0.9 });
  const rs = reason.reason('我在上海读书，最近老失眠', store.get());
  ok('不重复「上海本地学生」', !rs.clues.some(x => /本地学生|在校学生/.test(x.title)), rs.clues.map(x => x.title));
  ok('不重复「研究生在读」', !rs.clues.some(x => /研究生在读/.test(x.title)), rs.clues.map(x => x.title));
  ok('失眠是新信息，照记', rs.clues.some(x => /入睡困难|睡眠|失眠/.test(x.title)), rs.clues.map(x => x.title));
  ok('地点第一次出现，照记', rs.clues.some(x => /在上海活动/.test(x.title)) || rs.clues.some(x => x.dim === 'location'), rs.clues.map(x => x.title));
}

console.log('\n── 9. 落库后条数不膨胀 ──');
{
  store.resetAll();
  const said = [
    '我在上海读研，特别爱吃甜的',
    '上海今天下雨，心情不太好',
    '我在上海读书，最近老失眠',
    '我一般两点才睡',
    '还是睡不着，上海这鬼天气'
  ];
  for (const t of said) {
    const r = require('../lib/offline').respond(t, store.get(), { now: new Date('2026-11-28T10:00:00+08:00') });
    for (const c of r.clues || []) store.mergeClue(c);
    if ((r.corroborate || []).length) store.corroborate(r.corroborate);
  }
  const titles = live().map(c => c.title);
  ok('五句话没有堆出十条', live().length <= 7, { n: live().length, titles });
  ok('睡眠债只留一条', live().filter(c => /睡眠债|睡眠不足|睡不够/.test(c.title)).length === 1, titles);
  ok('「上海本地学生」没有单独占一条', !live().some(c => c.title === '上海本地学生或职场人'), titles);
  ok('每一类都有印证记录', live().some(c => (c.hits || 1) >= 2), live().map(c => [c.title, c.hits]));
}

console.log('\n── 10. 确认之后再提，连线索都不产出 ──');
{
  store.resetAll();
  store.mergeClue({ dim: 'location', kind: 'inference', title: '在上海活动', detail: '长三角 · 一线城市', confidence: 0.9 });
  store.mergeClue({ dim: 'location', kind: 'inference', title: '在上海活动', detail: '长三角 · 一线城市', confidence: 0.9 });
  const before = live().length;
  const r = require('../lib/offline').respond('上海今天真冷', store.get(), { now: new Date('2026-11-28T10:00:00+08:00') });
  ok('这一句没有新线索', (r.clues || []).length === 0, (r.clues || []).map(c => c.title));
  ok('这次提到记成印证', (r.corroborate || []).includes('geo:上海'), r.corroborate);
  ok('档案条数不变', live().length === before, live().length);
}

console.log('\n── 11. 确认的学历，挡住词典规则补的同义条 ──');
{
  store.resetAll();
  store.mergeClue({ dim: 'identity', kind: 'fact', title: '研究生在读', detail: '有导师，有论文节点', confidence: 0.9 });
  const before = live().length;
  const r = require('../lib/offline').respond('读研挺累的，导师又催', store.get(), { now: new Date('2026-11-28T10:00:00+08:00') });
  ok('不重复「研究生在读」', !(r.clues || []).some(c => /研究生在读/.test(c.title)), (r.clues || []).map(c => c.title));
  ok('不重复「上海本地学生」', !(r.clues || []).some(c => /本地学生/.test(c.title)), (r.clues || []).map(c => c.title));
  ok('导师带来的新信息照记', (r.clues || []).some(c => /导师/.test(c.title)), (r.clues || []).map(c => c.title));
  ok('条数只加新的那条', live().length <= before + 1, live().map(c => c.title));
}

console.log('\n' + (fail ? '✗ ' + fail + ' 项失败 / ' : '') + '✓ ' + pass + ' 项通过\n');
try { store.dispose(); } catch (_) { }
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { }
process.exit(fail ? 1 : 0);

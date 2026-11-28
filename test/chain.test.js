'use strict';
/**
 * 推理链自测（多词联合 / 多跳 / 旧档 × 新话）
 *
 * 这一层最容易出两种错：
 *   ① 推得不够深 —— 把几个词换个说法再讲一遍，用户看不到"会怎样"；
 *   ② 推得太野 —— 两个词沾边就下结论，或者拿自己上一轮的结论当证据反复放大。
 * 所以左右两侧都要测：该合的必须合出来，不该合的必须合不出来。
 *
 * 全部用临时档案目录，跑完就删，不碰真实 data/。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP_DATA = path.join(os.tmpdir(), 'sherlot-chain-test-' + process.pid);
process.env.SHERLOT_DATA = TMP_DATA;
process.env.SHERLOT_NO_OPEN = '1';
fs.rmSync(TMP_DATA, { recursive: true, force: true });

const chain = require('../lib/chain');
const reason = require('../lib/reason');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) { ok(label, got === want, { got, want }); }

/** 跑一句话，拿链条结果 */
function run(text, clues) {
  const state = { clues: clues || [], probes: [] };
  const rs = reason.reason(text, state);
  return chain.build({ text, keywords: rs.keywords, state });
}
function titles(res) { return res.deep.map(d => d.title); }
function has(res, re) { return res.deep.some(d => re.test(d.title)); }

console.log('── 1. 词 → 谓词 ──');
{
  const k = [
    { type: 'place', word: '上海', meta: { city: '上海', tier: 1, region: '长三角' } },
    { type: 'domain', word: '计算机', meta: { field: '计算机', faculty: '工科' } },
    { type: 'artifact', word: '调研报告', meta: { label: '调研报告', kind: 'report' } },
    { type: 'habit', word: '熬夜', meta: { label: '熬夜' } },
    { type: 'body', word: '头疼', meta: { label: '头痛' } },
    { type: 'taste', word: '咖啡', meta: { label: '咖啡' } },
    { type: 'relation', word: '室友', meta: { label: '合住' } },
    { type: 'pursuit', word: '秋招', meta: { label: '求职' } },
    { type: 'mood', word: '焦虑', meta: { label: '紧绷' } },
    { type: 'money', word: '穷', meta: { label: '预算敏感' } }
  ];
  const preds = {};
  for (const kw of k) preds[kw.word] = chain.predsOfKeyword(kw).map(p => p.pred);
  ok('地名 → city + 一线标记', preds['上海'].includes('city') && preds['上海'].includes('tier1'), preds['上海']);
  ok('专业 → field + 学部', preds['计算机'].includes('field') && preds['计算机'].includes('faculty'));
  ok('产出物 → artifact', preds['调研报告'].includes('artifact'));
  ok('熬夜 → late_night', preds['熬夜'].includes('late_night'));
  ok('头疼 → body_load', preds['头疼'].includes('body_load'));
  ok('咖啡 → caffeine', preds['咖啡'].includes('caffeine'));
  ok('室友 → roommate', preds['室友'].includes('roommate'));
  ok('秋招 → jobhunt', preds['秋招'].includes('jobhunt'));
  ok('焦虑 → mood_load（可计数）', preds['焦虑'].includes('mood_load'));
  ok('穷 → budget_tight', preds['穷'].includes('budget_tight'));
}

console.log('\n── 2. 句式补充：词表没收的说法 ──');
{
  const a = chain.atomsOfText('明天要交调研报告');
  ok('「明天要交」补出截止', a.some(x => x.pred === 'deadline' && /交/.test(x.word)), a);
  const b = chain.atomsOfText('头疼，胃也不舒服');
  ok('「胃也不舒服」也能算一个部位', b.some(x => x.pred === 'body_load' && /胃/.test(x.word)), b);
  ok('两个部位都收到（不是只留第一个）', b.filter(x => x.pred === 'body_load').length >= 2, b);
  const c = chain.atomsOfText('想吃点甜的');
  ok('「甜的」补出口味', c.some(x => x.pred === 'sugar'), c);
  const d = chain.atomsOfText('晚上老是睡不着');
  ok('「晚上睡不着」补出深夜线', d.some(x => x.pred === 'late_night' || x.pred === 'sleep_trouble'), d);
  ok('「明天不用交」不会被当成截止', !chain.atomsOfText('明天不用交了').some(x => x.pred === 'deadline'));
}

console.log('\n── 3. 多词联合：三个词才成立 ──');
{
  const r1 = run('明天要交调研报告，昨晚三点才睡，今天头疼得厉害');
  ok('截止 × 熬夜 × 身体 → 截止在拿睡眠垫付', has(r1, /拿睡眠垫付/), titles(r1));
  const d1 = r1.deep.find(d => /拿睡眠垫付/.test(d.title));
  ok('结论带"下一步"，不是现象复述', !!d1 && /睡点/.test(d1.next), d1 && d1.next);
  ok('参与的词至少三个', !!d1 && d1.words.length >= 3, d1 && d1.words);
  ok('置信度落在可信区间', !!d1 && d1.confidence >= 0.7 && d1.confidence <= 0.95, d1 && d1.confidence);

  const r2 = run('最近一直熬夜，头疼，胃也不舒服');
  ok('两个部位 + 熬夜 → 压力落到身体上', has(r2, /落到身体|不是偶发/), titles(r2));

  const r3 = run('每天靠咖啡撑着，昨晚三点才睡');
  ok('咖啡 × 熬夜 → 咖啡因在替睡眠还债', has(r3, /咖啡因/), titles(r3));

  const r4 = run('最近在减肥，可是晚上总想吃甜的');
  ok('减肥 × 甜 → 节食和补偿在来回摆', has(r4, /来回摆|补偿/), titles(r4));

  const r5 = run('室友天天打游戏到两点，我最近很焦虑');
  ok('合住 × 情绪 → 夜里的情绪有具体对象', has(r5, /具体对象/), titles(r5));

  const r6 = run('秋招投了几家都没消息，可是我论文还没写完');
  ok('求职 × 论文 → 论文和求职撞在一起', has(r6, /撞在一起/), titles(r6));

  const r7 = run('我穷，想吃点甜的，晚上老是睡不着');
  ok('预算 × 甜 × 深夜 → 糖在做情绪代偿', has(r7, /情绪代偿/), titles(r7));
}

console.log('\n── 4. 多跳：上一跳的结论当下一跳的前提 ──');
{
  const r = run('我用 Python 写课程论文，明天要交，头疼');
  const top = r.deep[0];
  ok('两跳结论排在最前', !!top && top.depth === 2, top && { depth: top.depth, title: top.title });
  ok('两跳结论命中"翻车在格式"', !!top && /格式/.test(top.title), top && top.title);
  ok('记得上一跳是什么', !!top && top.parents.some(p => /工程项目/.test(p)), top && top.parents);
  ok('两跳仍能列出原始的词（Python 没丢）', !!top && top.words.some(w => /Python/.test(w)), top && top.words);
  ok('两跳的词都在原文里', !!top && top.words.every(w => '我用 Python 写课程论文，明天要交，头疼'.includes(w)), top && top.words);

  const r2 = run('下个月考研，每天咖啡续命，都是两点才睡');
  const d2 = r2.deep.find(d => /记忆效率|背进去|记忆/.test(d.title));
  ok('备考 × 咖啡 × 熬夜 → 记忆效率那一条', !!d2, titles(r2));
  ok('这一条也是两跳（先有咖啡因闭环）', !!d2 && d2.depth >= 2, d2 && d2.depth);

  ok('最多三跳', r.deep.every(d => d.depth <= 3), r.deep.map(d => d.depth));
}

console.log('\n── 5. 旧档 × 新话：跨轮才推得出来的 ──');
{
  const old = (over) => Object.assign({
    id: 'c-' + Math.random().toString(36).slice(2, 8),
    dim: 'health', title: '有身体小状况', detail: '头疼', confidence: 0.72,
    at: new Date().toISOString(), source: 'chat'
  }, over || {});

  const r1 = run('今天又头疼了，昨晚三点才睡', [old()]);
  ok('旧档有头疼 + 今天又熬夜 → 身体不是第一次报警', has(r1, /不是第一次|报警/), titles(r1));
  const d1 = r1.deep.find(d => /报警/.test(d.title));
  ok('标出用了哪条旧档', !!d1 && d1.past.length >= 1, d1 && d1.past);
  ok('usesPast 为真', !!d1 && d1.usesPast === true);

  const r2 = run('今天想吃点甜的', [old({ dim: 'location', title: '在上海活动', detail: '地标指向上海', confidence: 0.7 })]);
  ok('旧档有城市 + 今天口味 → 直接给该城市的清单', has(r2, /清单可以直接给/), titles(r2));
  ok('城市从旧档来', !!r2.deep[0] && r2.deep[0].past.includes('上海'), r2.deep[0] && r2.deep[0].past);

  const r3 = run('调研报告明天要交', [old({ dim: 'identity', title: '同济在读', detail: '同济大学 上海', confidence: 0.88 })]);
  ok('旧档有学校 + 今天交付物 → 学校格式走过一遍', has(r3, /格式你已经走过一遍/), titles(r3));

  const r4 = run('调研报告明天要交', [old({ dim: 'skill', title: '有编程基础', detail: 'Python / C++', confidence: 0.76 })]);
  ok('旧档有技术栈 + 今天交付物 → 上次那套办法可以再用', has(r4, /办法可以再用|再用一次/), titles(r4));

  // 防自喂：上一轮推理链的产物不能再当证据
  const chained = old({ dim: 'health', title: '压力已经落到身体上', detail: '头疼、胃疼', source: 'chain', depth: 3 });
  const r5 = run('今天又头疼了', [chained]);
  ok('推理链自己产的线索不作证据', !r5.deep.some(d => /不是第一次/.test(d.title)), titles(r5));
}

console.log('\n── 5.1 旁路不带旧档（说了不上账，就不能拿旧事套他）──');
{
  const old = [{
    id: 'c-bypass', dim: 'health', title: '有身体小状况', detail: '头疼',
    confidence: 0.72, at: new Date().toISOString(), source: 'chat'
  }];
  const state = { clues: old, probes: [] };
  const withPast = reason.reason('今天又头疼了，昨晚三点才睡', state);
  ok('正常模式会跨轮联合', withPast.deep.some(d => /不是第一次/.test(d.title)), withPast.deep.map(d => d.title));

  const eph = reason.reason('今天又头疼了，昨晚三点才睡，明天要交报告', state, { noPast: true });
  ok('旁路模式不跨轮', !eph.deep.some(d => /不是第一次/.test(d.title)), eph.deep.map(d => d.title));
  const c = chain.build({ text: '今天又头疼了，昨晚三点才睡，明天要交报告', keywords: eph.keywords, state, noPast: true });
  ok('noPast 时旧档不进原子', !c.atoms.some(a => a.src === 'past'), c.atoms.map(a => a.src));
  ok('旁路仍然做同句联合（只是不带旧档）', c.deep.some(d => /垫付/.test(d.title)), c.deep.map(d => d.title));
}

console.log('\n── 6. 旧档要打折：不能压过这句话 ──');
{
  const nowAtoms = [
    { pred: 'a', value: 'x', conf: 0.7, src: 'now', word: 'A' },
    { pred: 'b', value: 'y', conf: 0.7, src: 'now', word: 'B' }
  ];
  const pastAtoms = [
    { pred: 'a', value: 'x', conf: 0.7, src: 'past', word: 'A' },
    { pred: 'b', value: 'y', conf: 0.7, src: 'past', word: 'B' }
  ];
  ok('同样的两条证据，旧档合出来的置信度更低', chain.confOf(pastAtoms) < chain.confOf(nowAtoms), {
    past: chain.confOf(pastAtoms), now: chain.confOf(nowAtoms)
  });
  const one = chain.confOf([nowAtoms[0]]);
  const two = chain.confOf(nowAtoms);
  ok('证据越多，置信度越高', two > one, { one, two });
  ok('置信度不会顶到 1', chain.confOf(nowAtoms.concat(nowAtoms)) <= 0.95, chain.confOf(nowAtoms.concat(nowAtoms)));
  const old30 = [{ id: 'x', dim: 'health', title: '有身体小状况', detail: '头疼', confidence: 0.72, at: new Date(Date.now() - 40 * 86400000).toISOString() }];
  const fresh = [{ id: 'y', dim: 'health', title: '有身体小状况', detail: '头疼', confidence: 0.72, at: new Date().toISOString() }];
  const aOld = chain.atomsOfClues(old30)[0];
  const aNew = chain.atomsOfClues(fresh)[0];
  ok('一个月前的旧档打折更多', !!aOld && !!aNew && aOld.conf < aNew.conf, { old: aOld && aOld.conf, fresh: aNew && aNew.conf });
}

console.log('\n── 7. 不该推的别推 ──');
{
  const r0 = run('你好');
  eq('问候句不推', r0.deep.length, 0);

  const r1 = run('上海');
  eq('单词不联合（那是支路的活）', r1.deep.length, 0);

  const r2 = run('今天天气不错，出去走了走');
  eq('没有可合流的词，不硬凑', r2.deep.length, 0);

  const r3 = run('我头疼，但睡得很好，也不熬夜，没什么压力');
  ok('身体信号单独一条时不推"透支链"', !has(r3, /拿睡眠垫付/), titles(r3));

  const r4 = run('明天要交报告');
  ok('只有截止 + 交付物，不硬编身体结论', !has(r4, /身体|垫付/), titles(r4));
}

console.log('\n── 8. 收口：不重复、不刷屏 ──');
{
  const r = run('明天要交调研报告，昨晚三点才睡，今天头疼，胃也疼，还焦虑');
  ok('深层结论最多三条', r.deep.length <= 3, r.deep.length);
  const dims = r.deep.map(d => d.dim);
  ok('同一维度只留一条最强的', new Set(dims).size === dims.length, dims);
  ok('每条结论至少两个词', r.deep.every(d => d.words.length >= 2), r.deep.map(d => d.words));
  ok('每条结论都有推理链', r.deep.every(d => !!d.logic), r.deep.map(d => d.logic));
  ok('每条结论都有下一步', r.deep.every(d => !!d.next), r.deep.map(d => d.next));
  const dup = new Set(r.deep.map(d => d.title));
  ok('标题不重复', dup.size === r.deep.length, Array.from(dup));
}

console.log('\n── 9. 接进 reason：线索与推理台 ──');
{
  const state = { clues: [], probes: [] };
  const rs = reason.reason('明天要交调研报告，昨晚三点才睡，今天头疼得厉害', state);
  ok('reason 结果里带 deep', Array.isArray(rs.deep) && rs.deep.length >= 1, rs.deep && rs.deep.length);
  ok('reason 结果里带链的统计', !!rs.chainStats && rs.chainStats.maxDepth >= 1, rs.chainStats);
  ok('深层线索排在归档队列最前', rs.clues[0].source === 'chain' && !!rs.clues[0].depth, rs.clues[0]);
  ok('深层线索保留了 next', !!rs.clues[0].next, rs.clues[0].next);
  ok('深层线索的 keyword 是多个词', /×/.test(rs.clues[0].keyword), rs.clues[0].keyword);

  const rs2 = reason.reason('你好', state);
  ok('问候句 chainStats 归零', rs2.chainStats.maxDepth === 0, rs2.chainStats);
  ok('问候句没有深层结论', rs2.deep.length === 0);
}

console.log('\n── 10. 落库：字段不能丢 ──');
{
  const store = require('../lib/store');
  store.run(store.DEFAULT_ID, () => {
    const { clue } = store.mergeClue({
      dim: 'routine', kind: 'inference', title: '截止在拿睡眠垫付',
      detail: '明天要交 + 三点睡 + 头疼', confidence: 0.9,
      reasoning: '三条线是同一条链', evidence: '明天要交调研报告',
      keyword: '明天要交 × 三点才睡 × 头疼',
      depth: 2, via: 'overdraft',
      parents: ['把这份产出当工程项目做'], pastWords: ['头疼'], next: '先把睡点按回 1 点前', source: 'chain'
    });
    eq('depth 落库', clue.depth, 2);
    eq('via 落库', clue.via, 'overdraft');
    eq('next 落库', clue.next, '先把睡点按回 1 点前');
    ok('pastWords 落库', Array.isArray(clue.pastWords) && clue.pastWords[0] === '头疼');
    ok('parents 落库', Array.isArray(clue.parents) && clue.parents.length === 1);

    const rsn = store.addReasoning({
      text: '明天要交调研报告', engine: 'local',
      keywords: [{ word: '调研报告', type: 'artifact' }],
      branches: [], cross: [],
      deep: [{
        words: ['明天要交', '三点才睡', '头疼'], title: '截止在拿睡眠垫付',
        detail: '同一条链', dim: 'routine', confidence: 0.9,
        logic: '三条线合流', next: '先睡', depth: 2, parents: [], past: []
      }]
    });
    ok('推理快照带 deep', Array.isArray(rsn.deep) && rsn.deep.length === 1, rsn.deep);
    eq('快照里保留几跳', rsn.deep[0].depth, 2);
    eq('快照里保留下一步', rsn.deep[0].next, '先睡');
  });
}

console.log('\n' + '─'.repeat(46));
console.log(fail ? '✗ 推理链：' + pass + ' 过 / ' + fail + ' 挂' : '✓ 推理链：' + pass + ' 项全部通过');

try { fs.rmSync(TMP_DATA, { recursive: true, force: true }); } catch (_) { }
process.exit(fail ? 1 : 0);

'use strict';
/**
 * 改口的单元测试（同维度 · 同话题 · 取值相反）
 *  — 什么算"改口"，什么只是"说了别的"
 *  — 说出来的是哪一句，问的是哪个问题
 *  — 旧账怎么标、新账怎么落、拆歪的那条怎么摘
 * 跑在临时目录里（SHERLOT_DATA），不碰真档案
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-conflict-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;

const store = require('../lib/store');
const conflict = require('../lib/conflict');
const offline = require('../lib/offline');
const prompts = require('../lib/prompts');
const reason = require('../lib/reason');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', JSON.stringify(got) === JSON.stringify(want), { got, want });
}

const NOW = new Date('2026-11-26T20:10:00+08:00');
const clue = (id, dim, title, confidence) => ({
  id, dim, kind: 'fact', title, detail: '', confidence: confidence == null ? 0.85 : confidence,
  evidence: [], hits: 1, at: '2026-11-01T10:00:00.000Z'
});
const state = (clues) => ({
  clues: clues || [], messages: [], probes: [], pending: null,
  reminders: [], moods: [], insight: { mood: '', summary: '' }
});

console.log('\n【一】同一话题、取值互斥，才算改口');

const deg = state([clue('c1', 'identity', '本科在读', 0.9)]);
const h1 = conflict.detect('我今年研一了', deg, NOW);
ok('本科 → 研一：认出来了', !!h1);
eq('认的是学历那个话题', h1 && h1.slot, 'degree');
eq('旧账报的是本科那条', h1 && h1.old.title, '本科在读');
eq('新取值是研究生', h1 && h1.now.title, '研究生在读');

const h1b = conflict.detect('我不是本科生，我读研一了', deg, NOW);
eq('"不是本科，是研一"：被否定的那半句不算', h1b && h1b.now.title, '研究生在读');

ok('同值不报：说"我大二"仍是本科', conflict.detect('我今年大二', deg, NOW) === null);
ok('换个话题不报：说"我搬到北京了"跟学历无关', conflict.detect('我搬到北京了', deg, NOW) === null);

const slp = state([clue('c2', 'routine', '熬夜', 0.8)]);
const h2 = conflict.detect('我最近不熬夜了，十一点就睡', slp, NOW);
eq('熬夜 → 十一点就睡：先认"不熬夜"这半句', h2 && h2.now.key, 'early');
ok('说"我还是两点才睡"不报（跟旧账一样）', conflict.detect('我还是两点才睡', slp, NOW) === null);

const city = state([clue('c3', 'location', '活动半径在上海', 0.85)]);
const h3 = conflict.detect('我搬到北京了', city, NOW);
eq('上海 → 北京：认常驻地', h3 && h3.now.title, '常驻地：北京');
ok('出差不算搬家', conflict.detect('我下周去北京开会', city, NOW) === null);
ok('还在上海就不报', conflict.detect('我在上海读书', city, NOW) === null);

const spicy = state([clue('c4', 'interest', '明确不吃辣', 0.8)]);
eq('不吃辣 → 能吃辣', (conflict.detect('我现在能吃辣了', spicy, NOW) || {}).slot, 'spicy');
ok('"我不太吃辣"跟旧账一样，不报', conflict.detect('我不太吃辣', spicy, NOW) === null);

const stack = state([clue('c5', 'skill', '主力 C/C++', 0.85)]);
eq('C/C++ → Python', (conflict.detect('我现在主要用 Python', stack, NOW) || {}).slot, 'stack');
ok('同一门语言不报', conflict.detect('我主力还是 C++', stack, NOW) === null);

const sweet = state([clue('c6', 'interest', '甜食偏好', 0.8)]);
eq('喜欢甜 → 戒糖', (conflict.detect('我最近戒糖了', sweet, NOW) || {}).slot, 'sweet');

console.log('\n【二】不是改口的话，一句都不提');

const any = state([clue('c7', 'identity', '本科在读', 0.9), clue('c8', 'routine', '熬夜', 0.8)]);
for (const t of ['今天好热啊', '和室友吵架了', '哈哈哈', '我吃了蛋糕', '我在图书馆', '论文写不下去了']) {
  ok('闲聊不算改口：' + t, conflict.detect(t, any, NOW) === null);
}
ok('问句不报（"我是本科生吗"）', conflict.detect('我现在是研究生吗？', any, NOW) === null);
ok('假设不报（"如果我是研究生"）', conflict.detect('如果我是研究生呢', any, NOW) === null);
ok('转述不报（"听说研究生很累"）', conflict.detect('听说研究生很累', any, NOW) === null);
ok('说的是别人不报（"我室友不吃辣"）',
  conflict.detect('我室友不吃辣', state([clue('c11', 'interest', '能吃辣', 0.8)]), NOW) === null);
ok('说的是别人不报（"他最近搬到北京了"）',
  conflict.detect('他最近搬到北京了', state([clue('c12', 'location', '活动半径在上海', 0.8)]), NOW) === null);
ok('说的是别人不报（"我妈说我太熬夜了"）',
  conflict.detect('我妈说我太熬夜了', state([clue('c13', 'routine', '作息偏早', 0.8)]), NOW) === null);
ok('空档案不报', conflict.detect('我今年研一了', state([]), NOW) === null);
ok('太虚的旧账不报（置信度 0.4）',
  conflict.detect('我今年研一了', state([clue('c9', 'identity', '可能是学生', 0.4)]), NOW) === null);
ok('已被改口过的旧账不再触发',
  conflict.detect('我今年研一了', state([Object.assign(clue('c10', 'identity', '本科在读', 0.9), { supersededAt: '2026-11-20T10:00:00.000Z' })]), NOW) === null);

console.log('\n【三】说出来的是哪一句');

ok('开头就是"这跟你之前不一样"', /^这跟你之前不一样：/.test(h1.line), h1.line);
ok('把旧的说法念出来', /本科在读/.test(h1.line), h1.line);
ok('把新的说法念出来', /研究生在读/.test(h1.line), h1.line);
ok('问一句"哪个算"，且是问号结尾', /[?？]$/.test(h1.line), h1.line);
ok('问的是"是不是我记错了"，不是把决定推给他', /记岔了|记错了/.test(h1.line), h1.line);
ok('搬家那题问得更贴（是不是搬了家）', /搬了家/.test(h3.line), h3.line);
ok('作息那题问得也贴（是不是作息变了）', /作息变了/.test(h2.line), h2.line);

console.log('\n【四】改账：旧的不删，标成被改口');

const input = conflict.clueFor(h1, '我今年研一了');
eq('新线索带 replaces，指向旧那条', input.replaces, 'c1');
eq('新线索记着话题与取值', [input.slot, input.value], ['degree', 'master']);
eq('新线索是事实，不是推断', input.kind, 'fact');
ok('新线索带原话', /研一/.test(input.evidence), input.evidence);
ok('新线索的 detail 说明改自哪条', /本科在读/.test(input.detail), input.detail);

const a = store.mergeClue({ dim: 'identity', title: '本科在读', confidence: 0.9, source: 'chat' });
const b = store.mergeClue({ dim: 'routine', title: '熬夜', confidence: 0.8, source: 'chat' });
const hit = conflict.detect('我今年研一了', store.get(), NOW);
const merged = store.mergeClue(Object.assign({ source: 'chat' }, conflict.clueFor(hit, '我今年研一了')));
const clues = store.get().clues;
const oldOne = clues.find(c => c.id === a.clue.id);
const newOne = clues.find(c => c.id === merged.clue.id);
ok('旧的那条还在（不删，留着当证据）', !!oldOne);
ok('旧的那条被标成被改口', !!oldOne.supersededAt);
eq('旧的那条指认被谁改的', oldOne.supersededBy, merged.clue.id);
eq('旧的那条记着改成了什么', oldOne.supersededValue, '研究生在读');
eq('新的那条记着从哪条改来', newOne.replaces, a.clue.id);
ok('新的那条比分低的那条硬', (newOne.confidence || 0) >= 0.8, newOne.confidence);
ok('别的维度一点没动', !clues.find(c => c.id === b.clue.id).supersededAt);
eq('还作数的只剩新的那条（同维度）',
  conflict.live(clues).filter(c => c.dim === 'identity').map(c => c.title), ['研究生在读']);

// 同一话题被记过好几遍：一起标掉，不能只改一条、留一条旧的继续说话
const s2 = state([
  clue('m1', 'identity', '本科在读', 0.9),
  clue('m2', 'identity', '工科低年级本科生', 0.7)
]);
const h2b = conflict.detect('我今年研一了', s2, NOW);
eq('多条旧账：报最硬的那条', h2b.old.id, 'm1');
eq('多条旧账：一起改', (conflict.clueFor(h2b, '').supersedes || []).sort(), ['m1', 'm2']);

// 绕一圈又说回老样子：被改口掉、取值正好等于新说法的那条要重新算数
const back = state([
  clue('r1', 'routine', '夜型作息', 0.8),
  Object.assign(clue('r2', 'routine', '作息偏早（23 点前睡）', 0.86), {})
]);
back.clues[0].supersededAt = '2026-11-20T10:00:00.000Z';
const hBack = conflict.detect('我还是两点才睡', back, NOW);
eq('改回去：认的是现在这条早睡', hBack && hBack.old.id, 'r2');
eq('改回去：把原先那条晚睡重新算数', (conflict.clueFor(hBack, '').revives || []), ['r1']);

console.log('\n【五】同一句里被拆歪的那条要摘掉');

const pruned = conflict.pruneTurnClues(h2, [
  { dim: 'routine', title: '作息偏晚', confidence: 0.6 },
  { dim: 'routine', title: '任务驱动型日程', confidence: 0.5 },
  { dim: 'identity', title: '在校学生', confidence: 0.6 }
]);
eq('拆歪的"作息偏晚"摘掉，同维度的其他结论留着',
  pruned.map(c => c.title), ['任务驱动型日程', '在校学生']);

console.log('\n【六】改口之后，旧账不再拿来推断和播报');

ok('readKnown 不再看到旧的',
  reason.readKnown({ clues: [{ dim: 'identity', title: '本科在读', confidence: 0.9, supersededAt: '2026-11-20T00:00:00Z' }] }).student === false);
const digest = prompts.profileDigest({
  clues: [
    { dim: 'identity', kind: 'fact', title: '本科在读', confidence: 0.9, supersededAt: '2026-11-20T00:00:00Z' },
    { dim: 'identity', kind: 'fact', title: '研究生在读', confidence: 0.86 }
  ]
});
ok('提示词里只有新的那条', /研究生在读/.test(digest) && !/本科在读/.test(digest), digest);

console.log('\n【七】整句话说出来的样子（本地引擎）');

const conv = () => state([clue('k1', 'identity', '本科在读', 0.9)]);
const r1 = offline.respond('我今年研一了', conv(), { now: NOW });
ok('回复里说了"这跟你之前不一样"', /这跟你之前不一样/.test(r1.text), r1.text);
ok('改口时不再补一句"记下了"', !/记下了/.test(r1.text), r1.text);
ok('改口时不再挂别的追问', !r1.reasoning.probe, r1.reasoning.probe);
eq('回复里只问一遍（不叠第二个问句）', (r1.text.match(/[?？]/g) || []).length, 1);

const r2 = offline.respond('我今年研一了', conv(), { now: NOW, eph: true });
ok('旁路里不摆改口（本子合着就不算）', !/这跟你之前不一样/.test(r2.text), r2.text);
eq('旁路里不写线索', (r2.clues || []).filter(c => c.replaces).length, 0);

const r3 = offline.respond('我搬到北京了，明天九点开会', state([clue('k2', 'location', '活动半径在上海', 0.85)]), { now: NOW });
ok('既搬家又有日程：两件事都不丢',
  /这跟你之前不一样/.test(r3.text) && (r3.reminders || []).length === 1, { t: r3.text, n: (r3.reminders || []).length });

const r4 = offline.respond('我最近改成十一点就睡了', state([clue('k3', 'routine', '夜型作息', 0.8)]), { now: NOW });
ok('作息改口不会被当日程（"十一点"是睡点，不是钟点）',
  /这跟你之前不一样/.test(r4.text) && (r4.reminders || []).length === 0, { t: r4.text, n: (r4.reminders || []).length });
ok('作息改口时也不再追问"几点"', !/几点/.test(r4.text), r4.text);

const r5 = offline.respond('十一点提醒我睡觉', state([clue('k4', 'routine', '夜型作息', 0.8)]), { now: NOW });
ok('明说要提醒就照记，不被作息那条挡掉', (r5.reminders || []).length === 1, (r5.reminders || []).length);

console.log('\n【八】问答两侧不打架（改口以后再看档案）');

const seed = store.mergeClue({ dim: 'identity', title: '本科在读', confidence: 0.9, source: 'chat' });
const rr = offline.respond('我今年研一了', store.get(), { now: NOW });
for (const c of rr.clues) store.mergeClue(Object.assign({ source: 'chat' }, c));
ok('旧账已标', !!store.get().clues.find(c => c.id === seed.clue.id).supersededAt);
const known = reason.readKnown(store.get());
ok('再算"已知"时，学历不再停在本科', !/本科/.test(JSON.stringify(known)), known);

console.log('\n【九】否定不能听反（"我不喜欢吃辣"不是"能吃辣"）');

/*
 * 这是一次真实翻车的原样复现：档案记着"不吃辣"，
 * 他说"可是我不喜欢吃辣"，它回"这跟你之前不一样……你刚说的是「能吃辣」"，
 * 然后把"能吃辣"写进档案；下一句"我没说自己能吃辣啊"又原样念一遍。
 * 病根是判断否定时只看"吃辣"前面 5 个字、且要求否定词紧贴结尾。
 */
const spicyNo = state([clue('n1', 'interest', '明确不吃辣', 0.9)]);
ok('"我不喜欢吃辣"跟旧账同向，不报（这次翻车的那句）',
  conflict.detect('可是我不喜欢吃辣', spicyNo, NOW) === null);
ok('"我不太能吃辣"同向，不报', conflict.detect('我不太能吃辣', spicyNo, NOW) === null);
ok('"我不能吃辣"同向，不报', conflict.detect('我不能吃辣', spicyNo, NOW) === null);
ok('"我讨厌吃辣"同向，不报', conflict.detect('我讨厌吃辣', spicyNo, NOW) === null);
ok('"我没说自己能吃辣啊"是澄清，不是改口',
  conflict.detect('我没说自己能吃辣啊', spicyNo, NOW) === null);
ok('"我什么时候说我能吃辣了"是在反问，不算改口',
  conflict.detect('我什么时候说我能吃辣了', spicyNo, NOW) === null);
ok('"我吃辣不太行"不读成能吃辣',
  conflict.detect('我吃辣不太行', spicyNo, NOW) === null);

const spicyYes = state([clue('n2', 'interest', '能吃辣', 0.9)]);
eq('"我不喜欢吃辣"对"能吃辣"是真改口',
  ((conflict.detect('可是我不喜欢吃辣', spicyYes, NOW) || {}).now || {}).key, 'no');
ok('转折之后算数："我不饿但是能吃辣"',
  (conflict.detect('我不饿但是能吃辣', spicyNo, NOW) || {}).now.key === 'yes');
ok('"今天不想吃饭只想吃辣"不硬判（宁可不说）',
  conflict.detect('我今天不想吃饭只想吃辣', spicyNo, NOW) === null);

ok('标题里带"能吃辣"的否认卡（"否认能吃辣"）不会被读成能吃辣',
  conflict.detect('我现在能吃辣了', state([clue('n3', 'interest', '否认能吃辣', 0.9)]), NOW) === null);

const sleepLate = state([clue('n4', 'routine', '作息偏晚（凌晨才睡）', 0.9)]);
eq('"我最近不怎么熬夜了"是早睡',
  (conflict.detect('我最近不怎么熬夜了', sleepLate, NOW) || {}).now.key, 'early');
ok('"我不怎么熬夜"（同上，只是没带"了"）也是早睡',
  (conflict.detect('我不怎么熬夜', sleepLate, NOW) || {}).now.key === 'early');

const coffeeYes = state([clue('n5', 'interest', '咖啡因刚需', 0.9)]);
eq('"我不太喜欢喝咖啡"读成不喝咖啡',
  (conflict.detect('我不太喜欢喝咖啡', coffeeYes, NOW) || {}).now.key, 'no');

// 同一句改口刚问过，别在十分钟内拿同一句再堵他一次
const asked = state([
  clue('n6', 'interest', '不吃辣', 0.9),
  Object.assign(clue('n7', 'interest', '能吃辣', 0.9),
    { slot: 'spicy', value: 'yes', replaces: 'n6', at: new Date(NOW.getTime() - 60 * 1000).toISOString() })
]);
ok('刚问过的同一个改口，不重复念',
  conflict.detect('我现在能吃辣了', asked, NOW) === null);
const stale = JSON.parse(JSON.stringify(asked));
stale.clues[1].at = new Date(NOW.getTime() - 60 * 60 * 1000).toISOString();
ok('隔了一小时说的，照常算改口',
  !!conflict.detect('我现在能吃辣了', stale, NOW));

console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 项通过，' + fail + ' 项失败\n');

fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);

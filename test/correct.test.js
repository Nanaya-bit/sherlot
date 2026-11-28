'use strict';
/**
 * 纠正
 *
 * 盯的是这个真问题：
 *   「不是明天，是后天」——以前 parseWhen 只看见"明天"，照着落一条新日程；
 *   「取消明天的会」——被闸门当成否定句丢掉，原来那条一动不动；
 *   「我不在上海」——档案里那条推断留着，下一轮还拿它推。
 * 他明明纠正了一次，界面上却一条都没改对。
 *
 * 现在的规矩：
 *   1. 认得出"这是在纠正"，而不是"又交代了一件新事"；
 *   2. 找得到改的是哪一条（按事项、按日子、只有一条时就是它）；
 *   3. 只改那一条：日子变了钟点留着，钟点变了日子留着；
 *   4. 撤掉就真撤掉；对不上就不动，别拿唯一那条顶包；
 *   5. 画像否定（"我不是学生""我不在上海"）划掉那条线索，给了新的就换掉。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-correct-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;

const store = require('../lib/store');
const agenda = require('../lib/agenda');
const offline = require('../lib/offline');
const correct = require('../lib/correct');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}
const ymd = d => {
  const x = new Date(d);
  return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
};
const hm = d => {
  const x = new Date(d);
  return String(x.getHours()).padStart(2, '0') + ':' + String(x.getMinutes()).padStart(2, '0');
};

// 2026-11-23 周一 早上八点
const NOW = new Date('2026-11-23T08:00:00+08:00');

function rem(id, title, due, extra) {
  return Object.assign({ id, title, dueAt: new Date(due).toISOString(), done: false, leadMinutes: null }, extra || {});
}

const BASE = () => ({
  reminders: [
    rem('r1', '交报告', '2026-11-24T09:00:00+08:00'),
    rem('r2', '开会', '2026-11-25T15:00:00+08:00')
  ],
  clues: [
    { id: 'c1', dim: 'location', kind: 'fact', title: '常驻上海', detail: '地标指向' },
    { id: 'c2', dim: 'identity', kind: 'inference', title: '同济大学在读', detail: '提到同济' }
  ]
});

/* ------------------------------------------------------------------ */
console.log('\n① 认得出"这是在纠正"');
/* ------------------------------------------------------------------ */

['不是明天，是后天', '我说错了，是下周三下午三点', '改到周五', '取消明天的会',
  '明天不用交报告', '记错了', '不对，是十点', '别提醒我了', '我不是学生', '我不在上海'
].forEach(t => ok('「' + t + '」算纠正', correct.isCorrection(t)));

['明天要交报告', '我明天九点开会', '今天好累', '帮我写一份报告', '我每天八点跑步',
  '昨晚三点才睡', '不是明天就是后天', '你说对不对'
].forEach(t => ok('「' + t + '」不算', !correct.isCorrection(t)));

ok('"不是明天就是后天"是他自己也没定，不当纠正', !correct.isCorrection('不是明天就是后天'));
ok('求确认不算纠正', !correct.isCorrection('这样对不对？'));

/* ------------------------------------------------------------------ */
console.log('\n② 找得到改的是哪一条');
/* ------------------------------------------------------------------ */

{
  const f = correct.splitFix('不是明天，是后天');
  eq('拆出错的半句', f.old, '明天');
  eq('拆出对的半句', f.neu, '后天');
  const f2 = correct.splitFix('改到周五');
  eq('"改到"前没有旧信息', f2.old, '');
  eq('"改到"后是新时间', f2.neu, '周五');

  const st = BASE();
  const p = correct.plan('不是明天，是后天', st, NOW);
  ok('认出是改日程', p && p.kind === 'schedule', p && p.line);
  eq('改的是明天那条（交报告）', p.acts[0].id, 'r1');
  eq('改到 11-25', ymd(p.acts[0].patch.dueAt), '2026-11-25');
  eq('钟点还是 09:00', hm(p.acts[0].patch.dueAt), '09:00');
  ok('话说清了原来是哪条', /原来是/.test(p.line) && /交报告/.test(p.line), p.line);

  const p2 = correct.plan('不是周三，是周四', st, NOW);
  eq('按日子找到周三那场会', p2.acts[0].id, 'r2');
  eq('改到 11-26', ymd(p2.acts[0].patch.dueAt), '2026-11-26');
  eq('钟点还是 15:00', hm(p2.acts[0].patch.dueAt), '15:00');
}

/* ------------------------------------------------------------------ */
console.log('\n③ 只改该改的那一格');
/* ------------------------------------------------------------------ */

{
  const st = BASE();
  // 只给钟点时，"改哪一条"只能靠上下文；先把范围收到一条
  const one = { reminders: [st.reminders[0]], clues: [] };
  const p = correct.plan('不是九点，是十点', one, NOW);
  ok('只给钟点 → 认出了改哪条', !!p && p.acts[0] && p.acts[0].id === 'r1', p && p.line);
  eq('日子不动', ymd(p.acts[0].patch.dueAt), '2026-11-24');
  eq('钟点换成十点', hm(p.acts[0].patch.dueAt), '10:00');

  const p2 = correct.plan('不是交报告，是交论文', st, NOW);
  eq('改事项不动时间', p2.acts[0].id, 'r1');
  eq('标题换成新的', p2.acts[0].patch.title, '交论文');
  ok('没有顺手改时间', p2.acts[0].patch.dueAt === undefined);
  ok('话说清了换了什么', /交论文/.test(p2.line) && /交报告/.test(p2.line), p2.line);

  /*
   * 库里只剩一条，也不代表这句说的就是它。
   * 「组会改到周五」，手上只有"交房租"——按上去就把房租挪走了。
   */
  const lone = { reminders: [rem('r9', '交房租', '2026-12-02T14:00:00+08:00')], clues: [] };
  const p3 = correct.plan('组会改到周五', lone, NOW);
  ok('事项不沾边就不许动唯一那条', p3 && p3.kind === 'none' && !p3.acts.length, p3 && p3.line);
  ok('说清没有这条', /组会/.test(p3.line), p3.line);

  const mv0 = correct.plan('改成周五下午三点', lone, NOW);
  eq('没提事项的纯改期，还是认它', mv0.acts[0].id, 'r9');

  const same = correct.plan('交房租改到 12月2日下午两点', lone, NOW);
  ok('改到同一时刻 → 不空转', same && same.kind === 'schedule' && !same.acts.length && /已经是/.test(same.line), same && same.line);

  /*
   * 挪日程挪空了，绝不能转头去划画像。
   * 「组会改到周五」曾把线索"在科研团队里"划掉——就因为"组会"沾着科研两个字。
   */
  const withClue = {
    reminders: [rem('r9', '交房租', '2026-12-02T14:00:00+08:00')],
    clues: [{ id: 'c7', dim: 'identity', kind: 'inference', title: '在科研团队里', detail: '提到组会' }]
  };
  const p4 = correct.plan('组会改到周五', withClue, NOW);
  ok('日程没找到，也不去动画像', p4 && p4.kind === 'none' && !(p4.acts || []).length, p4 && p4.line);

  const p5 = correct.plan('我下周不在上海', {
    reminders: [], clues: [{ id: 'c1', dim: 'location', kind: 'fact', title: '常驻上海' }]
  }, NOW);
  ok('"我下周不在上海"仍是画像否定', p5 && p5.kind === 'clue', p5 && p5.line);
}

/* ------------------------------------------------------------------ */
console.log('\n④ 撤掉');
/* ------------------------------------------------------------------ */

{
  const st = BASE();
  const p = correct.plan('取消明天的会', st, NOW);
  eq('取消"会"→撤开会那条', p.acts[0].id, 'r2');
  ok('日期写清楚，撤错了他一眼能看见', /11\/25/.test(p.line), p.line);

  const only = { reminders: [st.reminders[0]], clues: [] };
  const p0 = correct.plan('取消明天的会', only, NOW);
  ok('那天没有"会"，就别拿唯一那条顶包', p0 && p0.kind === 'none', p0 && p0.line);
  ok('说清那天挂着什么', /交报告/.test(p0.line), p0.line);

  const p2 = correct.plan('明天不用交报告', st, NOW);
  eq('事项对得上就真撤', p2.acts[0].op, 'delete');
  eq('撤的是交报告', p2.acts[0].id, 'r1');

  const p3 = correct.plan('取消明天那个', st, NOW);
  eq('只说了"那个"就按日子撤', p3.acts[0].id, 'r1');

  const p4 = correct.plan('我明天不去开会', st, NOW);
  ok('"不去开会"日子对不上，不当成撤', p4 && p4.kind === 'none' && !p4.acts.length, p4 && p4.line);
  ok('说清那场会在哪天', /11\/25/.test(p4.line), p4.line);

  const p5 = correct.plan('明天的会不用了', st, NOW);
  ok('"明天"没有会 → 先不动', p5 && p5.kind === 'none' && !p5.acts.length, p5 && p5.line);

  const p6 = correct.plan('明天不用上班', st, NOW);
  ok('"不用上班"不是取消哪条日程', p6 === null, p6 && p6.line);
}

/* ------------------------------------------------------------------ */
console.log('\n⑤ 画像：否定一条推断');
/* ------------------------------------------------------------------ */

{
  const st = BASE();
  const p = correct.plan('我不在上海', st, NOW);
  eq('划掉那条位置线索', p.acts[0].op, 'forget');
  eq('划掉的是常驻上海', p.acts[0].id, 'c1');
  ok('不动别的线索', p.acts.length === 1);
  ok('话说清了划掉哪条', /常驻上海/.test(p.line), p.line);

  const p2 = correct.plan('我不是学生', st, NOW);
  eq('"不是学生"划掉在读那条', p2.acts[0].id, 'c2');

  const p3 = correct.plan('不是同济，是复旦', st, NOW);
  eq('旧的那条删掉', p3.acts[0].op, 'forget');
  eq('同时记下新的', p3.acts[1].op, 'relearn');
  eq('新线索用旧线索的栏目', p3.acts[1].dim, 'identity');
  eq('新线索是这个', p3.acts[1].title, '复旦');

  const p4 = correct.plan('我不喜欢香菜', st, NOW);
  ok('新偏好不乱删旧线索', p4 && p4.kind === 'none' && !p4.acts.length, p4 && p4.line);

  const p5 = correct.plan('我不在上海', { reminders: [], clues: [] }, NOW);
  ok('档案里没这条：也不把它记成新线索', p5 && p5.kind === 'none' && !p5.acts.length, p5 && p5.line);
}

/* ------------------------------------------------------------------ */
console.log('\n⑥ 挂起的那条被纠正（"不是明天，是后天"）');
/* ------------------------------------------------------------------ */

{
  const ask = offline.clockAsk('明天交报告', NOW);
  ok('先问几点', ask && ask.need === 'clock', ask && ask.question);
  const r = offline.resolvePending(Object.assign({ askedAt: NOW.toISOString() }, ask), '不是明天，是后天', NOW);
  ok('不落库，接着问几点', r && r.reask, r && r.line);
  eq('挂起那条挪到后天', ymd(r.reask.dueAt), '2026-11-25');
  ok('没有把"明天"当成新答案', /后天/.test(r.line) || ymd(r.reask.dueAt) === '2026-11-25');
  ok('问句里说的也是后天', /后天/.test(r.line), r.line);

  const r2 = offline.resolvePending(Object.assign({ askedAt: NOW.toISOString() }, r.reask), '下午三点', NOW);
  ok('补完落库', r2 && r2.reminder, r2 && r2.line);
  eq('落在后天 15:00', ymd(r2.reminder.dueAt) + ' ' + hm(r2.reminder.dueAt), '2026-11-25 15:00');
  eq('标题还是原来的事', r2.reminder.title, '交报告');

  const pend = {
    need: 'clock', title: '开会', dueAt: '2026-11-24T09:00:00+08:00',
    day: '明天', part: '', askedAt: NOW.toISOString()
  };
  const r3 = offline.resolvePending(pend, '不是九点，是十点', NOW);
  ok('纠点也能补完', r3 && r3.reminder, r3 && r3.line);
  eq('还是那天', ymd(r3.reminder.dueAt), '2026-11-24');
  eq('点换成十点', hm(r3.reminder.dueAt), '10:00');

  // 连"哪一段"都说错了：不是下周，是下个月
  const askWeek = offline.clockAsk('下周交房租', NOW);
  const pWeek = Object.assign({ askedAt: NOW.toISOString() }, askWeek);
  const rw = offline.resolvePending(pWeek, '不是下周，是下个月', NOW);
  ok('段落被纠正后接着问日子', rw && rw.reask && rw.reask.need === 'day', rw && rw.line);
  eq('挂起的是下个月', rw.reask.span && rw.reask.span.label, '下个月');
  ok('话说清改成了下个月', /改成下个月/.test(rw.line), rw.line);
  const rw2 = offline.resolvePending(Object.assign({ askedAt: NOW.toISOString() }, rw.reask), '3号下午三点', NOW);
  ok('再给日子就落库', rw2 && rw2.reminder, rw2 && rw2.line);
  eq('落在 12-03 15:00', ymd(rw2.reminder.dueAt) + ' ' + hm(rw2.reminder.dueAt), '2026-12-03 15:00');
}

/* ------------------------------------------------------------------ */
console.log('\n⑦ 两件事被搞混了：别把这句话里的点按到挂起那条头上');
/* ------------------------------------------------------------------ */

{
  /*
   * 现场（真事）：AI 问"今晚几点开始玩"，他答"行，高程期末考定在1月7日周四零点"，
   * 紧接着纠正"不对啊，我说的是今晚0点开始玩游戏，不是高程考0点"。
   * 以前这句走"转折句"那条路：拆出来的 neu 整段被当成新答案，
   * 0 点就按到了挂起那条（高程期末考）头上，标题还换成了残句
   * "我说的是开始玩游戏"，日历上凭空多一条、高程的时间也变了。
   * 他是在说我把他两件事搞混了，不是在给高程定 0 点。
   */
  const high = {
    need: 'clock', title: '高程期末考', src: '高程期末考在1月7号',
    dueAt: '2027-01-06T16:00:00.000Z', day: '1月7日', part: '',
    askedAt: NOW.toISOString()
  };

  const mixed = offline.resolvePending(high, '不对啊，我说的是今晚0点开始玩游戏，不是高程考0点', NOW);
  ok('不认这条：挂起让开，别拿它当答案', mixed && mixed.dropPending === true, JSON.stringify(mixed && Object.keys(mixed)));
  ok('没有替高程记一条 0 点的日程', !(mixed && mixed.reminder), mixed && mixed.reminder && mixed.reminder.title);
  ok('也没有把标题换成残句', !(mixed && mixed.reask && /我说的是/.test(mixed.reask.title)),
    mixed && mixed.reask && mixed.reask.title);
  ok('给一句人话收住（不掉进通用理解被拆成两条日程）', mixed && /两件事/.test(mixed.line || ''), mixed && mixed.line);

  /*
   * 纠正那一层也不能接管：句子里带了个钟点，以前就把日历上所有日程摊出来
   * 问"你要动哪一条"（现场截图里那句"挂着好几条，我不替你猜"就是这么来的）。
   * 他说的事一件都不沾清单，就不该问。
   */
  const shelf = {
    reminders: [
      { id: 'r1', title: '练习画画', dueAt: '2026-11-24T12:00:00.000Z' },
      { id: 'r2', title: '去参加社团活动', dueAt: '2026-11-25T07:00:00.000Z' },
      { id: 'r3', title: '充饭卡', dueAt: '2026-11-26T12:00:00.000Z' }
    ],
    clues: []
  };
  const cp = correct.plan('不对啊，我说的是今晚0点开始玩游戏，不是高程考0点', shelf, NOW);
  ok('不摊"你要动哪一条"（清单里没有他说的事）',
    !(cp && cp.pending && cp.pending.need === 'which'), cp && cp.pending && cp.pending.need);
  ok('改期的句子照旧点名到条（这条守卫不能把真改期挡住）',
    !!correct.plan('把高程改到1月7号全天', { reminders: [{ id: 'r9', title: '高程期末考', dueAt: '2027-01-06T16:00:00.000Z', vague: true }], clues: [] }, NOW),
    'plan 给了 null');

  // "高程的时间还是改成…"以前洗成"高程时间是"，跟"高程期末考"只沾 0.14，认不出是哪条
  eq('"高程的时间还是"洗得出事项名', correct.residual('高程的时间还是'), '高程');

  const mixed2 = offline.resolvePending(high, '不是高程考，是今晚0点开始玩游戏', NOW);
  ok('换个说法也认得出是两件事', mixed2 && mixed2.dropPending === true,
    JSON.stringify(mixed2 && Object.keys(mixed2)));

  // 不带"不是"、只是答了另一件事：也不能拿 0 点去填这条
  const plain = offline.resolvePending(high, '今晚0点开始玩游戏', NOW);
  ok('只是答了另一件事，也不往高程上按时间', !(plain && plain.reminder),
    plain && plain.reminder && plain.reminder.title);

  // 真·改口不能被这条新规矩误伤
  const rep = {
    need: 'clock', title: '交报告', src: '后天交报告',
    dueAt: '2026-11-25T09:00:00+08:00', day: '后天', part: '',
    askedAt: NOW.toISOString()
  };
  const r1 = offline.resolvePending(rep, '不是明天，是后天', NOW);
  ok('纯改日子照旧（"不是明天，是后天"还在改同一条）',
    r1 && (r1.reask || r1.reminder) && !r1.dropPending, r1 && r1.line);
  const r2 = offline.resolvePending(rep, '不是交报告，是交论文', NOW);
  ok('纯改名（新说法里没有时间）不会被当成另一件事',
    !(r2 && r2.dropPending), r2 && JSON.stringify(Object.keys(r2)));
}

/* ------------------------------------------------------------------ */
console.log('\n⑧ 好几条对得上：先问，别猜；点名了就办');
/* ------------------------------------------------------------------ */

{
  const st = BASE();
  const p = correct.plan('我说错了，是下周三下午三点', st, NOW);
  ok('两条都像 → 问一句', p && p.kind === 'schedule' && !p.acts.length, p && p.line);
  ok('把两条都摆出来', /交报告/.test(p.line) && /开会/.test(p.line), p.line);
  ok('挂起等他点名', !!p.pending && p.pending.need === 'which');
  ok('已经记下要改成的时间', !!p.pending.moveTo);

  const pick = correct.pickWhich(p.pending, '第二条');
  eq('"第二条"点的是开会', pick.id, 'r2');
  const pick2 = correct.pickWhich(p.pending, '交报告');
  eq('说事项名也认', pick2.id, 'r1');

  const done = offline.resolvePending(Object.assign({ askedAt: NOW.toISOString() }, p.pending), '第二条', NOW);
  ok('点名之后直接改，不再问一遍', done && done.act, done && done.line);
  eq('改的是开会', done.act.id, 'r2');
  eq('用他先前说的时间', ymd(done.act.patch.dueAt), '2026-12-02');
  eq('钟点也按他说的', hm(done.act.patch.dueAt), '15:00');

  const q = correct.plan('你推错了', st, NOW);
  ok('"推错了"没点名 → 摊开让他指', q && q.kind === 'clue' && q.pending && q.pending.need === 'which', q && q.line);
  const c = correct.pickWhich(q.pending, '第一条');
  eq('"第一条"点的是常驻上海', c.id, 'c1');

  /*
   * 挂着"哪一条"的时候，他可能不点了：
   *   "算了"            → 清单作废，别追着问；
   *   "我这周还有安排吗" → 他在问别的，清单要让路，不能拿"哪一条？"堵回去。
   */
  const w = Object.assign({ askedAt: NOW.toISOString() }, p.pending);
  const d1 = offline.resolvePending(w, '算了不用了', NOW);
  // 更早一层有"算了 = 这件事不记了"的通用出口，效果一样：清单不再追着问
  ok('"算了" → 清单不再追着问', d1 && !d1.reask, d1 && d1.line);

  const d2 = offline.resolvePending(w, '我这周还有安排吗', NOW);
  ok('改问别的 → 挂起让路', d2 && d2.dropPending === true && !d2.reask, d2 && JSON.stringify(d2));
  ok('只是插一句 → 清单还留着，回头"第一条"仍认', d2 && d2.keep === true);

  const d3 = offline.resolvePending(w, '随便吧', NOW);
  ok('既没点名也没问 → 再问一次', d3 && d3.reask && d3.reask.need === 'which', d3 && d3.line);
}

/* ------------------------------------------------------------------ */
console.log('\n⑨ 落到库里：删、改都对得上');
/* ------------------------------------------------------------------ */

{
  const a = store.addReminder({ title: '交报告', dueAt: '2026-11-24T09:00:00+08:00', leadMinutes: 30, leadAsked: true });
  const b = store.addReminder({ title: '开会', dueAt: '2026-11-25T15:00:00+08:00', leadMinutes: 0, leadAsked: true });
  const st = store.get();
  eq('先有两条', st.reminders.filter(r => !r.done).length, 2);

  const p = correct.plan('不是明天，是后天', st, NOW);
  eq('改的是交报告', p.acts[0].id, a.id);
  store.updateReminder(p.acts[0].id, p.acts[0].patch);
  const after = store.get().reminders.find(r => r.id === a.id);
  eq('落库后是 11-25', ymd(after.dueAt), '2026-11-25');
  eq('钟点没丢', hm(after.dueAt), '09:00');
  eq('提前量没动', after.leadMinutes, 30);

  const p2 = correct.plan('取消开会', st, NOW);
  eq('撤的是开会', p2.acts[0].id, b.id);
  store.removeReminder(p2.acts[0].id);
  eq('库里少了一条', store.get().reminders.filter(r => !r.done).length, 1);
  ok('剩下的还是交报告', store.get().reminders.every(r => r.id !== b.id));

  // 占位那条给出具体钟点：改完要转正（会响、会问提前量）
  const v = store.addReminder({
    title: '交房租', dueAt: '2026-11-26T00:00:00+08:00', vague: true,
    untilAt: '2026-11-26T23:59:59.999+08:00'
  }, { dedupe: false });
  const p3 = correct.plan('不是周四，是周五下午两点', store.get(), NOW);
  eq('占位那条被找到', p3.acts[0].id, v.id);
  const patch = p3.acts[0].patch;
  eq('转正：不再是占位', patch.vague, false);
  eq('落在周五 14:00', ymd(patch.dueAt) + ' ' + hm(patch.dueAt), '2026-11-27 14:00');
  ok('要重新问提前量', patch.leadAsked === false);
  store.updateReminder(v.id, patch);
  const rv = store.get().reminders.find(r => r.id === v.id);
  eq('落库后不响了会响', rv.vague, false);
  eq('提醒时间算得出来', typeof agenda.notifyAt(rv), 'number');
}

/* ------------------------------------------------------------------ */
console.log('\n⑩ 表述细节');
/* ------------------------------------------------------------------ */

{
  const st = BASE();
  const v = { id: 'v1', title: '交房租', dueAt: '2026-11-26T00:00:00+08:00', untilAt: '2026-11-26T23:59:59.999+08:00', vague: true, done: false };
  ok('占位那条说"全天、还没定几点"', /全天/.test(correct.whenText(v, NOW)) && /还没定几点/.test(correct.whenText(v, NOW)));
  ok('定好的那条说日子和钟点', /09:00/.test(correct.whenText(st.reminders[0], NOW)));

  const p = correct.plan('明天不用交报告！', st, NOW);
  ok('带感叹号也认', p && p.acts[0].op === 'delete', p && p.line);

  const p2 = correct.plan('那个提醒不对，删了吧', { reminders: [st.reminders[0]], clues: [] }, NOW);
  ok('"删了吧"也是撤', p2 && p2.acts[0] && p2.acts[0].op === 'delete', p2 && p2.line);
}

/* ------------------------------------------------------------------ */
console.log('\n⑪ 给"还没定几点"的那一格补时间');
/* ------------------------------------------------------------------ */

{
  const V = (id, title, d, until) => ({
    id, title, dueAt: new Date(d).toISOString(),
    untilAt: until ? new Date(until).toISOString() : null,
    vague: true, done: false, leadMinutes: null
  });
  // 12/2 周三 整天占着
  const one = { reminders: [V('v1', '交房租', '2026-12-02T00:00:00+08:00', '2026-12-02T23:59:59+08:00')], clues: [] };

  /*
   * 这条最要紧：挂起只记得住紧挨着的下一句。
   * 中间插一件别的事，挂起就断了；之后他单说"下午三点"，以前只回一句"记下了"，
   * 占位还挂在日历上，到点也不响。
   */
  const p = correct.settlePlan('下午三点', one, NOW);
  ok('单独一句时间，也找得到那一格占位', p && p.kind === 'schedule' && p.acts[0], p && p.line);
  eq('改的是那条占位', p.acts[0].id, 'v1');
  eq('落在同一天的 15:00', ymd(p.acts[0].patch.dueAt) + ' ' + hm(p.acts[0].patch.dueAt), '2026-12-02 15:00');
  ok('转正：不再是占位', p.acts[0].concrete === true);
  ok('话里说清了定在哪天几点', /12\/2/.test(p.line) && /15:00/.test(p.line), p.line);
  ok('不再说"还没定几点"', !/还没定几点/.test(p.line), p.line);

  const p2 = correct.settlePlan('三点', one, NOW);
  eq('只说"三点"按下午算', hm(p2.acts[0].patch.dueAt), '15:00');
  const p3 = correct.settlePlan('凌晨三点', one, NOW);
  eq('说了"凌晨"就真是凌晨', hm(p3.acts[0].patch.dueAt), '03:00');
  const p4 = correct.settlePlan('下午三点就行', one, NOW);
  ok('"就行"这种尾巴不当事项', p4 && p4.acts[0] && p4.acts[0].id === 'v1', p4 && p4.line);

  const p5 = correct.settlePlan('交房租下午三点', one, NOW);
  eq('点了名也认', p5.acts[0].id, 'v1');

  // 不像的新事，别往占位上按
  ok('"明天九点开会"是新日程', correct.settlePlan('明天九点开会', one, NOW) === null);
  ok('"下午三点开会"也是新日程', correct.settlePlan('下午三点开会', one, NOW) === null);
  ok('"提醒我下午三点喝水"也是', correct.settlePlan('提醒我下午三点喝水', one, NOW) === null);
  ok('日子落不进那一格就不认', correct.settlePlan('12月10号下午三点', one, NOW) === null);
  ok('问句不归这层', correct.settlePlan('我明天有安排吗', one, NOW) === null);
  ok('撤销不归这层', correct.settlePlan('取消交房租', one, NOW) === null);
  ok('没有占位就什么都不做', correct.settlePlan('下午三点', { reminders: [], clues: [] }, NOW) === null);

  // 整段占位收窄到某一天，点还留着
  const span = { reminders: [V('v3', '交实习报告', '2026-11-30T00:00:00+08:00', '2026-12-06T23:59:59+08:00')], clues: [] };
  const d1 = correct.settlePlan('下周三', span, NOW);
  eq('整段 → 收窄到周三', ymd(d1.acts[0].patch.dueAt), '2026-12-02');
  ok('还是占位，点还留着', d1.acts[0].concrete === false && /几点还留着/.test(d1.line), d1.line);
  const d2 = correct.settlePlan('12月3号上午十点', span, NOW);
  eq('日子和点一起给', ymd(d2.acts[0].patch.dueAt) + ' ' + hm(d2.acts[0].patch.dueAt), '2026-12-03 10:00');

  /*
   * 好几格都空着：别猜，摊开让他点。
   * 每格的日子不一样，所以点完之后要按"他点名的那一格"重算一次时间。
   */
  const many = {
    reminders: [
      V('v1', '交房租', '2026-12-02T00:00:00+08:00', '2026-12-02T23:59:59+08:00'),
      V('v2', '体检', '2026-11-30T00:00:00+08:00', '2026-11-30T23:59:59+08:00')
    ],
    clues: []
  };
  const m = correct.settlePlan('下午三点', many, NOW);
  ok('两格都空着 → 先问哪一件', m && !m.acts.length && m.pending && m.pending.need === 'which', m && m.line);
  ok('两件都摆出来了', /交房租/.test(m.line) && /体检/.test(m.line), m.line);
  ok('记着他刚说的那句时间', m.pending.clockText === '下午三点');

  const pick = correct.pickWhich(m.pending, '体检');
  eq('"体检"点的是第二条', pick.id, 'v2');
  const done = offline.resolvePending(Object.assign({ askedAt: NOW.toISOString() }, m.pending), '体检', NOW);
  ok('点名之后直接落地', done && done.act, done && done.line);
  eq('落在体检那一天', ymd(done.act.patch.dueAt) + ' ' + hm(done.act.patch.dueAt), '2026-11-30 15:00');
  eq('落地的是体检', done.act.id, 'v2');

  /*
   * 静默跟随（他答过"还没定"，我没再问）碰上有好几格都空着：
   * 他这句"下午三点"未必是给挂起的那一条——让位给下面那层去问，别猜。
   */
  const quietFollow = { need: 'clock', title: '交房租', quiet: true, dueAt: '2026-12-02T00:00:00+08:00', askedAt: NOW.toISOString() };
  const q1 = offline.resolvePending(quietFollow, '下午三点', NOW, many);
  ok('多格空着 → 跟随让位，不硬套挂起那条', q1 && q1.dropPending === true, q1 && JSON.stringify(q1));
  const q2 = offline.resolvePending(quietFollow, '下午三点', NOW, one);
  ok('只剩一格空着 → 跟随照样管用', q2 && !q2.dropPending, q2 && JSON.stringify(q2));
  const q3 = offline.resolvePending(quietFollow, '交房租下午三点', NOW, many);
  ok('点了名就不必再问', q3 && !q3.dropPending, q3 && JSON.stringify(q3));

  // 落库：转正之后要真会响
  const v = store.addReminder({
    title: '交房租', dueAt: '2026-12-02T00:00:00+08:00', vague: true,
    untilAt: '2026-12-02T23:59:59.999+08:00'
  }, { dedupe: false });
  const sp = correct.settlePlan('下午三点', { reminders: [v], clues: [] }, NOW);
  store.updateReminder(v.id, Object.assign({ vague: false, untilAt: null, leadAsked: false }, sp.acts[0].patch));
  const rv = store.get().reminders.find(r => r.id === v.id);
  eq('落库后不响了会响', rv.vague, false);
  eq('提醒时间算得出来', typeof agenda.notifyAt(rv), 'number');
}

/* ------------------------------------------------------------------ */
console.log('\n⑫ 改期时说"几天还没定"：日子改过去，钟点作废、先不响铃');
/* ------------------------------------------------------------------ */

function withTarget() {
  return {
    reminders: [{ id: 'r9', title: '交实习报告', dueAt: '2026-12-14T09:00:00+08:00', vague: false, leadMinutes: 30 }],
    clues: [], messages: []
  };
}

// 日子改了、钟点他明说没定：不能还按原来的九点响
const openPlan = correct.plan('交实习报告改到12月17号，但几点还没定', withTarget(), NOW);
const openAct = openPlan && openPlan.acts && openPlan.acts[0];
ok('认成"改这一条"', !!openAct && openAct.op === 'move' && openAct.id === 'r9');
eq('落在那一天', ymd(openAct.patch.dueAt), '2026-12-17');
ok('变成占位', openAct.patch.vague === true);
eq('占满当天', ymd(openAct.patch.untilAt), '2026-12-17');
eq('不再提前叫', openAct.patch.leadMinutes, null);
const head = openPlan.line.split('（原来是')[0];
ok('话里说清"还没定几点"', /还没定几点/.test(head) && !/09:00/.test(head), head);

// 落库之后真不响：没有通知时刻、也没有交付物
const op = store.addReminder(openAct.patch && {
  title: '交实习报告', dueAt: openAct.patch.dueAt, vague: true, untilAt: openAct.patch.untilAt
}, { dedupe: false });
eq('落库后是占位', op.vague, true);
eq('算不出提醒时刻', agenda.notifyAt(op), null);

// 他只改日子、没提钟点：原来那个点仍是他的意思
const keepClock = correct.plan('交实习报告改到12月17号', withTarget(), NOW);
const kc = keepClock.acts[0].patch;
ok('钟点留着', !kc.vague && /T01:00/.test(kc.dueAt), kc);

// 换成"一段"依旧整段占住
const seg = correct.plan('交实习报告改到三周后', withTarget(), NOW);
eq('整段占位', ymd(seg.acts[0].patch.dueAt) + '~' + ymd(seg.acts[0].patch.untilAt), '2026-12-14~2026-12-20');

/* ------------------------------------------------------------------ */
console.log('\n⑬ "不想说"是拒绝回答，不是"明天的会不去了"');
/* ------------------------------------------------------------------ */
{
  const live = withTarget();
  /* 明天（11/24 15:00）真有一条会：拒绝句不能把它撤掉 */
  live.reminders = [{ id: 'r10', title: '开会', dueAt: '2026-11-24T15:00:00+08:00', vague: false }];
  /*
   * 他刚被问了一句"从什么时候开始的"，先回"这个不想说"，又顺手说了件事。
   * agenda.NEGATE 里有「不想」，以前这句会被读成"明天三点那个会我不去了"——
   * 一句拒绝差点把真日程撤掉。
   */
  eq('拒绝 + 顺口说一件事：不当成撤日程',
    correct.plan('不想说，明天下午三点开会', live, NOW), null);
  eq('就一句"拒绝回答"：什么都不动', correct.plan('拒绝回答', live, NOW), null);
  eq('"保密"也一样', correct.plan('保密', live, NOW), null);
  // 真在撤销的照旧认
  const cancel = correct.plan('明天的会不去了', live, NOW);
  ok('真说"不去了"照样撤', cancel && cancel.acts[0] && cancel.acts[0].op === 'delete', cancel && cancel.line);
  const cancel2 = correct.plan('不想去开会了', live, NOW);
  ok('"不想去"也是撤', cancel2 && cancel2.acts[0] && cancel2.acts[0].op === 'delete', cancel2 && cancel2.line);
  // 拒绝和撤销同框：撤销那半句还得管用
  const both = correct.plan('不想说别的，明天的开会不去了', live, NOW);
  ok('拒绝 + 真撤销：撤销仍然算数', both && both.acts[0] && both.acts[0].op === 'delete', both && both.line);
}

/* ------------------------------------------------------------------ */
store.dispose();
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { }
console.log('\n' + (fail ? '✗' : '✓') + ' 纠正：' + pass + ' 项通过，' + fail + ' 项失败');
process.exit(fail ? 1 : 0);

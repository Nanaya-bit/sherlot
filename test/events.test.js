'use strict';
/**
 * 具体日程能不能进门、能不能标对天
 *
 *  — 「小测」「值日」「看医生」这类没有动词的具体事，也要认得
 *  — 多句里后一句没说日子时，日子要从前面接过来（不能记到今天）
 *  — 认下来之后，日历上的分类不能是一片"其他"的灰
 *
 * 不读盘、不写盘，纯函数对表。
 */
const agenda = require('../lib/agenda');
const offline = require('../lib/offline');
const kind = require('../lib/kind');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

const NOW = new Date('2026-11-25T19:08:00+08:00');
const ymd = d => { const x = new Date(d); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
const hm = d => { const x = new Date(d); return String(x.getHours()).padStart(2, '0') + ':' + String(x.getMinutes()).padStart(2, '0'); };

/* ------------------------------------------------------------------ */
console.log('\n── 1. 没有动词的具体事，也得进门 ──');
{
  const yes = [
    '明天下午小测',
    '明天上午十点小测',
    '周三值日',
    '明天下午家长会',
    '明天上午理发',
    '明天下午看医生',
    '明天下午三点打电话',
    '后天下班去打羽毛球',
    '明天上午接种疫苗',
    '周六上午搬家',
    '明天晚上八点健身',
    '周五下午听写'
  ];
  for (const t of yes) eq('要记：' + t, agenda.wantsReminder(t), true);
}

console.log('\n── 2. 该拦的还得拦 ──');
{
  const no = [
    '明天好累',
    '明天几点开会？',
    '昨天小测考砸了',
    '明天不用值日',
    '明天小测考了89分',
    '每天八点跑步',
    '今天微信上看到一篇文章',
    '明天要下雨',
    '明天你记得带伞吗'
  ];
  for (const t of no) eq('不记：' + t, agenda.wantsReminder(t), false);
}

/* ------------------------------------------------------------------ */
console.log('\n── 3. 只说得出哪一天：去问几点，而不是丢 ──');
{
  for (const t of ['明天下午小测', '明天值日', '明天下午家长会']) {
    const a = offline.clockAsk(t, NOW);
    ok('会追问几点：' + t, !!a && a.need === 'clock', a);
  }
  const a = offline.clockAsk('明天下午小测', NOW);
  eq('追问里带的是这件事' , a && a.title, '小测');
  eq('日子是明天', a && ymd(a.dueAt), '2026-11-26');
}

console.log('\n── 4. 有钟点的直接成一条，日期和时刻都对 ──');
{
  const one = offline.remindersOf('明天上午十点小测', NOW);
  eq('记了一条', one.length, 1);
  eq('标题只留事情', one[0] && one[0].title, '小测');
  eq('日子', one[0] && ymd(one[0].dueAt), '2026-11-26');
  eq('时刻', one[0] && hm(one[0].dueAt), '10:00');

  const phone = offline.remindersOf('今晚八点给家里打电话', NOW);
  eq('打电话也记', phone.length, 1);
  eq('今晚就是今晚', phone[0] && ymd(phone[0].dueAt), '2026-11-25');
  eq('八点就是八点', phone[0] && hm(phone[0].dueAt), '20:00');
}

/* ------------------------------------------------------------------ */
console.log('\n── 5. 后一句没说哪天：日子从前面接，不落到今天 ──');
{
  const two = offline.remindersOf('明早九点交报告，下午三点去体检', NOW);
  eq('两句都记上', two.length, 2);
  eq('第二件也是明天', two[1] && ymd(two[1].dueAt), '2026-11-26');
  eq('下午三点是 15:00，不是 21:00', two[1] && hm(two[1].dueAt), '15:00');

  const wed = offline.remindersOf('下周三上午十点面试，下午四点体检', NOW);
  eq('跨到下周的两件都在', wed.length, 2);
  eq('面试在周三', wed[0] && ymd(wed[0].dueAt), '2026-12-02');
  eq('体检也在周三', wed[1] && ymd(wed[1].dueAt), '2026-12-02');
  eq('体检四点', wed[1] && hm(wed[1].dueAt), '16:00');

  // 第一件自己没钟点（会去追问），第二件的日期照样不能丢
  const mix = offline.remindersOf('明天下午小测，晚上八点打电话', NOW);
  eq('说得清的那件记上了', mix.length, 1);
  eq('打电话是明天', mix[0] && ymd(mix[0].dueAt), '2026-11-26');
  eq('八点就是八点', mix[0] && hm(mix[0].dueAt), '20:00');
}

console.log('\n── 6. 日期只借日期：钟点不跟着串门 ──');
{
  // 早先这里把"下午"算到了上一句的"九点"头上，体检跑到 21:00
  const two = offline.remindersOf('明早九点交报告，下午三点去体检', NOW);
  ok('没有出现 21:00', !two.some(r => hm(r.dueAt) === '21:00'), two.map(r => hm(r.dueAt)));
  ok('没有出现 22:00', !two.some(r => hm(r.dueAt) === '22:00'), two.map(r => hm(r.dueAt)));
}

/* ------------------------------------------------------------------ */
console.log('\n── 7. DAY 是 TIME 里"哪一天"的那半截 ──');
{
  const days = ['明天', '后天', '今晚', '下周三', '25号', '12月3日', '两周后', '周末', '待会儿'];
  for (const d of days) {
    ok('日期也算时间：' + d, agenda.TIME.test(d) && agenda.DAY.test(d), { time: agenda.TIME.test(d), day: agenda.DAY.test(d) });
  }
  const clocks = ['下午三点', '20:00', '八点半', '半小时后', '上午'];
  for (const c of clocks) {
    ok('只有钟点不算日期：' + c, agenda.TIME.test(c) && !agenda.DAY.test(c), { time: agenda.TIME.test(c), day: agenda.DAY.test(c) });
  }
}

/* ------------------------------------------------------------------ */
console.log('\n── 8. 记上了，也要在日历上分得清颜色 ──');
{
  const want = {
    '小测': 'study',
    '月考': 'study',
    '听写': 'study',
    '军训': 'study',
    '看医生': 'health',
    '体检': 'health',
    '打电话': 'social',
    '理发': 'life',
    '取件': 'life',
    '搬家': 'life'
  };
  for (const [title, cat] of Object.entries(want)) {
    eq('分类：' + title, kind.guess(title, {}), cat);
  }
  ok('「值日」不再是灰色的其他', kind.guess('值日', {}) !== 'other', kind.guess('值日', {}));
  ok('「家长会」不再是灰色的其他', kind.guess('家长会', {}) !== 'other', kind.guess('家长会', {}));
  eq('分类：给妈妈打个电话', kind.guess('给妈妈打个电话', {}), 'social');
  eq('分类：回电话', kind.guess('回电话', {}), 'social');
}

console.log('\n── 9. 标题只留事情，别把"下班"带上 ──');
{
  eq('下班去打羽毛球', offline.taskTitleOf('后天下班去打羽毛球'), '去打羽毛球');
  eq('去健身房', offline.taskTitleOf('明天下班后去健身房'), '去健身房');
  eq('上班本身还是上班', offline.taskTitleOf('明天上班'), '上班');
}

/*
 * 口语里的事，不能拆成碎字。
 *
 * 「这周末直接耍起」在日历上曾经只剩"这直接耍"：日子剥掉后留了个"这"，
 * 语气词"直接"没走，收尾的"起"还被当成"从…起"剥了。
 * 而且这个词以前压根不算一件事——全靠"直接"里的"接"蒙对。
 */
console.log('\n── 10. 口语不是碎词：耍起、走起、出去浪 ──');
{
  eq('这周末直接耍起', offline.taskTitleOf('这周末直接耍起'), '耍起');
  eq('这周直接耍起', offline.taskTitleOf('这周直接耍起'), '耍起');
  eq('这周末走起', offline.taskTitleOf('这周末走起'), '走起');
  eq('明天整起', offline.taskTitleOf('明天整起'), '整起');
  eq('这周末约起耍', offline.taskTitleOf('这周末约起耍'), '约起耍');
  eq('这周末去吃火锅', offline.taskTitleOf('这周末去吃火锅'), '去吃火锅');

  ok('这话算一件事', agenda.storable('这周末直接耍起'));
  ok('"耍"真的是动作', agenda.analyze('这周末耍起').intent, agenda.analyze('这周末耍起'));
  ok('"直接"本身不是动作', !agenda.storable('这周末直接'), agenda.analyze('这周末直接'));

  /*
   * 「这周末」是一段（周六加周日），不是一个周六。
   * 以前它被折成"周六 09:00"，于是他明明说的是周末，回复却只提周六；
   * 现在先问"周六还是周日、几点"，日子也不丢。
   */
  const ask = offline.clockAsk('这周末直接耍起', NOW);
  ok('只说了周末 → 先问哪天、几点', !!ask && ask.need === 'day' && ask.span && ask.span.kind === 'weekend', ask);
  eq('问的是"耍起"，不是碎字', ask && ask.title, '耍起');
  eq('日子没丢（周末两天都在里面）', ask && ask.day, '这周末（11/28–11/29）');
  ok('问句里把两天摊开', /周六还是周日/.test((ask && ask.question) || ''), ask && ask.question);
  ok('原话留着，下一轮还要对', !!ask && ask.src === '这周末直接耍起', ask && ask.src);
  // 他答"周六上午九点"：落在周六那半天，不占满整个周末
  const sat = offline.resolvePending(Object.assign({}, ask, { askedAt: NOW.toISOString() }), '周六上午九点', NOW, {});
  eq('周末里挑一天就落那一天', sat && sat.reminder && ymd(new Date(sat.reminder.dueAt)), '2026-11-28');
  ok('不再占满两天', sat && sat.reminder && !sat.reminder.untilAt, sat && sat.reminder && sat.reminder.untilAt);
  // 他答"两天都在外面"：那就整段都算
  const whole = offline.resolvePending(Object.assign({}, ask, { askedAt: NOW.toISOString() }), '两天都在外面', NOW, {});
  ok('说"两天都在"就按整段记', whole && whole.reminder && !!whole.reminder.untilAt, whole && whole.reminder);

  /*
   * "从下周起""八点起"的"起"要剥；"起床""起早""耍起"的"起"是词的一部分，不能剥。
   * 这两件事同一行代码管，得两头都对。
   */
  eq('从下周起每天跑步 → 跑步', offline.taskTitleOf('从下周起每天跑步'), '跑步');
  eq('明早八点起开会 → 开会', offline.taskTitleOf('明早八点起开会'), '开会');
  eq('六点起床没被剥成"床"', offline.taskTitleOf('明天六点起床'), '起床');
  eq('起早去排队没被剥', offline.taskTitleOf('明天起早去排队'), '起早去排队');
  eq('从10月开始复习 → 复习', offline.taskTitleOf('从10月开始复习'), '复习');

  // 口语里的玩耍、下馆子，日历上别灰成"其他"
  eq('分类：耍起', kind.guess('耍起', {}), 'life');
  eq('分类：出去浪', kind.guess('出去浪', {}), 'life');
  eq('分类：吃火锅', kind.guess('吃火锅', {}), 'social');
  ok('晚上吃火锅也算一件事', agenda.storable('晚上吃火锅'), agenda.analyze('晚上吃火锅'));
  ok('但已经吃过的火锅不记', !agenda.storable('今天吃了火锅'), agenda.analyze('今天吃了火锅'));
}

/*
 * 「哦对，周六要去同学聚餐」——"哦对"是在接话，"同学聚餐"才是事。
 *
 * 以前挑标题时，"哦对"这一小句有字、不是状态、不是时长、也不是"时间还没定"，
 * 于是被当成要记得的那件事：挂起的标题成了"哦对"，日程卡片上也写着"哦对"，
 * 真事反而没进日历。而且"聚餐"不在动作词表里，第二句抢不过第一句。
 */
console.log('\n── 11. 语气词是在应声，不是一件事 ──');
{
  eq('哦对，周六要去同学聚餐', offline.taskTitleOf('哦对，周六要去同学聚餐'), '去同学聚餐');
  eq('咱对，周六要去同学聚餐', offline.taskTitleOf('咱对，周六要去同学聚餐'), '去同学聚餐');
  eq('没有逗号也行', offline.taskTitleOf('哦对周六要去同学聚餐'), '去同学聚餐');
  eq('不带"去"的聚餐也算', offline.taskTitleOf('哦对，周六同学聚餐'), '同学聚餐');
  eq('只剩语气词 → 没有标题', offline.taskTitleOf('哦对'), '');
  eq('"嗯"也不当标题', offline.taskTitleOf('嗯'), '');
  eq('"对了"不抢正事', offline.taskTitleOf('对了，周五交报告'), '交报告');
  eq('"哎"不抢正事', offline.taskTitleOf('哎，周六上午去体检'), '去体检');

  ok('"哦对"整句就是语气词', agenda.fillerOnly('哦对'), '哦对');
  ok('"咱对"也是', agenda.fillerOnly('咱对'), '咱对');
  ok('"嗯嗯"也是', agenda.fillerOnly('嗯嗯'), '嗯嗯');
  ok('但"那个会"不是（"会"是实词）', !agenda.fillerOnly('那个会'), '那个会');
  ok('"明天开会"更不是', !agenda.fillerOnly('明天开会'), '明天开会');

  const ask = offline.clockAsk('哦对，周六要去同学聚餐', NOW);
  ok('照样问几点', !!ask && ask.need === 'clock', ask);
  eq('问的是聚餐，不是"哦对"', ask && ask.title, '去同学聚餐');
  eq('日子没丢', ask && ask.day, '周六（11/28）');
  ok('问句里带的是事', /去同学聚餐。几点？/.test((ask && ask.question) || ''), ask && ask.question);

  // 补一句"中午十一点"，落库的标题还得是那件事
  const p = Object.assign({}, ask, { askedAt: NOW.toISOString() });
  const r = offline.resolvePending(p, '中午十一点', new Date('2026-11-25T22:22:00+08:00'), {});
  ok('落库了', !!(r && r.reminder), r);
  eq('标题是这件事', r && r.reminder && r.reminder.title, '去同学聚餐');
  eq('时间是周六 11:00', r && r.reminder && hm(new Date(r.reminder.dueAt)), '11:00');
  eq('日子是 11/28', r && r.reminder && ymd(new Date(r.reminder.dueAt)), '2026-11-28');
  ok('回复里也没"哦对"', !/哦对/.test((r && r.line) || ''), r && r.line);
}

console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 项通过，' + fail + ' 项失败\n');
process.exit(fail ? 1 : 0);

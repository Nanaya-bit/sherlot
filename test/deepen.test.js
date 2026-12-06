'use strict';
/**
 * 进一步询问：只知道个大概时，把话问细一点
 *
 * 要钉住的是四件事：
 *   ① 问得对：这件事还差哪几格，就问哪几格；一句里已经说过的、档案里已经有了的，不再问
 *   ② 问得少：一次最多三问；同一个话题三天只问一次；上一问之后至少隔两句
 *   ③ 答得准：三句答乱了也能各归各位；对不上就不认，绝不把时间安到别的事上
 *   ④ 问不死人：他说不想说就不再问；他不接话茬，这一问当场作废，后面的话照常说
 *
 * 前四节是纯函数对表，最后一节在临时目录里跑 store，不碰真档案。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), 'sherlot-deepen-test-' + Date.now().toString(36));
process.env.SHERLOT_DATA = DIR;
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

const deepen = require('../lib/deepen');
const store = require('../lib/store');
const offline = require('../lib/offline');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', JSON.stringify(got) === JSON.stringify(want), { got, want });
}

const NOW = new Date('2026-11-25T20:15:00+08:00');
const hm = d => { const x = new Date(d); return String(x.getHours()).padStart(2, '0') + ':' + String(x.getMinutes()).padStart(2, '0'); };
const ymd = d => { const x = new Date(d); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
const blank = () => ({ clues: [], messages: [], probes: [], pending: null });
const APP = fs.readFileSync(path.join(__dirname, '..', 'public/js/app.js'), 'utf8');
const SRV = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

/* ------------------------------------------------------------------ */
console.log('\n── 1. 他说的这件事，还差哪几格 ──');
/* ------------------------------------------------------------------ */
{
  const p = deepen.plan('今天去打球了，好爽，明天继续', blank(), { now: NOW });
  ok('认得出这是在说打球', !!p && p.topic === 'ball', p && p.topic);
  eq('三问不多不少：什么球 / 明天几点 / 什么水平', p && p.asks,
    ['打什么球？', '明天几点？', '现在什么水平？']);
  eq('明天这个日子从原话里带出来', p && p.session.remindOn, '明天');
  ok('最多三问（硬上限）', p && p.asks.length <= deepen.MAX_ASK, p && p.asks.length);
  ok('答不答都行，先说清楚不追问', p && /不想说就跳过/.test(p.block), p && p.block);
  ok('问题整段以空行隔开，接在正文后面', p && p.block.startsWith('\n\n'), p && JSON.stringify(p.block.slice(0, 4)));
}
{
  // 已经说了什么球：别再问一遍
  const p = deepen.plan('今天打羽毛球了，明天继续', blank(), { now: NOW });
  ok('说过羽毛球，就不再问"什么球"', p && !p.asks.some(a => /打什么球/.test(a)), p && p.asks);
  eq('剩下的照问', p && p.asks, ['明天几点？', '现在什么水平？']);
}
{
  // 已经说了几点：也别再问几点
  const p = deepen.plan('明天下午三点打球', blank(), { now: NOW });
  ok('说过三点，就不再问"几点"', p && !p.asks.some(a => /几点/.test(a)), p && p.asks);
  eq('只问还空着的那两格', p && p.asks, ['打什么球？', '现在什么水平？']);
}
{
  // 档案里已经有的，不再问
  const st = blank();
  st.clues = [{ dim: 'interest', title: '打球：篮球' }];
  const p = deepen.plan('今天去打球了，明天继续', st, { now: NOW });
  ok('档案里已有"打球：篮球"，就不再问', p && !p.asks.some(a => /打什么球/.test(a)), p && p.asks);
}
{
  // 没有"明天"这种具体日子：问的是习惯，不是要他定一个点
  const p = deepen.plan('今天打球好爽', blank(), { now: NOW });
  eq('没说哪天 → 问"一般什么时候打"', p && p.asks, ['打什么球？', '一般什么时候打？', '现在什么水平？']);
  eq('没日子就不带日子', p && p.session.remindOn, '');
}
{
  const p = deepen.plan('最近在学吉他', blank(), { now: NOW });
  ok('学琴也认得（乐器）', p && p.topic === 'music', p && p.topic);
  ok('说过"吉他"，就不再问玩什么乐器', p && !p.asks.some(a => /什么乐器/.test(a)), p && p.asks);
}

/* ------------------------------------------------------------------ */
console.log('\n── 2. 什么情况不该问 ──');
/* ------------------------------------------------------------------ */
{
  eq('问句不问（他在打听，不是在交代）',
    deepen.plan('明天打球几点？', blank(), { now: NOW }), null);
  eq('纠正句不问',
    deepen.plan('明天不是打球，是开会', blank(), { now: NOW }), null);
  eq('否定句不问（"我不喜欢运动"）',
    deepen.plan('我不喜欢运动', blank(), { now: NOW }), null);
  eq('情绪重的时候不问',
    deepen.plan('今天去打球了，可是真的好累', blank(), { now: NOW, mood: { level: 'heavy', crisis: { hit: false } } }), null);
  /*
   * 情绪往下走（轻到中度）：以前一句不问。可这恰恰是最该被问一句的时候——
   * 只是不追问档案，只问"哪一段最耗人"，一句。
   */
  {
    const p = deepen.plan('今天上课好累', blank(), { now: NOW, mood: { hit: true, positive: false, level: 'mid', crisis: { hit: false } } });
    ok('情绪往下走：只轻轻问一句', !!p && p.topic === 'mood' && p.asks.length === 1, p && p.asks);
    ok('问的是"哪一段最耗人"，不是"学的是什么"', !!p && /最耗人/.test(p.asks[0]), p && p.asks[0]);
    ok('还是那句"不想说就跳过"，不逼问', !!p && /不想说就跳过/.test(p.block), p && p.block);
  }
  eq('危机时一句都不问',
    deepen.plan('今天去打球了，但我撑不住了', blank(), { now: NOW, mood: { level: 'light', crisis: { hit: true } } }), null);
  eq('旁路里不问',
    deepen.plan('今天去打球了，明天继续', blank(), { now: NOW, eph: true }), null);
  eq('工坊里不问',
    deepen.plan('今天去打球了，明天继续', blank(), { now: NOW, ws: 'paper' }), null);
  eq('已经有一张追问卡挂着，不问',
    deepen.plan('今天去打球了，明天继续', blank(), { now: NOW, probe: { key: 'school' } }), null);
  eq('没有认得出的这件事，不问',
    deepen.plan('今天天气不错', blank(), { now: NOW }), null);
  ok('纯日程（钟点已定）：问"和谁、要准备什么"，不再问几点',
    (() => {
      const p = deepen.plan('明天下午三点开会', blank(), { now: NOW });
      return !!p && p.topic === 'gen:thing' && !p.asks.some(a => /几点/.test(a));
    })(), deepen.plan('明天下午三点开会', blank(), { now: NOW }));
}
{
  // 同一个话题三天内只问一次
  const st = blank();
  st.deepDone = { ball: new Date(NOW.getTime() - 864e5).toISOString() };
  eq('昨天问过打球 → 今天不再问', deepen.plan('今天去打球了，明天继续', st, { now: NOW }), null);

  st.deepDone = { ball: new Date(NOW.getTime() - 4 * 864e5).toISOString() };
  ok('四天前问过 → 可以再问', !!deepen.plan('今天去打球了，明天继续', st, { now: NOW }));

  // 他说过不想说：半年内不碰
  const st2 = blank();
  st2.deepMute = { ball: new Date(NOW.getTime() - 30 * 864e5).toISOString() };
  eq('他说过不想说 → 不问了', deepen.plan('今天去打球了，明天继续', st2, { now: NOW }), null);
}
{
  // 上一问之后至少隔两句：别一轮接一轮地问
  const st = blank();
  st.deepAt = new Date(NOW.getTime() - 60000).toISOString();
  st.messages = [{ role: 'user', content: '今天去打球了', at: new Date(NOW.getTime() - 30000).toISOString() }];
  eq('刚问过一句就问第二句 → 忍住', deepen.plan('今天去打球了，明天继续', st, { now: NOW }), null);

  st.messages.push({ role: 'user', content: '嗯', at: new Date(NOW.getTime() - 20000).toISOString() });
  ok('他中间说过两句 → 可以再问', !!deepen.plan('今天去打球了，明天继续', st, { now: NOW }));
}
{
  // 有一问还挂着：不另起一问
  const st = blank();
  st.deep = { topic: 'ball', items: [{ key: 'what', ask: '打什么球？' }] };
  eq('上一问还没答完，不叠一问', deepen.plan('今天去打球了，明天继续', st, { now: NOW }), null);

  // 他正在回答"哪一条"：先让他把这件事说完
  const st2 = blank();
  st2.pending = { need: 'which', items: [{ id: 'a', title: '开会' }] };
  eq('正在问"哪一条"时不插话', deepen.plan('今天去打球了，明天继续', st2, { now: NOW }), null);
}

/* ------------------------------------------------------------------ */
console.log('\n── 3. 三句答乱了，也要各归各位 ──');
/* ------------------------------------------------------------------ */
{
  const p = deepen.plan('今天去打球了，好爽，明天继续', blank(), { now: NOW });
  const r = deepen.turn(p.session, '篮球，明天下午三点，还行', NOW, blank());
  ok('答得上来', !!r && r.clues.length === 3, r && r.clues.length);
  const byDim = {};
  (r.clues || []).forEach(c => { byDim[c.dim] = c.title; });
  eq('球类进"兴趣"', byDim.interest, '打球：篮球');
  eq('时间进"作息"', byDim.routine, '打球时间：明天 15:00');
  eq('水平进"技能"', byDim.skill, '打球水平：业余');
  ok('原话跟着进档案（能回溯）', r.clues.every(c => c.source === 'chat' && /今天去打球了/.test(c.detail)), r.clues[0] && r.clues[0].detail);
  ok('答到时间就顺手落日历', !!r.reminder, r.reminder);
  eq('日历那条叫"打篮球"', r.reminder && r.reminder.title, '打篮球');
  eq('日子是明天', r.reminder && ymd(r.reminder.dueAt), '2026-11-26');
  eq('钟点是 15:00', r.reminder && hm(r.reminder.dueAt), '15:00');
  eq('三格都答完，不再追问', r.session, null);
}
{
  // 顺序打乱：答案按"答的是什么"归位，不按第几个
  const p = deepen.plan('今天去打球了，好爽，明天继续', blank(), { now: NOW });
  const r = deepen.turn(p.session, '还行，明天下午三点，篮球', NOW, blank());
  const byDim = {};
  r.clues.forEach(c => { byDim[c.dim] = c.title; });
  eq('打乱顺序：球类还是球类', byDim.interest, '打球：篮球');
  eq('打乱顺序：时间还是时间', byDim.routine, '打球时间：明天 15:00');
  eq('打乱顺序：水平还是水平', byDim.skill, '打球水平：业余');
}
{
  // 只用了空格，没打标点
  const p = deepen.plan('今天去打球了，好爽，明天继续', blank(), { now: NOW });
  const r = deepen.turn(p.session, '羽毛球 明天下午三点 打了几年了', NOW, blank());
  const byDim = {};
  (r.clues || []).forEach(c => { byDim[c.dim] = c.title; });
  eq('空格分句也能对上：球', byDim.interest, '打球：羽毛球');
  eq('空格分句也能对上：时间', byDim.routine, '打球时间：明天 15:00');
  eq('空格分句也能对上：水平', byDim.skill, '打球水平：熟练');
}
{
  // 换个说法：只报了几点，日子接原话里的"明天"
  const p = deepen.plan('今天去打球了，好爽，明天继续', blank(), { now: NOW });
  const r = deepen.turn(p.session, '下午三点', NOW, blank());
  eq('只报钟点：日子接上"明天"', r.reminder && ymd(r.reminder.dueAt), '2026-11-26');
  eq('只报钟点：钟点是三点', r.reminder && hm(r.reminder.dueAt), '15:00');
}

/* ------------------------------------------------------------------ */
console.log('\n── 4. 只答一半、说不想说、干脆不理 ──');
/* ------------------------------------------------------------------ */
{
  const p = deepen.plan('今天去打球了，好爽，明天继续', blank(), { now: NOW });
  const r = deepen.turn(p.session, '篮球', NOW, blank());
  eq('只答一格，就先记这一格', r.clues.length, 1);
  ok('剩下的再问一轮（不超过三问）', r.session && r.session.items.length === 2, r.session && r.session.items.map(i => i.key));
  eq('问的还是原来那两句', r.session.items.map(i => i.ask), ['明天几点？', '现在什么水平？']);
  ok('回话里说了记下什么', /记下了：打篮球/.test(r.line), r.line);

  // 第二轮答完就收手，不再追第三轮
  const r2 = deepen.turn(r.session, '明天下午三点，还行', NOW, blank());
  eq('第二轮答完 → 结束', r2.session, null);
  eq('第二轮把第一轮的答案带上了（日历叫"打篮球"）', r2.reminder && r2.reminder.title, '打篮球');
}
{
  const p = deepen.plan('今天去打球了，好爽，明天继续', blank(), { now: NOW });
  const r = deepen.turn(p.session, '不想说', NOW, blank());
  eq('不想说：一句都不记', r.clues.length, 0);
  eq('不想说：不再问', r.session, null);
  ok('不想说：记住这个话题别碰了', r.mute === 'ball', r.mute);
  ok('不想说：给一句收场话', /不问了/.test(r.line), r.line);

  eq('「这个不说了」也算', deepen.turn(p.session, '这个不说了', NOW, blank()).mute, 'ball');
  eq('「跳过」也算', deepen.turn(p.session, '跳过', NOW, blank()).mute, 'ball');
  eq('「算了」也算', deepen.turn(p.session, '算了', NOW, blank()).mute, 'ball');
}
{
  const p = deepen.plan('今天去打球了，好爽，明天继续', blank(), { now: NOW });
  const r = deepen.turn(p.session, '篮球，别的就不说了', NOW, blank());
  eq('答一半 + 不想说：答的那半照记', r.clues.length, 1);
  eq('答一半 + 不想说：不再问', r.session, null);
  eq('答一半 + 不想说：话题也封上', r.mute, 'ball');
}
/*
 * 拒绝就是拒绝：这些话里一个字的信息都没有，不能拿去填任何一格。
 *
 * 现场：问「现在最卡的是哪一步」，他回「拒绝回答」，档案里就多了一条
 * 「和室友吵架·起因：拒绝回答」——开放题把拒绝句当成答案收了。
 * 而且"不想说"只认十来个固定说法，「保密」「私事」「无可奉告」全都漏。
 */
{
  const refuses = [
    '拒绝回答', '不回答', '不想回答', '不想说', '不想讲', '不想提', '不想聊',
    '保密', '私事', '这属于隐私', '这是私事', '无可奉告',
    '不方便说', '不方便聊', '不太想说', '别问了', '这些你别问', '这个我不想说',
    '跳过', '算了', '不说了', '算了不聊了', '没有什么好说的', '没什么好说的',
    '说了你也不懂', '你猜', '不关你的事'
  ];
  let bad = [];
  for (const t of refuses) {
    const p = deepen.plan('和室友吵架了', blank(), { now: NOW });
    const r = deepen.turn(p.session, t, NOW, blank());
    const clean = r && r.clues.length === 0 && r.session === null && r.mute === 'gen:trouble';
    if (!clean) bad.push(t + '→' + (r ? (r.clues.map(c => c.title).join('/') || r.line.replace(/\n/g, ' ')) : 'null'));
  }
  eq('二十七种拒绝说法：一条都不记、也不再多问', bad, []);
  ok('拒绝的收场话里交代清楚"不记"', /不往档案里记/.test(
    (deepen.turn(deepen.plan('和室友吵架了', blank(), { now: NOW }).session, '拒绝回答', NOW, blank()) || {}).line));
  /*
   * 拒绝句里带着话题词（"不想说篮球的事"）：以前词汇表会先抢到"篮球"，
   * 记成"打球：篮球"，方向正好反了。
   */
  const p2 = deepen.plan('今天去打球了，明天继续', blank(), { now: NOW });
  const r2 = deepen.turn(p2.session, '不想说篮球的事', NOW, blank());
  eq('拒绝句里的话题词不算答案', r2.clues.length, 0);
  eq('这一问也不再往下问', r2.session, null);
  eq('并把这个话题封上', r2.mute, 'ball');
  // 他说的是别人不想说：跟他自己没关系，这一问按没答作废，别封话题
  const p3 = deepen.plan('今天去打球了，明天继续', blank(), { now: NOW });
  eq('"我室友不想说"不是在拒绝我 → 让路', deepen.turn(p3.session, '我室友不想说', NOW, blank()), null);
  // 答了一句、顺口说"别的别问"：答的那句照记，剩下的不再问
  const p4 = deepen.plan('今天去打球了，明天继续', blank(), { now: NOW });
  const r4 = deepen.turn(p4.session, '羽毛球，别的别问', NOW, blank());
  eq('答一句 + 拒绝其余：答的照记', r4.clues.length, 1);
  ok('记的还是他答的那个球', /羽毛球/.test(r4.clues[0].title), r4.clues[0].title);
  eq('剩下的不再问', r4.session, null);
  /*
   * 反过来也要紧：拒绝句里夹着答案或一件日程时，不能因为"不想说"三个字
   * 把后面的话一起丢了。
   */
  const p5 = deepen.plan('今天去打球了，明天继续', blank(), { now: NOW });
  const r5 = deepen.turn(p5.session, '不想说太多，就篮球吧', NOW, blank());
  eq('拒绝 + 还是答了：答的照记', r5 && r5.clues.length, 1);
  ok('记的是篮球，不是"不想说太多"', r5 && /篮球/.test(r5.clues[0].title), r5 && r5.clues);
  const p6 = deepen.plan('今天去打球了，明天继续', blank(), { now: NOW });
  eq('拒绝 + 夹着一件日程：让路，日程不能丢',
    deepen.turn(p6.session, '不想说，明天下午三点开会', NOW, blank()), null);
}
{
  // 他不接这个话茬：绝不拿追问堵他
  const p = deepen.plan('今天去打球了，好爽，明天继续', blank(), { now: NOW });
  eq('说别的事 → 这一问作废', deepen.turn(p.session, '今天好累', NOW, blank()), null);
  eq('问了别的 → 作废', deepen.turn(p.session, '我明天有安排吗', NOW, blank()), null);
  eq('夹着一件新日程 → 先让他说那件事', deepen.turn(p.session, '篮球，明天下午三点开会', NOW, blank()), null);
  eq('换成另一个话题 → 让路', deepen.turn(p.session, '最近在学吉他', NOW, blank()), null);
  eq('二十钟头后才回 → 早凉了',
    deepen.turn(p.session, '篮球', new Date(NOW.getTime() + 20 * 3600e3), blank()), null);

  /*
   * 他开了一段新对话：这一句不是答案，是"我回来了"。
   * 以前"你好"会被开放题领走——问"主要练哪一块"，档案里就多一条"健身内容：你好"。
   */
  eq('一句"你好" → 新的一段话，不作答', deepen.turn(p.session, '你好', NOW, blank()), null);
  eq('"在吗"同理', deepen.turn(p.session, '在吗', NOW, blank()), null);
  eq('应一声"好的"也不算答案', deepen.turn(p.session, '好的', NOW, blank()), null);
  eq('"换个话题" → 让路', deepen.turn(p.session, '换个话题，聊点别的', NOW, blank()), null);
  ok('认得出这是新的一段话',
    deepen.isNewTopic('你好') && deepen.isNewTopic('在吗？') && deepen.isNewTopic('换个话题吧'),
    ['你好', '在吗？', '换个话题吧'].map(x => deepen.isNewTopic(x)));
  ok('招呼后面接了别的话，也还是新的一段话（"你好，我今天好累"不是答案）',
    deepen.isNewTopic('你好，我今天好累') && deepen.isNewTopic('嗨，在忙什么'),
    ['你好，我今天好累', '嗨，在忙什么'].map(x => deepen.isNewTopic(x)));
  ok('但「早上跑步去了」不能被一个"早"字抢走', !deepen.isNewTopic('早上跑步去了'), '误判成招呼了');
  eq('"你好，我今天好累" → 不作答', deepen.turn(p.session, '你好，我今天好累', NOW, blank()), null);
}
{
  // 开放题只领"有内容的回答"：寒暄、应声、问句都不填格
  const g = deepen.plan('今天去健身房了，练得挺爽，后天继续', blank(), { now: NOW });
  const a = deepen.attribute(g.session, g.session.items, '你好', NOW);
  eq('"你好"不会被"主要练哪一块"领走', a.got.size, 0);
  const r = deepen.turn(g.session, '胸', NOW, blank());
  ok('"胸"仍算一个完整回答', !!r && r.clues.some(c => /健身内容：胸/.test(c.title)),
    r && r.clues.map(c => c.title));
  eq('"今天天气不错啊" → 既不是频率、也不填"练哪一块"',
    deepen.turn(g.session, '今天天气不错啊', NOW, blank()), null);
  const g2 = deepen.turn(g.session, '天天去', NOW, blank());
  ok('"天天去"仍算频率回答',
    !!g2 && g2.clues.some(c => /健身频率：每天/.test(c.title)),
    g2 && g2.clues.map(c => c.title));
}
{
  // 问的是"一般什么时候"（没给日子）：答"晚上"只记作息，不往日历上塞一条
  const p = deepen.plan('今天打球好爽', blank(), { now: NOW });
  const r = deepen.turn(p.session, '晚上', NOW, blank());
  eq('没日子 → 不落日历', r.reminder, null);
  ok('但习惯记下来了', r.clues.some(c => /打球时间/.test(c.title)), r.clues.map(c => c.title));
}
{
  const p = deepen.plan('今天去打球了，好爽，明天继续', blank(), { now: NOW });
  const r = deepen.turn(p.session, '还没定', NOW, blank());
  eq('「还没定」不算时间', r.reminder, null);
  ok('也不硬编一个点', !r.clues.some(c => /打球时间/.test(c.title)), r.clues.map(c => c.title));
}

/* ------------------------------------------------------------------ */
console.log('\n── 5. 题库之外的话，也能问 ──');
/* ------------------------------------------------------------------ */
{
  /*
   * 以前只有九个话题（打球、跑步、健身、学习、考试、工作、乐器、游戏、做饭）能触发，
   * 说「和室友吵架了」「想买台相机」一句都不会问——追问功能看着像只认运动员。
   * 现在：有题库的走题库，没题库的按这句话的"形状"现拆，题面带上他自己说的那几个字。
   */
  const p = deepen.plan('和室友吵架了', blank(), { now: NOW });
  eq('室友吵架 → 按"困扰"问', p && p.topic, 'gen:trouble');
  eq('三问：起因 / 卡点 / 试过的办法', p && p.asks, [
    '「室友吵架」这事，是从什么时候开始的？',
    '现在最卡的是哪一步？',
    '试过什么办法吗？'
  ]);
  ok('题面带着他说的那几个字，不是一份通用问卷', /「室友吵架」/.test(p.asks[0]), p && p.asks[0]);

  const cam = deepen.plan('想买台相机', blank(), { now: NOW });
  eq('想买相机 → 认成了"换设备"', cam && cam.topic, 'device');
  eq('问的是用途 / 预算 / 备选', cam && cam.asks,
    ['主要拿来做什么？', '预算大概多少？', '看过哪几款了？']);

  eq('论文写不下去 → 论文卡点', (deepen.plan('论文写不下去了', blank(), { now: NOW }) || {}).topic, 'paper');
  eq('睡不好 → 睡眠', (deepen.plan('最近睡不好', blank(), { now: NOW }) || {}).topic, 'sleep');
  eq('面试完等通知 → 求职', (deepen.plan('面试完了，等通知', blank(), { now: NOW }) || {}).topic, 'job');

  const meet = deepen.plan('明天下午三点开会', blank(), { now: NOW });
  eq('纯日程也有得问：开了钟点就不再问几点', meet && meet.asks, ['和谁一起？', '要准备什么？']);
  const meet2 = deepen.plan('明天开会', blank(), { now: NOW });
  eq('只说哪天：先把"几点"问上，再问和谁/准备什么', meet2 && meet2.asks,
    ['明天几点？', '和谁一起？', '要准备什么？']);

  const plan2 = deepen.plan('想申请去交换', blank(), { now: NOW });
  eq('打算做的事 → 第一步 / 担心什么', plan2 && plan2.asks,
    ['「想申请去交换」这事，第一步准备做什么？', '最担心哪一块？']);

  /*
   * "还没想好带什么"不是在问你，是把话摊在你面前——这种事最该问一句。
   * 但真在打听（"明天有什么安排"）还是不问，先答他。
   */
  eq('还没想好带什么 → 照样问',
    (deepen.plan('后天要去露营，还没想好带什么', blank(), { now: NOW }) || {}).topic, 'travel');
  eq('纠结选哪款 → 按"想添的东西"问',
    (deepen.plan('纠结选哪款相机', blank(), { now: NOW }) || {}).topic, 'gen:buy');
  eq('真在打听：不问', deepen.plan('明天有什么安排', blank(), { now: NOW }), null);
  eq('数一数还剩几件：也不问', deepen.plan('这周还剩几件事', blank(), { now: NOW }), null);

  // 最长匹配：一句话里人和事都在时，认"事"，不认"人"
  eq('和室友打羽毛球 → 认打球，不认室友',
    (deepen.plan('和室友打羽毛球', blank(), { now: NOW }) || {}).topic, 'ball');
  eq('复习好烦 → 题库优先，困扰不抢', (deepen.plan('复习好烦', blank(), { now: NOW }) || {}).topic, 'study');

  // 这些话里没有事：一句都不问
  eq('天气不问', deepen.plan('今天天气不错', blank(), { now: NOW }), null);
  eq('已经吃完的蛋糕不问', deepen.plan('我今天吃了蛋糕', blank(), { now: NOW }), null);
  eq('只报了个地点不问', deepen.plan('我在图书馆', blank(), { now: NOW }), null);
  eq('一串哈哈不问', deepen.plan('哈哈哈哈', blank(), { now: NOW }), null);
  eq('应一声不问', deepen.plan('嗯嗯', blank(), { now: NOW }), null);
}

/* ------------------------------------------------------------------ */
console.log('\n── 6. 题库之外的答案，也记得住、归得位 ──');
/* ------------------------------------------------------------------ */
{
  const p = deepen.plan('和室友吵架了', blank(), { now: NOW });
  /*
   * 会话是会被写成 JSON 存进档案的：turn 不能再回头查 TOPICS。
   * 这里先过一遍 JSON，等于模拟"刷新页面之后他再答"。
   */
  const sess = JSON.parse(JSON.stringify(p.session));
  const r = deepen.turn(sess, '上周开始的，半夜打游戏太吵，跟他说过一次', NOW, blank());
  ok('JSON 过一遍还能接着答（会话里不放函数）', !!r, r);
  eq('三格都记下了', r && r.clues.map(c => c.title), [
    '和室友吵架·起因：上周开始的',
    '和室友吵架·卡点：半夜打游戏太吵',
    '和室友吵架·试过的办法：跟他说过一次'
  ]);
  ok('回话念的是他的答案本身', r && /记下了：上周开始的/.test(r.line), r && r.line);
  eq('三格答完就收手', r && r.session, null);
  ok('原话跟着进档案（能回溯）', r && r.clues.every(c => /和室友吵架了/.test(c.detail)), r && r.clues[0] && r.clues[0].detail);

  // 买相机：答两个，剩下的再问一轮
  const cam = deepen.plan('想买台相机', blank(), { now: NOW });
  const r2 = deepen.turn(cam.session, '拍风景，五千左右', NOW, blank());
  eq('用途和预算各归各位', r2 && r2.clues.map(c => c.title), ['设备用途：拍风景', '设备预算：五千']);
  eq('还剩"备选"再问一句', r2 && r2.session && r2.session.items.map(i => i.ask), ['看过哪几款了？']);

  // 只说了哪天的事：答一个钟点，日历照落
  const m = deepen.plan('明天开会', blank(), { now: NOW });
  const r3 = deepen.turn(JSON.parse(JSON.stringify(m.session)), '下午三点', NOW, blank());
  ok('答到时间就落日历', !!r3 && !!r3.reminder, r3 && r3.reminder);
  eq('日历那条叫"开会"（从原话里取，不是"这件事"）', r3 && r3.reminder && r3.reminder.title, '开会');
  eq('钟点是 15:00', r3 && r3.reminder && hm(new Date(r3.reminder.dueAt)), '15:00');
  eq('日子是明天', r3 && r3.reminder && ymd(new Date(r3.reminder.dueAt)), '2026-11-26');

  // 不想说：这一类以后不再问
  const r4 = deepen.turn(p.session, '不想说', NOW, blank());
  eq('不想说就不记', r4 && r4.clues.length, 0);
  eq('并把这个话题封上', r4 && r4.mute, 'gen:trouble');
  eq('封了之后不再问', deepen.plan('和室友又吵架了', { deepMute: { 'gen:trouble': NOW.toISOString() }, clues: [], messages: [] }, { now: NOW }), null);

  /*
   * 开放题里答出的词，恰好也是别的话题（"跟室友一起"）——那仍然是答案，
   * 不是"他还顺带说了另一件事"。以前这一句会被整句丢掉，他答了三格全白答。
   */
  const tr = deepen.plan('后天要去露营，还没想好带什么', blank(), { now: NOW });
  const r5 = deepen.turn(tr.session, '去杭州，两天，跟室友一起', NOW, blank());
  eq('开放题答到"室友"也不当作另一件事', r5 && r5.clues.map(c => c.title),
    ['目的地：去杭州', '出行天数：两天', '同行的人：跟室友一起']);

  /*
   * 开放题最容易吞掉一句"另起一件"：问"最卡的是哪一步"，他回
   * "想申请去交换，还没想好找谁"——以前这句会被记成「和室友吵架·起因：还想…」。
   */
  eq('另起一件新打算 → 这一问作废，按新话接他',
    deepen.turn(p.session, '想申请去交换，还没想好找谁', NOW, blank()), null);
  // 天气、哈哈也不是答案（"今天好热啊"曾被记成「和室友吵架·起因」）
  eq('一句"今天好热"不是答案', deepen.turn(p.session, '今天好热啊', NOW, blank()), null);
  eq('一串哈哈也不是答案', deepen.turn(p.session, '哈哈哈哈', NOW, blank()), null);
  // 但正当的回答不能被这条挡住
  const m2 = deepen.plan('明天下午三点开会', blank(), { now: NOW });
  const r6 = deepen.turn(m2.session, '和导师，要准备汇报材料', NOW, blank());
  eq('"和导师"是答案，不是另一个人物话题', r6 && r6.clues.map(c => c.title),
    ['开会·和谁：和导师', '开会·准备：要准备汇报材料']);

  /*
   * 答"要准备什么"时，那句里天然带"准备"两个字。以前这两个字让整句被判成
   * "一句新打算"，于是"和产品组，要准备数据"答了两格却一格没记上。
   */
  const r7 = deepen.turn(m2.session, '和产品组，要准备数据', NOW, blank());
  eq('一句答两格，别因为"准备"两字整句丢掉', r7 && r7.clues.map(c => c.title),
    ['开会·和谁：和产品组', '开会·准备：要准备数据']);
  const r8 = deepen.turn(m2.session, '跟产品组一起，得准备数据', NOW, blank());
  eq('换个说法同样归位', r8 && r8.clues.map(c => c.title),
    ['开会·和谁：跟产品组一起', '开会·准备：得准备数据']);
  // 让路那条仍然只管"问感受"的那几问
  eq('困扰那几问遇到新打算仍让路',
    deepen.turn(p.session, '想买台相机，预算五千', NOW, blank()), null);

  /*
   * 他忽然要一份东西（"帮我写一份调研报告"）：这不是在回答"试过什么办法吗"。
   * 以前这句会被当成答案，回一句"记下了：帮我写一份……"，要交的那份东西就丢了。
   */
  eq('挂着一问时，忽然要一份东西 → 让路，别当答案吞掉',
    deepen.turn(p.session, '帮我写一份上海市国际经济中心建设调研报告', NOW, blank()), null);
  eq('要提纲也一样让路',
    deepen.turn(p.session, '给我列个论文提纲', NOW, blank()), null);
  // 但正经回答里带"写"字不能被这条挡住
  const r9 = deepen.turn(p.session, '试过跟他讲道理，没用', NOW, blank());
  ok('答案里带"写/做"之类仍然是答案', !!r9, r9 && r9.line);
}

/* ------------------------------------------------------------------ */
console.log('\n── 7. 问得广，也不能问得烦 ──');
/* ------------------------------------------------------------------ */
{
  // 同一种形状，一天最多问一次
  const st = { clues: [], messages: [], deepDone: { 'gen:trouble': new Date(NOW.getTime() - 3600e3).toISOString() } };
  eq('一小时前问过困扰 → 这次忍住', deepen.plan('和室友吵架了', st, { now: NOW }), null);
  st.deepDone['gen:trouble'] = new Date(NOW.getTime() - 2 * 864e5).toISOString();
  ok('两天前问过 → 可以再问', !!deepen.plan('和室友吵架了', st, { now: NOW }));

  // 已经有一问挂着（几点 / 哪一条）：泛化的这一问不掺和
  const pend = { clues: [], messages: [], pending: { need: 'clock', title: '交报告' } };
  eq('还在等他补时间 → 不另起一问', deepen.plan('想买台相机', pend, { now: NOW }), null);

  // 冷却仍在：上一问之后至少隔两句
  const cd = { clues: [], messages: [{ role: 'user', content: '嗯', at: new Date(NOW.getTime() - 30e3).toISOString() }], deepAt: new Date(NOW.getTime() - 60e3).toISOString() };
  eq('刚问过一句 → 忍住', deepen.plan('想买台相机', cd, { now: NOW }), null);

  // 题库话题三天一次，泛化形状一天一次
  ok('题库三天', deepen.TOPIC_TTL >= 3 * 864e5);
  ok('泛化一天', deepen.GEN_TTL_DAYS === 1);

  /*
   * 上一问还挂着、他没答，而是换了件事：那一问要作废，这一句该照常问。
   * 以前一律不问，于是"问完一句、他没答、换话题"这一种最常见的走法，新话题一句都问不到。
   */
  {
    const open = deepen.plan('和室友吵架了', blank(), { now: NOW });
    const st = blank();
    st.deep = open.session;
    st.deepAt = new Date(NOW.getTime() - 3 * 60e3).toISOString();
    st.messages = [
      { role: 'user', content: '嗯', at: new Date(NOW.getTime() - 120e3).toISOString() },
      { role: 'user', content: '哦', at: new Date(NOW.getTime() - 90e3).toISOString() }
    ];
    eq('挂着一问，但这句是在答它 → 只收答案', deepen.plan('上周开始的', st, { now: NOW }), null);
    eq('挂着一问，但他说"不想说" → 只收拒绝', deepen.plan('不想说', st, { now: NOW }), null);
    const np = deepen.plan('想买台相机', st, { now: NOW });
    eq('挂着一问、他换了个话题 → 新话题照样问', np && np.topic, 'device');
  }
}

/* ------------------------------------------------------------------ */
console.log('\n── 8. 题面质量：每一问都得说得出是在问什么 ──');
/* ------------------------------------------------------------------ */
{
  ok('题库不少于 19 类（球/跑/健身/学习/考试/工作/乐器/游戏/做饭/睡眠/论文/求职/聚会/出行/看片/花销/身边的人/换设备/比赛）',
    deepen.TOPICS.length >= 19, deepen.TOPICS.length);
  const bad = [];
  for (const t of deepen.TOPICS) {
    if (!t.id || !t.title || !t.hit || !Array.isArray(t.questions) || !t.questions.length) { bad.push(t.id + ':结构'); continue; }
    for (const q of t.questions) {
      const ask = typeof q.ask === 'function' ? q.ask({ remindOn: '明天' }) : q.ask;
      if (!q.key || !q.dim || !q.label) bad.push(t.id + '/' + q.key + ':字段');
      if (!ask || String(ask).length > 40) bad.push(t.id + '/' + q.key + ':题面');
      // 套话：不写"专注""番茄钟"这类跟这件事无关的话
      if (/番茄钟|手机静音|子目标|专注力/.test(String(ask))) bad.push(t.id + '/' + q.key + ':套话');
      if (/^[，,]/.test(String(ask))) bad.push(t.id + '/' + q.key + ':开头标点');
    }
  }
  ok('十九类里没有空题、没有套话', bad.length === 0, bad);

  // 泛化题面：第一问必须带着他原话里的那几个字
  for (const s of ['和室友吵架了', '想申请去交换', '室友半夜打游戏好吵']) {
    const p = deepen.plan(s, blank(), { now: NOW });
    ok('「' + s + '」的第一问带着原话', !!p && /「.+」/.test(p.asks[0]), p && p.asks[0]);
  }
  // 只有一句话时也能问，但不会超过三句
  ok('一次仍然最多三问', deepen.plan('和室友吵架了', blank(), { now: NOW }).asks.length <= 3);
  // 泛化题也要"不想说就跳过"那句尾巴
  ok('泛化也留了退路',
    /不想说就跳过/.test(deepen.plan('和室友吵架了', blank(), { now: NOW }).block));
  // 三问一行一句：挤成一行，要读第二遍才知道问了几件事
  {
    const b = deepen.plan('和室友吵架了', blank(), { now: NOW });
    ok('一问一行', b.asks.every(a => b.block.includes('\n' + a)), b.block);
  }
}

/* ------------------------------------------------------------------ */
console.log('\n── 9. 挂起的那一问，落盘、也撤得掉 ──');
/* ------------------------------------------------------------------ */
{
  const st = store.get();
  const p = deepen.plan('今天去打球了，好爽，明天继续', blank(), { now: NOW });
  store.setDeep(p.session);
  ok('挂起来了', !!st.deep && st.deep.topic === 'ball', st.deep && st.deep.topic);
  ok('刷新后也还在', !!store.publicState().deep, 'publicState 里没有 deep');
  ok('问了就记下时刻（冷却要用）', !!st.deepAt, st.deepAt);
  ok('问过的话题记了账', !!st.deepDone.ball, st.deepDone);

  /*
   * 对话户口：这一问挂在哪一段对话上。
   * 页面不用知道它，但服务端靠它认"新对话"——换户口就是没答。
   */
  store.setDeep(Object.assign({}, p.session, { conv: 'c-one' }));
  eq('户口跟着一起存下来', st.deep.conv, 'c-one');
  ok('页面上看不到户口（内部字段）', !('conv' in (store.publicState().deep || {})), store.publicState().deep);
  store.setDeep(Object.assign({}, p.session, { conv: 'c-two' }));
  eq('另一段对话挂的是另一问', st.deep.conv, 'c-two');

  store.flush();
  const file = path.join(DIR, 'state.json');
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  ok('真的写进磁盘了', !!disk.deep && disk.deep.topic === 'ball', disk.deep);
  eq('户口也落了盘（重启后仍能隔断）', disk.deep.conv, 'c-two');

  store.clearDeep();
  ok('撤得掉', !st.deep, st.deep);
  ok('撤了之后 publicState 也干净', store.publicState().deep === null, store.publicState().deep);

  /*
   * 清空对话＝他主动重新开始：追问的两笔账都得归零。
   * 不归零就会"功能消失"：
   *   · deepAt 不清 → 消息清空了，"隔两句"永远数不满，前两句怎么都不问；
   *   · deepDone 不清 → 上次问过（哪怕没答）的话题三天内不再问。
   */
  store.setDeep(Object.assign({}, p.session, { conv: 'c-three' }));
  ok('问过一次就记账', !!st.deepDone.ball && !!st.deepAt);
  store.clearMessages();
  ok('清空对话：这一问清掉', !st.deep, st.deep);
  ok('清空对话：两句冷却也清掉', !st.deepAt, st.deepAt);
  ok('清空对话：话题账也清掉', !st.deepDone.ball, st.deepDone);
  const again = deepen.plan('今天去打球了，好爽，明天继续', st, { now: NOW });
  ok('清空之后，同一话题还能再问', !!again, again && again.asks);

  /*
   * "问一次没答"不该把话题封三天：他一句"好累"把这一问岔开了，
   * 下次再说到打球，还是要能问。只有真答上了才算问过。
   */
  st.deep = null; st.deepAt = null; st.deepDone = {};
  const p2 = deepen.plan('今天去打球了，好爽，明天继续', blank(), { now: NOW });
  store.setDeep(p2.session);
  ok('问了就记三天账', !!st.deepDone.ball, st.deepDone);
  store.clearDeep();                       // 他说了别的事，这一问作废
  ok('作废：三天账划掉', !st.deepDone.ball, st.deepDone);
  ok('作废：两句冷却也归零', !st.deepAt, st.deepAt);
  const p3 = deepen.plan('今天去打球了，好爽，明天继续', st, { now: NOW });
  ok('下次说到同话题还能再问', !!p3, p3 && p3.asks);
  if (p3) store.setDeep(p3.session);
  store.clearDeep({ keepTopic: true });    // 真答上了
  ok('答上了才留下三天账', !!st.deepDone.ball && !!st.deepAt, { done: st.deepDone, at: st.deepAt });

  store.muteDeep('ball');
  ok('"不想说"记下来了', !!store.publicState().deep === false && !!st.deepMute.ball, st.deepMute);
  const st2 = blank();
  st2.deepMute = st.deepMute;
  eq('封掉之后不再问同一话题', deepen.plan('今天去打球了，明天继续', st2, { now: NOW }), null);
}

/* ------------------------------------------------------------------ */
console.log('\n── 10. 一处也不能退回去：抽出源码里的判据 ──');
/* ------------------------------------------------------------------ */
{
  ok('服务端：答过的那一问走"补档案"分支',
    /deepen\.turn\(st\.deep/.test(SRV));
  ok('服务端：答不上就当场作废，不堵他',
    /function answerDeep[\s\S]{0,900}?store\.clearDeep\(\);\s*\n\s*return null;/.test(SRV));
  ok('服务端：改口优先于回答上一问（不把改口吞成答案）',
    /if \(profConflict\) \{\s*store\.clearDeep\(\);\s*\}\s*else \{/.test(SRV));
  /*
   * 这一条跟着主线走：三问缀在同一口气后面（a.text + deep.block），
   * 普通"几点"不再单独留一个挂起；静默占位（quiet）那一种仍要留下补答入口，
   * 所以判据是"除静默占位外清掉"，不是原来那句无条件的 a.pending = null。
   */
  ok('服务端：本地路径把"几点"并进三问，不再单独问一遍',
    /if \(!a\.pending\?\.quiet\) a\.pending = null;/.test(SRV) && /a\.text \+ deep\.block/.test(SRV));
  ok('服务端：大模型路径也缀在同一口气里',
    /full \+= deep\.block/.test(SRV));
  ok('服务端：问过就挂起', /store\.setDeep\(deep\.session\)/.test(SRV));
  ok('不在推理台的 deep 字段上撞名',
    !/a\.deep = deep\.session/.test(SRV));
  ok('前端：存档里有 deep 字段（界面可以据此提示）', /deep: pubDeep\(S\(\)\.deep\)/.test(
    fs.readFileSync(path.join(__dirname, '..', 'lib/store.js'), 'utf8')));
  /*
   * 隔断：新对话不该被上一问接走。
   *   服务端：户口对不上就封掉这一问；这一问本身也记着户口。
   *   前端  ：一个标签页一个户口，每个请求都带着；清空对话/换助手就换一个。
   */
  ok('服务端：户口对不上 → 上一问按没答封掉',
    /st\.deep\.conv !== conv[\s\S]{0,80}store\.clearDeep\(\)/.test(SRV));
  ok('服务端：老档案头一次见到户口，认下来而不是作废',
    /!st\.deep\.conv[\s\S]{0,80}st\.deep\.conv = conv/.test(SRV));
  ok('服务端：新问的户口就是这一段对话',
    /if \(deepPlan && conv\) deepPlan\.session\.conv = conv;/.test(SRV));
  ok('前端：一个标签页一个户口（刷新不变）',
    /sessionStorage\.getItem\('sherlot\.conv'\)/.test(APP));
  ok('前端：每个请求都带户口',
    /'X-Conversation': convId/.test(APP));
  ok('前端：清空对话后换户口',
    /\/api\/reset', \{ method: 'POST', body: \{ scope: 'chat' \} \}\);\s*\n\s*\/\/[^\n]*\n\s*nextConv\(\)/.test(APP));
  ok('回顾句不抢要办的那天（"今天…了，后天继续"）',
    offline.clockAsk('今天又去打球了，后天继续', NOW).day === '后天',
    offline.clockAsk('今天又去打球了，后天继续', NOW).day);
  ok('一次最多三问写在代码里', deepen.MAX_ASK === 3);
  ok('同一个话题只问一次', deepen.TOPIC_TTL >= 864e5);
}

/* ── 11. 「记下了」要记的是他刚说的那件事 ── */
{
  /*
   * 档案里躺着一条置信度 0.9 的"有学位论文任务"，这一句他说的是"和室友吵架了"。
   * 以前那句回执翻的是全档案最高的那条，于是一句吵架换来"记下了。有学位论文任务"——
   * 像没在听。现在手里有新拆出来的线索就报这一条。
   */
  const st = {
    clues: [{ dim: 'identity', title: '有学位论文任务·可能在校', detail: '这是典型的学业产出物', confidence: 0.9 }],
    messages: [], probes: [], pending: null
  };
  const r = offline.respond('和室友吵架了', st);
  ok('回执不点名档案里那条不相干的线索', !/学位论文/.test(r.text), r.text);
  ok('这一句照样拆出线索', (r.clues || []).length > 0, (r.clues || []).map(c => c.title));

  const r2 = offline.respond('我大三了', { clues: [], messages: [], probes: [], pending: null });
  ok('手里有高置信线索时点名这一条', /本科在读/.test(r2.text), r2.text);

  // 这一句没拆出新东西，就别念旧账（"想买台相机"换来"记下了。和室友吵架·起因"）
  const old = {
    clues: [{ dim: 'personality', title: '和室友吵架·起因：上周开始的', detail: '', confidence: 0.82 }],
    messages: [], probes: [], pending: null
  };
  const r3 = offline.respond('想买台相机', old);
  ok('没拆出新线索时不念旧账', !/室友吵架/.test(r3.text), r3.text);
}

/* ------------------------------------------------------------------ */
console.log('\n── 12. 先问几点，日程记上之后才接三问 ──');
/* ------------------------------------------------------------------ */
{
  const p = deepen.plan('我周六打篮球', blank(), { now: NOW, timed: true });
  ok('几点答完后补开三问：打球照开', !!p && p.topic === 'ball', p);
  ok('补开的三问里不再有"几点"那一格', !!p && !p.session.items.some(i => i.kind === 'time'), p && p.session.items);
  eq('只剩还没说的那一格', p && p.asks, ['现在什么水平？']);

  const q = deepen.plan('周六去爬山', blank(), { now: NOW, timed: true });
  eq('出门类补开：去哪儿 / 去几天 / 和谁去', q && q.session.items.map(i => i.key), ['where', 'days', 'with']);

  const g = deepen.plan('明天交报告', blank(), { now: NOW, timed: true });
  ok('通用的也不再问几点', !!g && !g.session.items.some(i => i.kind === 'time'), g && g.session.items);
  eq('通用补开：到哪一步 / 要准备什么', g && g.asks, ['到哪一步了？', '要准备什么？']);

  const s3 = blank();
  s3.deepDone = { travel: new Date(NOW.getTime() - 864e5).toISOString() };
  const p3 = deepen.plan('周六去爬山', s3, { now: NOW, timed: true });
  ok('三天内问过出门，就不再问出门那三格', !p3 || !p3.session.items.some(i => i.key === 'where'), p3 && p3.session.items);
}
{
  const st = blank();
  const a = offline.respond('周六早上六点去爬山', st, { now: NOW });
  const p = deepen.plan('周六早上六点去爬山', st, { now: NOW });
  ok('说了钟点：日程直接落库', (a.reminders || []).length === 1, a.reminders);
  ok('说了钟点：不挂"几点"', !(a.pending && a.pending.need === 'clock'), a.pending);
  ok('说了钟点：三问照常问', !!p && p.session.items.length > 0, p);
}
{
  const st = blank();
  st.pending = { need: 'clock', title: '交报告', src: '周五交报告', askedAt: NOW.toISOString() };
  eq('还挂着别的事的"几点"：补开也让路',
    deepen.plan('周六去爬山', st, { now: NOW, timed: true }), null);
  eq('挂着别的事的"几点"：仍不开三问',
    deepen.plan('今天去打球了，好爽，明天继续', st, { now: NOW }), null);
}
{
  const lib = fs.readFileSync(path.join(__dirname, '..', 'lib/deepen.js'), 'utf8');
  ok('服务端：还要问几点的句子，这一轮不开三问', /clockFirst/.test(SRV) && /clockFirst[\s\S]{0,90}\?\s*planDeep/.test(SRV));
  ok('服务端：日程落库后在同一气泡补开三问', /planDeep\(pend\.src[\s\S]{0,80}timed: true/.test(SRV) && /tail: deepAfter/.test(SRV));
  ok('旧的"几点并进三问"已拆掉', !/deepPlan\.fold/.test(SRV) && !/\bfold\b/.test(lib));
}

console.log('\n── 13. 话题让模型来选：只在本地命中时问，答非所问就退回本地 ──');
(async () => {
  const llm = require('../lib/llm');
  const hadAvail = llm.available;
  const hadChat = llm.chat;
  let calls = 0;
  let reply = '';
  llm.available = () => true;
  llm.chat = async () => {
    calls++;
    if (reply === 'THROW') throw new Error('timeout');
    return reply;
  };
  const choose = async (r, s) => { reply = r; calls = 0; return deepen.chooseTopic(s); };

  eq('模型改选了聚会', await choose('{"topic":"social"}', '明天是我妈生日'), { id: 'social' });
  eq('模型说都不是', await choose('{"topic":"none"}', '明天去医院看爷爷'), { none: true });
  eq('编了个不存在的话题：当没问过', await choose('{"topic":"xxx"}', '明天是我妈生日'), null);
  eq('回的不是 JSON：当没问过', await choose('我觉得是聚会', '明天是我妈生日'), null);
  eq('话题字段不是字符串：当没问过', await choose('{"topic":5}', '明天是我妈生日'), null);
  eq('模型超时或报错：当没问过', await choose('THROW', '明天是我妈生日'), null);
  calls = 0;
  eq('本地一个话题都没命中：不去问模型', await choose('{"topic":"ball"}', '今天天气不错'), null);
  eq('没命中时一次都没调用', calls, 0);
  llm.available = () => false;
  eq('没接模型：不问也不报错', await choose('{"topic":"social"}', '明天是我妈生日'), null);
  llm.available = () => true;

  const p1 = deepen.plan('明天是我妈生日', blank(), { now: NOW, pick: { id: 'social' } });
  eq('改选聚会后问的是聚会那三格', p1 && p1.session.items.map(i => i.key), ['who', 'where', 'bring']);
  eq('模型说都不是：这一轮不开三问（题库和通用形状都不问）',
    deepen.plan('明天去医院看爷爷', blank(), { now: NOW, pick: { none: true } }), null);
  const blocked = blank();
  blocked.deepDone = { social: new Date(NOW.getTime() - 864e5).toISOString() };
  eq('改选的话题三天内问过：照旧不问',
    deepen.plan('明天是我妈生日', blocked, { now: NOW, pick: { id: 'social' } }), null);
  const kept = deepen.plan('明天是我妈生日', blank(), { now: NOW });
  ok('不传 pick：仍是本地关键词那一套', !!kept && kept.topic === 'people', kept && kept.topic);

  llm.available = hadAvail;
  llm.chat = hadChat;

  console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 项通过，' + fail + ' 项失败\n');
  fs.rmSync(DIR, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})();

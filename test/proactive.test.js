'use strict';
/**
 * 主动服务：他的话 + 档案 → 现在就能递上去的那件东西
 *
 * 截图里的样子是：他说"我心情不太好"，它回一句"会好起来的"。
 * 档案里明明记着「嗜甜」「在上海」——那不是安慰，那是把已经知道的事晾在一边。
 *
 * 这份测试钉四件事：
 *   接得上才推（档案里什么都没有就只给一句人话，不硬凑"多喝热水"）；
 *   推得准（心情 × 口味 × 城市 → 上海几家甜的，带人均、挑便宜的）；
 *   说得出凭什么（why 里有那两条线索，不是"根据你的画像"）；
 *   两条路都走（本地引擎直接说、模型那条路靠提示词，前端还得有一张卡）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), 'sherlot-proactive-test-' + Date.now().toString(36));
process.env.SHERLOT_DATA = DIR;
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

const proactive = require('../lib/proactive');
const mood = require('../lib/mood');
const offline = require('../lib/offline');
const prompts = require('../lib/prompts');
const store = require('../lib/store');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  fail++;
  console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : ''));
}
function eq(name, got, want) {
  ok(name + '（得到 ' + JSON.stringify(got) + '）', JSON.stringify(got) === JSON.stringify(want), got);
}

const NOW = new Date(2026, 10, 27, 21, 30);
const at = (d, h, m) => new Date(2026, 10, d, h || 0, m || 0).toISOString();
const BASE = (clues, reminders) => ({ clues: clues || [], reminders: reminders || [], messages: [], persona: {} });

const SWEET = { dim: 'interest', title: '嗜甜', detail: '喜欢甜的、蛋糕和奶茶', confidence: 0.88 };
const SH = { dim: 'location', title: '在上海活动', detail: '常住上海', confidence: 0.8 };
const LATE = { dim: 'routine', title: '熬夜到两点', detail: '连着几天两点睡', confidence: 0.75 };

/** 截图里那个场景：档案里就这两条 */
const SHOT = () => BASE([SWEET, SH]);

function main() {
  console.log('\n── 1. 他这一句要什么 ──');
  {
    eq('「我心情不太好」是心情', (proactive.intentOf('我心情不太好', mood.read('我心情不太好')) || {}).key, 'comfort');
    eq('「好烦」也是心情', (proactive.intentOf('好烦啊', mood.read('好烦啊')) || {}).key, 'comfort');
    eq('「一个人好孤单」是孤独', (proactive.intentOf('一个人好孤单', null) || {}).key, 'lonely');
    eq('「想放松一下」是放松（不被读成"我很开心"）', (proactive.intentOf('想放松一下', mood.read('想放松一下')) || {}).key, 'relax');
    eq('「最近老失眠」是睡眠', (proactive.intentOf('最近老失眠', null) || {}).key, 'sleep');
    eq('「写不出来」是卡住', (proactive.intentOf('写不出来', null) || {}).key, 'stuck');
    eq('「想买个耳机」是想买', (proactive.intentOf('想买个耳机', null) || {}).key, 'buy');
    eq('「今天挺开心的」不推', proactive.intentOf('今天挺开心的', mood.read('今天挺开心的')), null);
    eq('「这个价格贵吗」不是需求', proactive.intentOf('这个价格贵吗', null), null);
    eq('「麻烦你帮我改到明天下午三点」不算"烦"', proactive.intentOf('麻烦你帮我改到明天下午三点', null), null);
    // 情绪层补上的那条："心情不太好"以前根本读不出来
    eq('「心情不太好」读得出低落', mood.read('我心情不太好').label, '低落');
  }

  console.log('\n── 2. 截图那一幕：心情 + 嗜甜 + 上海 ──');
  {
    const h = proactive.build(SHOT(), { text: '我心情不太好', mood: mood.read('我心情不太好'), now: NOW });
    ok('推了', !!h);
    eq('推的是城市店单', h && h.key, 'taste-place');
    ok('标题是上海的甜口地图', /上海.*甜/.test(String(h && h.title)), h && h.title);
    eq('凭什么写了两条线索', h && h.why, '心情 × 爱吃甜 × 上海');
    ok('给了三处', h && h.items.length === 3, h && h.items.length);
    ok('带店名和人均', h && /虹口糕团/.test(h.items[0].t) && /人均|\d+\s*元/.test(h.items.map(i => i.d).join(' ')), h && h.items);
    ok('心情不好时先给便宜的', h && /虹口糕团|老大昌/.test(h.items[0].t), h && h.items[0].t);
    ok('接住他的那一句不是"会好起来的"', h && /甜|道理/.test(h.care), h && h.care);
    ok('留了一个能点的下一步', !!(h && h.prompt));

    const line = proactive.line(h, { tone: { id: 'warm' } });
    ok('本地话术先接人再递东西', /甜/.test(line.split('\n')[0]), line);
    ok('本地话术把店念出来', /虹口糕团/.test(line), line);
    const brief = proactive.line(h, { tone: { id: 'concise' } });
    ok('简洁那档也把东西给全（3 条）', (brief.match(/·/g) || []).length === 3, brief);
    ok('简洁那档不念铺垫', !/专程跑一趟/.test(brief), brief);

    const card = proactive.card(h);
    ok('卡片带标题与条目', card.title === h.title && card.items.length === 3);
    ok('卡片带"凭什么"', card.why === h.why, card);
    ok('卡片上那条维度是口味', card.dim, 'interest');
  }

  console.log('\n── 3. 接不上就不推 ──');
  {
    eq('空档案：只给一句人话', proactive.build(BASE(), { text: '我心情不太好', mood: mood.read('我心情不太好'), now: NOW }), null);
    eq('档案里有别的、但和这句无关', proactive.build(BASE([{ dim: 'skill', title: '用 Python', confidence: 0.7 }]),
      { text: '我心情不太好', now: NOW }), null);
    eq('开心的时候不推', proactive.build(SHOT(), { text: '今天挺开心的', mood: mood.read('今天挺开心的'), now: NOW }), null);
    eq('问价格不推', proactive.build(SHOT(), { text: '这个价格贵吗', now: NOW }), null);
    eq('改时间不推', proactive.build(SHOT(), { text: '麻烦你帮我改到明天下午三点', now: NOW }), null);
    // 危机不推：那一刻他要的是有人接住，不是一份店单
    const crisis = BASE([SWEET, SH]);
    eq('危机那句不推店', proactive.build(crisis, { text: '我不想活了', mood: mood.read('我不想活了'), now: NOW }), null);
  }

  console.log('\n── 4. 换一种线索，换一种递法 ──');
  {
    // 城市不在甜口库里 → 给街区级去处，不编店名
    const nj = proactive.build(BASE([SWEET, { dim: 'location', title: '在南京活动', confidence: 0.7 }]),
      { text: '我心情不太好', now: NOW });
    eq('没店单的城市走街区', nj && nj.key, 'taste-area');
    ok('街区名是真地方', nj && /玄武湖|老门东|新街口|颐和路|1912/.test(nj.items.map(i => i.t).join(' ')), nj && nj.items);
    ok('照样给三处', nj && nj.items.length === 3, nj && nj.items.length);

    // 只有口味、没有城市 → 给挑法，不编店名
    const noCity = proactive.build(BASE([SWEET]), { text: '我心情不太好', now: NOW });
    eq('没城市就走挑法', noCity && noCity.key, 'taste-how');
    ok('挑法里没有具体店名', !/蔡嘉|虹口糕团|Luneurs/.test(JSON.stringify(noCity)), noCity);

    // 睡不好 + 咖啡 → 拆闭环
    const sleep = proactive.build(BASE([{ dim: 'health', title: '白天靠咖啡提神', confidence: 0.7 }, LATE]),
      { text: '最近老失眠', now: NOW });
    eq('睡不好走闭环', sleep && sleep.key, 'sleep-loop');
    ok('说的是把咖啡挪走，不是叫你吃安眠药', /咖啡/.test(JSON.stringify(sleep.items)), sleep && sleep.items);

    // 心情 + 熬夜 + 夜里 → 今晚到此为止
    const night = proactive.build(BASE([LATE]), { text: '我好难过', mood: mood.read('我好难过'), now: NOW });
    eq('夜里难过先让今晚过去', night && night.key, 'night-close');

    // 有件明天要交的事 + 卡住 → 先做第一步
    const soon = BASE([], [{ title: '交报告', dueAt: at(28, 9, 0) }]);
    const task = proactive.build(soon, { text: '写不出来，卡住了', now: NOW });
    eq('快到期的事先拆一步', task && task.key, 'task-first-step');
    ok('把"明天"说对（不是今天）', /明天要交/.test(task.why), task && task.why);
    ok('只说这一步，不给整套计划', task.items.length === 3 && /三行|这一步|二十分钟/.test(JSON.stringify(task.items)), task.items);

    // 想买 + 预算 → 按预算挑
    const buy = proactive.build(BASE([{ dim: 'finance', title: '预算紧，对价格敏感', confidence: 0.7 }]),
      { text: '想买个耳机', now: NOW });
    eq('想买按预算走', buy && buy.key, 'budget-pick');
    ok('把上限放在第一条', /上限/.test(buy.items[0].t), buy.items[0]);

    // 身体 + 作息（白天）→ 降载
    const body = proactive.build(BASE([LATE]), { text: '头疼得厉害', now: new Date(2026, 10, 27, 14, 0) });
    eq('白天头疼 → 今天降一档', body && body.key, 'body-load');

    // 什么都没接上时，通用兜底要有，但标成弱的（不抢情绪文案）
    const weak = proactive.build(BASE(), { text: '今天特别累', now: NOW });
    eq('没有线索也给通用做法', weak && weak.key, 'body-generic');
    ok('通用做法是弱推送', !!(weak && weak.weak));
  }

  console.log('\n── 5. 本地引擎：说出来，而且不抢别的事 ──');
  {
    const st = SHOT();
    const r = offline.respond('我心情不太好', st, { now: NOW, mood: mood.read('我心情不太好') });
    ok('本地回复里有店名', /虹口糕团/.test(r.text), r.text);
    ok('本地回复先接人', /甜/.test(r.text.split('\n')[0]), r.text);
    eq('这条标了推送来源', r.push, 'taste-place');
    ok('没顺手再念一句"记下了"', !/记下了/.test(r.text), r.text);

    // 同一句里还有一件要记的事：两件都不许被吞
    const both = offline.respond('我心情不太好，明天九点还要交报告', st, { now: NOW, mood: mood.read('我心情不太好') });
    ok('情绪在前', /甜/.test(both.text.split('\n')[0]), both.text);
    ok('日程也记上了', /记下了：明天 09:00 · 交报告/.test(both.text), both.text);
    eq('日程只有一条', both.reminders.length, 1);

    // 只是累（没有线索接上的那种累）：情绪文案照旧，通用做法垫在后面
    const tired = offline.respond('今天特别累', BASE(), { now: NOW, mood: mood.read('今天特别累') });
    ok('情绪文案还在', /电真的用完了|身体先替你喊停/.test(tired.text), tired.text);
    ok('通用做法垫在情绪后面，没把它盖掉', /电真的用完了[\s\S]*只留一件必须做的/.test(tired.text), tired.text);

    // 累了还说了一件明天要交的事：不往两段式里挤
    const tiredTask = offline.respond('今天好累，明天九点还要交报告', BASE(), { now: NOW, mood: mood.read('今天好累，明天九点还要交报告') });
    ok('情绪 + 记事仍然是两段', /停。\n\n记下了/.test(tiredTask.text), tiredTask.text);
    ok('没有把"降一档"塞进来', !/降一档/.test(tiredTask.text), tiredTask.text);

    // 空档案：一句人话，不硬推
    const none = offline.respond('我心情不太好', BASE(), { now: NOW, mood: mood.read('我心情不太好') });
    eq('空档案不推', none.push, null);
    ok('但也接住了', none.text.length > 8, none.text);
  }

  console.log('\n── 6. 给模型的指令 ──');
  {
    const h = proactive.build(SHOT(), { text: '我心情不太好', mood: mood.read('我心情不太好'), now: NOW });
    const block = proactive.block(h);
    ok('开头点名"备好了"', /【这一轮有人情味的东西已经备好了】/.test(block), block);
    ok('把线索写给它看', /爱吃甜/.test(block) && /上海/.test(block), block);
    ok('明令不许再问城市', /不要问"你在哪个城市"/.test(block), block);
    ok('明令不许列成攻略', /别全列|别编号/.test(block), block);
    ok('把可以用的东西原样给它', /虹口糕团/.test(block), block);
    eq('没有推送就没有这一段', proactive.block(null), '');

    const sys = prompts.buildSystem({ clues: [], reminders: [], messages: [], persona: {} }, { pushBlock: block });
    ok('系统提示里真的带上了', /有人情味的东西已经备好了/.test(sys), sys.length);
  }

  console.log('\n── 7. 接线：两条路 + 一张卡 ──');
  {
    const ROOT = path.join(__dirname, '..');
    const SRV = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    const OFF = fs.readFileSync(path.join(ROOT, 'lib/offline.js'), 'utf8');
    const PRO = fs.readFileSync(path.join(ROOT, 'lib/prompts.js'), 'utf8');
    const APP = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
    const CSS = fs.readFileSync(path.join(ROOT, 'public/css/style.css'), 'utf8');

    // 一轮只算一次：先起头，后面 chain / 提示词 / 卡片都从这一份取（不再各算各的）
    ok('推送每轮只算一次', /const pushP = \(eph \|\| wsm \|\| mm\.crisis\.hit\) \? null : pushFor\(st, \{ text, mood: mm/.test(SRV)
      && /ctx\.push = pushP \? await pushP : null/.test(SRV));
    ok('模型那条路用的是它', /const push = \(ctx && ctx\.push\) \|\| null;/.test(SRV));
    // 推送已经把事情落到实处：这一轮的三问就地掐掉（判据从 a.push 换成了同一份 keepExact/calendar）
    ok('这一轮不再挂三问（推送已经把话落到实处）', /const deep = calendar && !a\.push \? ctx\.deep : null/.test(SRV));
    ok('推送进了系统提示', /pushBlock: pushBlock/.test(SRV) && /\$\{pushBlock\}/.test(PRO));
    ok('前端那张卡从事件里来', /send\('serve', \{ actions: v\.actions, push: v\.push \}\)/.test(SRV));
    ok('侧栏不重复推销同一条', /a\.key === 'taste-pick'/.test(SRV));
    ok('推送落进档案（刷新还在）', /st\.servePush = Object\.assign\(\{\}, card, \{ at: store\.nowISO\(\) \}\)/.test(SRV));
    ok('过半天就不再摆着', /12 \* 3600e3/.test(SRV));
    // 打开页面（/api/state）时也要把推送卡带上。断言放宽到"这份状态里带了 serve/push"：
    // 状态现在由 publicStateWithVision() 出（顺手带上"看不看得见图"），
    // 写死函数名会让一条无关的改动把它踩红。
    ok('打开页面时也带上它', /serve: v\.actions, push: v\.push/.test(SRV));
    ok('前端初始化就认这个字段', /renderServeBox\(j\.serve \|\| \[\], j\.push \|\| null\)/.test(APP));
    ok('档案里留了这个位置', /servePush: S\(\)\.servePush \|\| null/.test(fs.readFileSync(path.join(ROOT, 'lib/store.js'), 'utf8')));
    ok('本地引擎这条路也接了', /proactive\.build\(state, \{ text, mood: moodRead, now \}\)/.test(OFF));
    // 有推送的这一轮 keepExact 为真，那句本地话原样发出，不交给模型改写（店名改不起）
    ok('推送那段不交给模型改写（店名会改错）', /keepExact = !!\(a\.push \|\|/.test(SRV) && /if \(!keepExact && a\.text\) \{/.test(SRV));
    ok('前端渲染推送卡', /renderServeBox\(d\.actions \|\| \[\], d\.push \|\| null\)/.test(APP));
    ok('卡片有样式', /\.push-card\{/.test(CSS) && /\.pc-t\{/.test(CSS));
  }

  console.log('\n── 8. 规则没认出来，才让模型从清单里选 ──');
  return hintsPart().then(() => {
    console.log('\n主动服务：' + pass + ' 项通过，' + fail + ' 项失败');
    if (fail) process.exitCode = 1;
    fs.rmSync(DIR, { recursive: true, force: true });
  });
}

async function hintsPart() {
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
  const ask = async (r, text, st, m) => {
    reply = r;
    calls = 0;
    return proactive.hintsFor(st, { text, mood: m === undefined ? mood.read(text) : m, now: NOW });
  };
  const withIds = () => BASE([
    Object.assign({ id: 'c_sweet' }, { dim: 'interest', title: '对甜点没有抵抗力', detail: '', confidence: 0.85 }),
    Object.assign({ id: 'c_city' }, { dim: 'location', title: '住在魔都', detail: '', confidence: 0.8 })
  ]);

  const good = '{"intent":"comfort","taste":{"key":"sugar","clue":"c_sweet"},"city":{"name":"上海","clue":"c_city"}}';
  const h = await ask(good, '最近总是心里空空的，想找点东西', withIds());
  eq('规则没认出：模型选的口味和城市被收下', h, {
    intent: 'comfort', taste: { key: 'sugar', clueId: 'c_sweet' }, city: { name: '上海', clueId: 'c_city' }
  });
  eq('这一次确实问了模型', calls, 1);

  const st = withIds();
  const push = proactive.build(st, { text: '最近总是心里空空的，想找点东西', mood: mood.read('最近总是心里空空的，想找点东西'), now: NOW, hints: h });
  ok('带上模型的选择后，口味 × 城市接上了', !!push && push.key === 'taste-place' && /上海/.test(push.why), push && push.key);
  ok('凭据仍是档案里真有的那两条', !!push && /爱吃甜/.test(push.why), push && push.why);

  eq('规则已经认出来了：不问模型', await ask(good, '我心情不太好', BASE([SWEET, SH])), null);
  eq('规则认出来时一次都没调用', calls, 0);
  eq('没有情绪也没有需求苗头：不问模型', await ask(good, '今天天气不错', withIds()), null);
  eq('闲聊一次都没调用', calls, 0);
  eq('他在问问题：不问模型', await ask(good, '最近心情不好怎么办？', withIds()), null);
  eq('他在托付日程：不问模型', await ask(good, '明天九点提醒我交报告', withIds()), null);
  eq('危机句：不问模型', await ask(good, '我不想活了，好累', withIds(), { hit: true, crisis: { hit: true } }), null);
  eq('危机句一次都没调用', calls, 0);

  eq('不存在的需求被丢掉', await ask('{"intent":"party"}', '最近总是心里空空的，想找点东西', withIds()), null);
  eq('线索 id 编造的：口味被丢掉', (await ask('{"taste":{"key":"sugar","clue":"nope"}}', '最近总是心里空空的，想找点东西', withIds())), null);
  eq('城市不在清单里：被丢掉', await ask('{"city":{"name":"火星","clue":"c_city"}}', '最近总是心里空空的，想找点东西', withIds()), null);
  eq('回的不是 JSON：当没问过', await ask('我觉得是想吃甜的', '最近总是心里空空的，想找点东西', withIds()), null);
  eq('模型超时或报错：当没问过', await ask('THROW', '最近总是心里空空的，想找点东西', withIds()), null);

  llm.available = () => false;
  eq('没接模型：不问也不报错', await ask(good, '最近总是心里空空的，想找点东西', withIds()), null);

  llm.available = () => true;
  const sleepy = await ask('{"intent":"sleep"}', '最近总是睡不踏实', BASE([]), mood.read('最近总是睡不踏实'));
  eq('"睡不踏实"规则认不出：模型归到睡眠', sleepy, { intent: 'sleep' });
  const sp = proactive.build(BASE([]), { text: '最近总是睡不踏实', mood: mood.read('最近总是睡不踏实'), now: NOW, hints: sleepy });
  ok('归到睡眠后，递上睡前那一组', !!sp && sp.key === 'sleep-loop', sp && sp.key);
  const joy = mood.read('今天好开心');
  eq('他在高兴：就算模型选了需求也不推',
    proactive.intentOf('今天好开心', joy, { intent: 'comfort' }), null);

  llm.available = hadAvail;
  llm.chat = hadChat;
}

main();

'use strict';
/**
 * 他在挑我说错的那句话（"这个不是舞台剧吧"）
 *
 * 以前这类句子没有一层认得出：
 *   - 带否定、又没有"你确定""我什么时候说过"这种话术，doubt 那层套不上；
 *   - 掉进纠错层，被当成"这条不要了"，回一句"好，这条不往档案里记"
 *     （措辞层再润一下就是"行，那这条就算了，本子上不留"）——
 *     他明明是在说"你上一句说错了"，得到的却是"那我把话咽回去"。
 *
 * 现在钉住五件事：
 *   ① 认得出：这个不是 X 吧 / 这不是 X 吗 / 你确定是 X / 明明是 X / X 才对吧
 *   ② 不误伤：日子、档案、自述、否认说过、出气、真撤销，各归各层
 *   ③ 搜索词带主语：《Unstable Universe》+ 舞台剧，不是拿"舞台剧"三个字乱撞
 *   ④ 该去外面核：need 给 high（我上一句真说过那个词），模型偷懒也补一条搜索
 *   ⑤ 各层让开：不吐收条、不接成质疑、不拿"几点"追、不挂追问
 *
 * 不联网（llm.chat 打桩），不读写真档案。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-fact-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;
process.env.SHERLOT_SEARCH_KEY = '';

const fact = require('../lib/fact');
const need = require('../lib/need');
const agent = require('../lib/agent');
const correct = require('../lib/correct');
const doubt = require('../lib/doubt');
const ask = require('../lib/ask');
const agenda = require('../lib/agenda');
const offline = require('../lib/offline');
const llm = require('../lib/llm');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

const NOW = new Date('2026-11-27T20:15:00+08:00');
/* 截图里那句：我说它是舞台剧，他说不是 */
const SAID = '《Unstable Universe》今晚看不了，那是舞台剧，得买票进场，想去看就买下一场的票查一下。';
const LAST = { lastAsst: SAID };
const BASE = () => ({ reminders: [], clues: [], messages: [{ role: 'assistant', content: SAID }] });
const RECEIPT = /不往档案里记|本子上不留|这条就算了/;

/* ------------------------------------------------------------------ */
console.log('\n一、认得出：他这句话是在挑我说的那个说法');
{
  const list = [
    '这个不是舞台剧吧',
    '这个不是舞台剧吧？',
    '这不是舞台剧吗',
    '它不像是舞台剧吧',
    '应该不是舞台剧吧',
    '你确定这是舞台剧？',
    '你肯定这是舞台剧吧',
    '明明是沉浸式剧场吧',
    '这不是游戏才对吧',
    '这个不是舞台剧吧，你查查',
    '这个不是舞台剧吧，别搜了'
  ];
  for (const t of list) ok('「' + t + '」', fact.isChallenge(t), fact.challenge(t));
  eq('质疑的那个词是"舞台剧"', fact.check('这个不是舞台剧吧', LAST).word, '舞台剧');
}

/* ------------------------------------------------------------------ */
console.log('\n二、不误伤：这些句子各归各层，不是"挑我说错的话"');
{
  const list = [
    ['明天不用上班吗', '问句'],
    ['我不在上海', '自述否定'],
    ['我不是很喜欢吃辣吧', '自述否定'],
    ['你确定是周日吗', '问的是日子，归 doubt'],
    ['今天不是周末吧', '问的是日子'],
    ['我什么时候说过我要看剧', '要出处，归 doubt'],
    ['我没说自己能吃辣啊', '否认说过，归 doubt'],
    ['算了不记了', '真撤销'],
    ['烦死了', '出气'],
    ['论文写不下去，好烦', '出气'],
    ['这个不好吧', '词太短'],
    ['这不是你说的吗', '说的是我的话，不是我说的说法'],
    ['我不说自己是哪里人', '自述']
  ];
  for (const [t, why] of list) ok('「' + t + '」（' + why + '）', !fact.isChallenge(t), fact.challenge(t));
}

/* ------------------------------------------------------------------ */
console.log('\n三、搜索词：带上他和我争的那个东西的名字');
{
  const a = fact.check('这个不是舞台剧吧', LAST);
  ok('主语从我上一句的书名号里取', a.subject === 'Unstable Universe', a);
  ok('搜索词 = 名字 + 说法', /Unstable Universe/.test(a.query) && /舞台剧/.test(a.query), a.query);
  eq('上句真说过这个词 → 该去外面核', a.strong, true);

  const b = fact.check('这不是游戏吗', LAST);
  eq('我上句没说过"游戏" → 交模型定', b.strong, false);
  ok('但搜索词还是带着名字', /Unstable Universe/.test(b.query), b.query);

  const c = fact.check('《Unstable Universe》不是舞台剧吧', { lastAsst: '今天天气不错。' });
  eq('他自己句子里带名字，就不用看我上句', c.subject, 'Unstable Universe');

  const d = fact.check('你确定是《三体》舞台剧？');
  ok('书名号里的名字照取', d.subject === '三体', d);

  const e = fact.check('这个不是舞台剧吧');
  eq('没有上下文就没有主语', e.subject, '');
  eq('这时不硬搜，交模型', e.strong, false);
}

/* ------------------------------------------------------------------ */
console.log('\n四、要不要去外面：高/低/不查，三档分明');
{
  const hi = need.outside('这个不是舞台剧吧', LAST);
  eq('挑我上句说过的说法 → high', hi.level, 'high');
  ok('搜索词带着名字', /Unstable Universe/.test(hi.query), hi.query);
  ok('标了 check，好让提示词知道这是在核实', hi.check === true, hi);

  eq('我上句没说过的说法 → low', need.outside('这不是游戏吗', LAST).level, 'low');

  const no = need.outside('这个不是舞台剧吧，别搜了', LAST);
  eq('他说了别搜就不搜', no.level, 'no');
  ok('别搜的时候也不标 check', !no.check, no);

  eq('问日子不归这一层', need.outside('你确定是周日吗', LAST).level, 'no');
}

/* ------------------------------------------------------------------ */
console.log('\n五、各层让开：不吐收条、不接成质疑、不拿"几点"追');
{
  const st = BASE();
  // 这就是截图里那句"行，那这条就算了，本子上不留"的来源
  eq('纠错层不再接这一句', correct.plan('这个不是舞台剧吧', st, NOW), null);
  eq('纠错层对"你确定这是舞台剧"也不接', correct.plan('你确定这是舞台剧？', st, NOW), null);
  ok('纠错层还是会管真正的陈述否定', !!correct.plan('我不在上海', st, NOW));

  ok('doubt 认得出"你确定这是舞台剧"', doubt.isDoubt('你确定这是舞台剧？'));
  eq('但 doubt 让开——它说不出它到底是什么', doubt.plan('你确定这是舞台剧？', st, NOW, { lastAsst: SAID }), null);
  ok('doubt 对"我什么时候说过"照旧接',
    !!doubt.plan('我什么时候说过我要去看剧', st, NOW, { lastAsst: SAID }));

  eq('问句层不接', ask.turn('这个不是舞台剧吧', st, NOW), null);
  ok('不会去问他"几点"', !offline.clockAsk('这个不是舞台剧吧', NOW));
  ok('也不会被记成日程', !agenda.storable('这个不是舞台剧吧'));
}

/* ------------------------------------------------------------------ */
console.log('\n六、模型偷懒也去核：decide 兜底补一条搜索');
(async () => {
  const hadAvail = llm.available;
  const hadChat = llm.chat;
  try {
    llm.available = () => true;
    llm.chat = async () => '{"tool":[]}';
    const plan = await agent.decide('这个不是舞台剧吧', BASE());
    ok('补了一条 web_search', plan[0] && plan[0].name === 'web_search', plan);
    ok('搜索词带着名字', plan[0] && /Unstable Universe/.test(String(plan[0].args.query)), plan[0] && plan[0].args);
    eq('系统替你查的，标 auto（失败时不请功）', plan[0] && plan[0].args.auto, true);

    const two = await agent.decide('这个不是舞台剧吧，你查查', BASE());
    eq('他点名要查就标 auto:false（失败照实说）', two[0] && two[0].args.auto, false);

    const own = await agent.decide('这不是游戏吗', BASE());
    ok('低档：模型说不搜就不搜', own.every(x => x.name !== 'web_search'), own);
  } finally {
    llm.available = hadAvail;
    llm.chat = hadChat;
  }

  /* ---------------------------------------------------------------- */
  console.log('\n七、接线：主流程认得这一层');
  {
    const ROOT = path.join(__dirname, '..');
    const SRV = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    const PR = fs.readFileSync(path.join(ROOT, 'lib', 'prompts.js'), 'utf8');
    const CO = fs.readFileSync(path.join(ROOT, 'lib', 'correct.js'), 'utf8');
    ok('server 算 factFirst', /const factFirst = .*fact\.check\(text/.test(SRV.replace(/\n/g, ' ')) || /fact\.check\(text, \{ lastAsst/.test(SRV));
    ok('server 挡住"几点"', /!ventFirst && !factFirst\)/.test(SRV));
    ok('server 让模型也别挂追问', /ctx\.vent \|\| ctx\.fact/.test(SRV));
    ok('提示词里写了这一段', /【他在挑你说错的那句话】/.test(PR));
    ok('提示词明说不要回"这条就算了"', /不要\*\*回"那这条就算了"/.test(PR));
    ok('纠错层接了 fact 判定', /fact\.isChallenge\(t\)/.test(CO));
    ok('本地引擎也会先认一句再给查到的', /我上一句那句说得不一定准/.test(SRV));
  }

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 项通过，' + fail + ' 项失败\n');
  if (fail) process.exitCode = 1;
})().catch(e => {
  console.error('测试自己炸了：', e && e.stack || e);
  process.exitCode = 1;
});

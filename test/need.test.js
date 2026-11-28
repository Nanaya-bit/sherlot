'use strict';
/**
 * 联网常开：不必等用户说"搜一下"
 *
 * 以前是词表触发——句子里得出现搜/查/最新/价格，才肯联网。
 * 于是他问"现在金价多少""今年国家线多少"，只要没带"查"字，就凭记忆答，
 * 答的是训练里的旧数，还说得跟真的一样。
 *
 * 现在按"答案在不在外面"判三档（high / low / no），本文件钉住四件事：
 *   ① 判得准：该查的查（价格、政策、分数线、天气），不该查的不查（情绪、记日程、写代码、问它自己）
 *   ② 模型偷懒也要查：high 档模型返回空计划时，兜底补一条 web_search
 *   ③ low 档听模型的：它说不搜就不搜，不再拿规则去覆盖它
 *   ④ 断网不拖累：自动搜索有预算和熔断，连挂两次就歇一会儿；用户点名要查的照旧试
 *
 * 不联网（fetch 全部打桩），不读写真档案。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-need-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;
process.env.SHERLOT_SEARCH_KEY = '';

const need = require('../lib/need');
const agent = require('../lib/agent');
const tools = require('../lib/tools');
const web = require('../lib/web');
const llm = require('../lib/llm');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}
const lv = t => need.outside(t).level;

/* ------------------------------------------------------------------ */
console.log('\n一、该查的：答案只可能在外面');
{
  const high = [
    '现在金价多少钱一克',
    '上海 2026 年落户政策',
    '2026 年考研国家线是多少',
    '明天上海天气怎么样',
    'iPhone 18 什么时候上市',
    '这附近有什么好吃的',
    '今年计算机专业排名前十的学校',
    '最近有什么好用的降噪耳机'      // 只有"最近 + 问法"，也得算 high/low 里偏查的那边
  ];
  for (const t of high) {
    ok('「' + t + '」要查', lv(t) !== 'no', need.outside(t));
  }
  eq('价格 → high', lv('现在金价多少钱一克'), 'high');
  eq('政策 → high', lv('上海 2026 年落户政策'), 'high');
  eq('分数线 → high', lv('2026 年考研国家线是多少'), 'high');
  eq('天气 → high', lv('明天上海天气怎么样'), 'high');
  eq('要写"关于政策的总结"也算要查', lv('帮我写个关于 2026 考研政策的总结'), 'high');
  ok('给出了搜索词', need.outside('上海 2026 年落户政策').query.includes('落户'));

  // 用了"最新""今年"，搜索词里补个年份，免得搜到三年前的文章
  const q = need.queryOf('最新的落户政策');
  ok('"最新"补年份（' + q + '）', /\d{4}/.test(q), q);
}

/* ------------------------------------------------------------------ */
console.log('\n二、不该查的：查了也是白跑');
{
  const no = [
    '今天累死了',
    '你好',
    '这周末去爬山',
    '周六上午九点',
    '本科在读',
    '帮我记一下明天下午三点开会',
    '提醒我周五交报告',
    '你叫什么',
    '你能做什么',
    '今天几号',
    '现在几点',
    '1+1 等于几',
    '把这段翻译成英文',
    '帮我写个学习计划',
    '我觉得这学期过得好快',
    '别搜了，就随便聊聊',
    '你确定？',
    '你凭什么说我爱喝奶茶'
  ];
  for (const t of no) {
    eq('「' + t + '」不查', lv(t), 'no');
  }
}

/* ------------------------------------------------------------------ */
console.log('\n三、拿不准的：交给模型定');
{
  const low = ['量子计算是什么', '怎么提高英语听力', 'Python 的 list 怎么排序', '这两个方案哪个好'];
  for (const t of low) {
    eq('「' + t + '」→ low', lv(t), 'low');
  }
  ok('问法才查，陈述句不查', lv('今年过年早') === 'no' && lv('今年过年是哪天') === 'low');
  ok('带了网址就不搜，直接读', lv('看看 https://example.com/a 写了什么') === 'no');
}

/* ------------------------------------------------------------------ */
console.log('\n四、规则路由：没有模型也照样自动查');
{
  const r1 = agent.route('现在金价多少');
  ok('没带"查"字也搜', r1[0] && r1[0].name === 'web_search', r1);
  ok('标记成自动查', r1[0].args.auto === true, r1[0].args);

  const r2 = agent.route('最近有什么好用的降噪耳机');
  ok('问推荐也会搜一眼', r2.some(x => x.name === 'web_search'), r2);

  const r3 = agent.route('C 盘还剩多少空间');
  ok('本地能解决的先本地：查磁盘', r3[0].name === 'disk_space', r3);
  ok('不叠一次搜索', r3.every(x => x.name !== 'web_search'), r3);

  eq('闲聊不调工具', agent.route('今天有点累，不太想说话').length, 0);
  eq('说"别搜"就不搜', agent.route('别搜了，就随便聊聊').length, 0);
  eq('只有网址不叠搜索', agent.route('https://a.cn/b').filter(x => x.name === 'web_search').length, 0);
}

/* ------------------------------------------------------------------ */
console.log('\n四之二、搜回来的东西得贴题');
{
  // "今日金价"能搜回"今日头条""今日黄历"：按字切的话两个"今日"就骗过判定
  ok('"今日头条"骗不过去', web.relevance([{ title: '今日头条', snippet: '新闻聚合' }], '金价 每克') < 0.35);
  ok('真金价放行', web.relevance([{ title: '今日金价 765.80 元/克', snippet: '上海黄金交易所' }], '金价 每克') >= 0.35);
  ok('年份不算内容', web.relevance([{ title: '2026年_百度百科', snippet: '公历平年' }], '上海 落户政策 2026') < 0.35);
  ok('真政策放行', web.relevance([{ title: '2026年上海人才引进落户政策', snippet: '18种方式' }], '上海 落户政策 2026') >= 0.35);

  const pick = web.pickBest(
    [[{ title: '今日头条', snippet: '' }], [{ title: '2026年上海人才引进落户政策', snippet: '条件' }]],
    '上海 落户政策'
  );
  eq('两批里挑贴题的那批', pick.list.length, 1);
  eq('都不贴题就返回空（宁说没查到，不喂垃圾）',
    web.pickBest([[{ title: '今日头条' }], [{ title: '世界杯赛程' }]], '金价 每克').list.length, 0);
}

/* ---------------- 下面几段要等异步，统一放进 async ---------------- */
async function main() {
console.log('\n五、模型偷懒也要查（high 档兜底）');
{
  const hadAvail = llm.available;
  const hadChat = llm.chat;
  let asked = 0;

  // 模型说"不用调工具"——high 档不能信它
  llm.available = () => true;
  llm.chat = async () => { asked++; return '{"tool":[]}'; };

  const planHigh = await agent.decide('现在金价多少钱一克', { messages: [] });
  ok('模型说不用，系统仍补一条搜索', planHigh.some(x => x.name === 'web_search'), planHigh);
  ok('补的这条标了 auto', (planHigh[0].args || {}).auto === true, planHigh[0]);
  eq('问过模型一次', asked, 1);

  // low 档听模型的
  const planLow = await agent.decide('怎么提高英语听力', { messages: [] });
  eq('low 档模型说不搜就不搜', planLow.filter(x => x.name === 'web_search').length, 0);

  // 模型真给了搜索：不重复加
  llm.chat = async () => '{"tool":[{"name":"web_search","args":{"query":"金价 今日"},"why":"查行情"}]}';
  const planOwn = await agent.decide('现在金价多少钱一克', { messages: [] });
  eq('模型自己给了搜索：只留一条', planOwn.filter(x => x.name === 'web_search').length, 1);
  eq('用的是模型给的搜索词', planOwn[0].args.query, '金价 今日');
  ok('模型自己挑的搜索也标成自动查', planOwn[0].args.auto === true, planOwn[0].args);

  // 用户自己开口要"搜"：不算自动查，失败要照实说
  const planAsk = await agent.decide('帮我搜一下现在金价', { messages: [] });
  ok('他点名要搜：不打自动标', planAsk.some(x => x.name === 'web_search' && x.args.auto === false), planAsk);

  // no 档连模型都不问
  asked = 0;
  llm.chat = async () => { asked++; return '{"tool":[]}'; };
  await agent.decide('今天累死了', { messages: [] });
  eq('情绪句不问模型（省一次往返）', asked, 0);

  llm.available = hadAvail;
  llm.chat = hadChat;
}

/* ------------------------------------------------------------------ */
console.log('\n六、断网不拖累：预算 + 熔断');
{
  const hadFetch = globalThis.fetch;
  // 网线拔了：永远不回
  globalThis.fetch = () => new Promise(() => {});
  web._resetNet();

  const t0 = Date.now();
  const r1 = await web.search('测试 预算 一', { auto: true, budget: 250 });
  const cost = Date.now() - t0;
  ok('自动查有预算，到点就放弃（' + cost + 'ms）', cost < 1500 && !r1.results.length, { cost, r1 });
  ok('超时不算"没有结果"', r1.error && /没回来|等/.test(r1.error), r1.error);

  await web.search('测试 预算 二', { auto: true, budget: 200 });
  const r3 = await web.search('测试 预算 三', { auto: true, budget: 200 });
  ok('连挂两次后熔断：直接跳过', r3.skipped === true, r3);

  // 用户点名要查的，不受熔断影响（照旧试，只是也受预算约束）
  const r4 = await web.search('测试 点名', { budget: 200 });
  ok('点名要查的不被熔断跳过', !r4.skipped, r4);

  web._resetNet();
  globalThis.fetch = hadFetch;
}

/* ------------------------------------------------------------------ */
console.log('\n七、自动查没结果时，别跟用户请功');
{
  const had = web.search;
  web.search = async () => ({ query: 'x', provider: 'timeout', results: [], skipped: true, error: '网络这会儿不通' });

  const auto = await tools.run('web_search', { query: '金价', auto: true });
  ok('自动查失败：不许说"没查到"让用户操心', /别跟用户抱怨/.test(auto.model), auto.model);
  ok('自动查失败：也不编结果', /别编搜索结果/.test(auto.model), auto.model);
  ok('轨迹条不喊"搜了没结果"', auto.summary === '这次没连上网', auto.summary);

  const ask = await tools.run('web_search', { query: '金价' });
  ok('用户点名要查：照实说没查到', /告诉用户没查到/.test(ask.model), ask.model);

  // 一条都没捞着：把"今日/2026年11月26日"这类时间词摘掉再试一次
  let calls = [];
  web.search = async (q) => {
    calls.push(q);
    return calls.length === 1
      ? { query: q, provider: 'auto', results: [], error: '搜到的都不贴题' }
      : { query: q, provider: 'auto', results: [{ title: '今日金价', url: 'https://a.cn/g', snippet: '765.80 元/克' }] };
  };
  const retried = await tools.run('web_search', { query: '今日金价 每克 2026年11月26日', auto: true });
  eq('搜不到就摘掉时间词再试一次', calls.length, 2);
  ok('第二次的词里没有"今日/具体日期"', !/今日|2026年11月26日/.test(calls[1]), calls);
  ok('重试拿到结果就用它', retried.ok && /765/.test(retried.model), retried.model);

  // 用户点名要查的，不替他改词
  calls = [];
  await tools.run('web_search', { query: '今日金价 每克' });
  eq('点名的搜索不改词、不重试', calls.length, 1);

  // 有结果时两边一样：把条目给模型
  web.search = async () => ({
    query: '金价', provider: 'ddg',
    results: [{ title: '今日金价', url: 'https://a.cn/x', snippet: '足金 620 元/克' }]
  });
  const got = await tools.run('web_search', { query: '金价', auto: true });
  ok('有结果就给条目', got.ok && /今日金价/.test(got.model) && /620/.test(got.model), got.model);

  web.search = had;
}

} // main 结束

/* ------------------------------------------------------------------ */
console.log('\n八、接线：主流程走的是新入口');
{
  const ROOT = path.join(__dirname, '..');
  const SRV = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const AG = fs.readFileSync(path.join(ROOT, 'lib', 'agent.js'), 'utf8');
  ok('主流程用 agent.decide（把这一句的情绪一起递进去）', /agent\.decide\(text, st, ctx\.mood\)/.test(SRV));
  ok('不再靠 needTool 决定要不要问模型', !/agent\.needTool\(text\) \? await agent\.planWithModel/.test(SRV));
  ok('decide 里先问 need', /const o = need\.outside\(text, \{ lastAsst: lastAsstOf\(st\), mood \}\)/.test(AG));
  ok('high 档兜底补搜索', /o\.level === 'high' && !hasWeb/.test(AG));
  ok('搜不到时提示别编', /绝\*?不编造搜索结果|绝不编造搜索结果/.test(fs.readFileSync(path.join(ROOT, 'lib', 'prompts.js'), 'utf8')));
}

/* ------------------------------------------------------------------ */
main().then(() => {
  console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 项通过，' + fail + ' 项失败\n');
  if (fail) process.exitCode = 1;
}).catch(e => {
  console.error('测试自己炸了：', e && e.stack || e);
  process.exitCode = 1;
});

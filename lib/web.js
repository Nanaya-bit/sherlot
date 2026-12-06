'use strict';
/**
 * 联网：搜索 + 网页正文提取（零依赖）
 *
 * 三种搜索后端，按配置自动挑：
 *   tavily —— 有 Key 就用它，质量最好
 *   bing   —— 有 Key 走官方 API
 *   默认   —— DuckDuckGo 的 HTML 版，不需要 Key，够查资料
 *
 * 调用时机由 lib/need.js 判（联网是常开的，不用用户开口）；查不到就说查不到，不编。
 * 自动查的那一路有预算和熔断：断网时最多等 6 秒，连挂两次就歇三分钟，
 * 免得用户每说一句都要陪着等十秒。
 */
const store = require('./store');
const sites = require('./sites');
const queryKit = require('./query');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const cache = new Map(); // key -> { at, data }
const CACHE_MS = 10 * 60 * 1000;

/* 断网保护：连续两次没拿到东西，三分钟内不再自动出网 */
const net = { fails: 0, until: 0 };
const COOL_MS = 3 * 60 * 1000;

function cooling() { return Date.now() < net.until; }
function markFail() {
  net.fails++;
  if (net.fails >= 2) net.until = Date.now() + COOL_MS;
}
function markOk() { net.fails = 0; net.until = 0; }

/** 给一个 promise 加个上限：到点没回来就当没有，别让整轮对话卡在这儿 */
function withBudget(p, ms) {
  return new Promise(resolve => {
    let done = false;
    const t = setTimeout(() => { if (!done) { done = true; resolve(null); } }, ms);
    Promise.resolve(p)
      .then(v => { if (!done) { done = true; clearTimeout(t); resolve(v); } })
      .catch(() => { if (!done) { done = true; clearTimeout(t); resolve(null); } });
  });
}

function cfg() {
  const c = store.get().config || {};
  return {
    provider: String(c.searchProvider || 'auto').toLowerCase(),
    key: String(c.searchKey || process.env.SHERLOT_SEARCH_KEY || '').trim()
  };
}

function fromCache(key) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  return null;
}
function toCache(key, data) {
  cache.set(key, { at: Date.now(), data });
  if (cache.size > 60) cache.delete(cache.keys().next().value);
  return data;
}

function decodeEntities(s) {
  const named = {
    ensp: ' ', emsp: ' ', thinsp: ' ', nbsp: ' ', middot: '·', mdash: '—', ndash: '–',
    hellip: '…', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', laquo: '«', raquo: '»',
    copy: '©', reg: '®', trade: '™', deg: '°', times: '×', divide: '÷', amp: '&', lt: '<', gt: '>', quot: '"'
  };
  return String(s || '')
    .replace(/&([a-zA-Z]+);/g, (m, k) => (named[k.toLowerCase()] !== undefined ? named[k.toLowerCase()] : ' '))
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function stripTags(s) {
  return decodeEntities(String(s || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 把一段 HTML 变成可读正文（保留段落边界） */
function htmlToText(html) {
  const body = String(html || '')
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)\s*\/?>/gi, '\n');
  return stripTags(body)
    .split('\n').map(l => l.trim()).filter(Boolean).join('\n');
}

async function get(url, opt) {
  const o = opt || {};
  const res = await fetch(url, {
    method: o.method || 'GET',
    headers: Object.assign({
      'User-Agent': o.ua || UA,
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8'
    }, o.headers || {}),
    body: o.body,
    redirect: 'follow',
    signal: AbortSignal.timeout(o.timeout || 12000)
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res;
}

/* ---------------- 搜索后端 ---------------- */

function unRedirect(href) {
  let h = decodeEntities(href || '').trim();
  if (h.startsWith('//')) h = 'https:' + h;
  const m = h.match(/[?&]uddg=([^&]+)/);
  if (m) { try { h = decodeURIComponent(m[1]); } catch (_) { } }
  if (/^\/l\/\?/.test(h)) h = 'https://duckduckgo.com' + h;
  return h;
}

/** 解析 DuckDuckGo HTML 版结果 */
function parseDdg(html, limit) {
  const out = [];
  const push = (url, title, snippet) => {
    const u = unRedirect(url);
    if (!/^https?:\/\//.test(u)) return;
    if (/duckduckgo\.com/.test(u) && !/uddg=/.test(url)) return;
    if (out.some(x => x.url === u)) return;
    const t = stripTags(title);
    if (!t) return;
    out.push({ title: t.slice(0, 120), url: u, snippet: stripTags(snippet).slice(0, 240) });
  };

  // 逐个抓标题链，摘要取"到下一个结果之前"的那一段
  const re = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) && out.length < limit) {
    const rest = html.slice(re.lastIndex);
    const nextA = rest.search(/<a[^>]+class="[^"]*result__a/i);
    const seg = nextA >= 0 ? rest.slice(0, nextA) : rest;
    const sn = seg.match(/class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/i);
    push(m[1], m[2], sn ? sn[1] : '');
  }
  // 精简版：<a rel="nofollow" href="..." class='result-link'>
  if (!out.length) {
    const re2 = /<a[^>]+href="([^"]+)"[^>]*class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>/gi;
    let m2;
    while ((m2 = re2.exec(html)) && out.length < limit) push(m2[1], m2[2], '');
  }
  return out.slice(0, limit);
}

async function searchDdg(query, limit) {
  let html = '';
  try {
    html = await (await get('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(query), { timeout: 6000 })).text();
  } catch (e) {
    html = '';
  }
  let list = parseDdg(html, limit);
  if (!list.length) {
    // HTML 版偶尔限流，退到精简版再试一次
    const lite = await get('https://lite.duckduckgo.com/lite/?q=' + encodeURIComponent(query), { timeout: 6000 })
      .then(r => r.text()).catch(() => '');
    list = parseDdg(lite, limit);
  }
  return list;
}

/** Bing 的跳转链接里藏着原文（u=a1<base64url>） */
function decodeBing(href) {
  const m = String(href || '').match(/[?&]u=a1([^&#]+)/);
  if (!m) return href;
  try {
    let s = m[1].replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    return Buffer.from(s, 'base64').toString('utf8');
  } catch (_) { return href; }
}

/** 解析 Bing 网页版结果（免 Key，国内能通） */
function parseBingHtml(html, limit) {
  const out = [];
  const re = /<li class="b_algo"[\s\S]*?<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)<\/li>/gi;
  let m;
  while ((m = re.exec(html)) && out.length < limit) {
    const url = decodeBing(decodeEntities(m[1]));
    if (!/^https?:\/\//.test(url)) continue;
    const sn = m[3].match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    const title = stripTags(m[2]);
    if (!title) continue;
    if (out.some(x => x.url === url)) continue;
    out.push({ title: title.slice(0, 120), url, snippet: stripTags(sn ? sn[1] : '').slice(0, 240) });
  }
  return out;
}

async function searchBingHtml(query, limit) {
  const html = await (await get('https://www.bing.com/search?q=' + encodeURIComponent(query) + '&setlang=zh-Hans&cc=CN', { timeout: 10000 })).text();
  return parseBingHtml(html, limit);
}

async function searchTavily(query, limit) {
  const c = cfg();
  const res = await get('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + c.key },
    body: JSON.stringify({ query, max_results: limit, search_depth: 'basic', include_answer: false }),
    timeout: 20000
  });
  const j = await res.json();
  return (j.results || []).map(r => ({
    title: String(r.title || '').slice(0, 120),
    url: r.url,
    snippet: String(r.content || '').slice(0, 240)
  })).slice(0, limit);
}

async function searchBing(query, limit) {
  const c = cfg();
  const res = await get('https://api.bing.microsoft.com/v7.0/search?count=' + limit + '&mkt=zh-CN&q=' + encodeURIComponent(query), {
    headers: { 'Ocp-Apim-Subscription-Key': c.key },
    timeout: 15000
  });
  const j = await res.json();
  return ((j.webPages && j.webPages.value) || []).map(r => ({
    title: String(r.name || '').slice(0, 120),
    url: r.url,
    snippet: String(r.snippet || '').slice(0, 240)
  })).slice(0, limit);
}

/** 谁先给出非空结果就用谁；都空才等齐 */
function firstList(tasks) {
  return new Promise(resolve => {
    let left = tasks.length;
    let done = false;
    tasks.forEach(p => {
      Promise.resolve(p).then(list => {
        if (done) return;
        if (list && list.length) { done = true; resolve(list); return; }
        if (--left === 0) { done = true; resolve([]); }
      }).catch(() => {
        if (done) return;
        if (--left === 0) { done = true; resolve([]); }
      });
    });
  });
}

/* 这些词不参与"贴不贴题"的判定：它们几乎出现在任何结果里，拿来比等于没比 */
const NOISE = /^(今天|明天|昨天|现在|目前|当前|此刻|最新|近期|近来|今年|明年|去年|本周|本周|本月|推荐|哪个|哪家|哪款|对比|区别|怎么|如何|为什么|多少|请问|帮我|一下|什么|哪些|有没有|是不是|可以|需要)$/;

/** 把搜索词切成"实词"：去掉标点、停用词、纯数字（年份不算内容） */
function words(q) {
  return String(q || '')
    .toLowerCase()
    .replace(/[，,。？?！!、；;：:（）()"“”'']/g, ' ')
    .split(/\s+/)
    .map(s => s.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter(s => s.length >= 2 && !NOISE.test(s) && !/^\d+$/.test(s));
}

/** 一个实词在一段文字里盖住了多少（2 字的词只判在不在一块儿） */
function coverWord(w, hay) {
  if (hay.includes(w)) return 1;
  if (w.length < 3) return 0;
  let hit = 0, all = 0;
  for (let i = 0; i < w.length - 1; i++) {
    all++;
    if (hay.includes(w.slice(i, i + 2))) hit++;
  }
  return all ? hit / all : 0;
}

/**
 * 这批结果跟搜索词沾不沾边（0~1）：只要有一条贴题就算数。
 *
 * 为什么按"实词"而不是按字切：中文搜索里"今日金价"能搜回"今日头条""今日黄历"，
 * 按字切的话"今日"两个字就能骗过判定，垃圾结果混进来，模型照着它胡说。
 * 现在"金价"才是实词，"今日"是停用词——垃圾结果一条都过不了。
 */
function relevance(list, q) {
  const ws = words(q);
  if (!ws.length || !list || !list.length) return 1;   // 没有实词就没法判，不当坏人
  let best = 0;
  for (const r of list.slice(0, 5)) {
    const hay = String((r.title || '') + ' ' + (r.snippet || ''))
      .toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
    let sum = 0;
    for (const w of ws) sum += coverWord(w, hay);
    const sc = sum / ws.length;
    if (sc > best) best = sc;
  }
  return best;
}

/** 两边一起发，先回来的先记下；再多等一小会儿，等另一边也回来好比较 */
function collect(tasks, graceMs) {
  return new Promise(resolve => {
    const got = [];
    let settled = 0, timer = null, waiting = false;
    const done = () => { if (timer) clearTimeout(timer); timer = null; resolve(got); };
    for (const p of tasks) {
      Promise.resolve(p).then(list => {
        if (list && list.length) {
          got.push(list);
          if (!waiting) {
            waiting = true;
            timer = setTimeout(done, graceMs);
          }
        }
      }).catch(() => {}).then(() => {
        if (++settled === tasks.length) done();
      });
    }
  });
}

/** 从几批结果里挑最贴题的那批；都贴不上就返回空（宁可说没查到，也别喂垃圾） */
function pickBest(lists, q) {
  let best = null, bestScore = 0;
  for (const list of lists) {
    const sc = relevance(list, q);
    if (sc > bestScore) { bestScore = sc; best = list; }
  }
  /*
   * 门槛压得低（0.2）：宁可把这批"只沾一点边"的交给模型、并告诉它别硬凑，
   * 也别因为判定太严，把明明有答案的问题判成"查不到"。
   * 完全不沾边（0 分，比如"今日金价"搜回"今日头条"）照样丢。
   */
  if (!best || bestScore < 0.2) return { list: [], score: bestScore, dropped: !!best };
  return { list: best, score: bestScore, dropped: false };
}

/**
 * 站内搜：交给 lib/sites.js 进站，这里只管预算、缓存和断网。
 *
 * 空结果不进缓存：他说"绝对有这个号，你再查一遍"，得真的再去站里问一次，
 * 不能拿十分钟前那张"没有"糊回去。
 */
async function searchInSite(site, query, o) {
  const auto = !!o.auto;
  const limit = Math.max(1, Math.min(8, o.limit || 5));
  const keyword = sites.toQuery(site, query);
  const key = 's:' + site.id + ':' + keyword + ':' + limit;
  const hit = fromCache(key);
  if (hit) return hit;

  const budget = o.budget || (auto ? 9000 : 16000);
  const got = await withBudget(sites.search(site, keyword, { limit, budget }), budget);
  if (!got) {
    return {
      query: keyword, provider: site.name + '站内', site: site.id, siteName: site.name,
      results: [], near: [], error: `「${site.name}」这趟没回来`
    };
  }
  const data = {
    query: keyword,
    provider: site.name + '站内',
    site: site.id,
    siteName: site.name,
    results: got.results || [],
    near: got.near || [],
    note: got.note || '',
    url: got.url || '',
    scanned: got.scanned || '',
    blocked: !!got.blocked
  };
  if (!data.results.length) return data;   // 见上：空的别缓存
  markOk();
  return toCache(key, data);
}

/**
 * 搜索入口
 * @param {string} query
 * @param {{limit?:number, auto?:boolean, budget?:number, site?:string}} [opt]
 *   auto  —— 系统自己判断要查的：受熔断管、预算更短、失败不往缓存里写
 *   budget —— 最多等多久（毫秒）
 *   site  —— 站内搜（bilibili / weibo / zhihu / tieba / xiaohongshu / douyin / baidu / 域名）
 * @returns {Promise<{query, provider, results: Array<{title,url,snippet}>, skipped?:boolean, error?:string}>}
 */
async function search(query, opt) {
  const o = opt || {};
  const auto = !!o.auto;
  const q = String(query || '').trim().slice(0, 200);
  if (!q) return { query: '', provider: 'none', results: [] };

  /*
   * 他点名了一个站（"去B站搜""知乎上有没有"），或者搜索词里就带着站名：
   * 进站里搜。通用引擎拿"B站 Virt_Paradise"去搜，搜到的是别人转述的页面，
   * 站里那个号它压根没进去看——这就是"明明有这个号却说没有"的来路。
   */
  const site = !/https?:\/\//i.test(q)
    ? (o.site ? sites.byId(o.site) : sites.detect(q))
    : null;
  if (site) return searchInSite(site, q, o);

  const limit = Math.max(1, Math.min(8, o.limit || 5));
  const key = 'q:' + q + ':' + limit;
  const hit = fromCache(key);
  if (hit) return hit;

  // 刚连挂两次：自动查直接放弃，省得每句话都陪它等
  if (auto && cooling()) {
    return { query: q, provider: 'none', results: [], skipped: true, error: '网络这会儿不通' };
  }

  const c = cfg();
  const budget = o.budget || (auto ? 6500 : 14000);

  const run = async () => {
    /*
     * 没有 Key 时：DDG 与 Bing 网页版一起发。
     * 以前是"谁先回用谁"——快是快，但国内 DDG 常常先回来一堆不相干的东西，
     * 模型拿着"今日头条"去答"今日金价"。现在两边都收，等一下下，按贴题程度挑。
     */
    if (c.provider === 'auto' && !c.key) {
      const lists = await collect([searchBingHtml(q, limit), searchDdg(q, limit)], 900);
      const best = pickBest(lists, q);
      return {
        provider: 'auto',
        results: best.list,
        error: best.list.length ? '' : (best.dropped ? '搜到的都不贴题' : '没有搜到结果'),
        score: best.score
      };
    }

    const order = c.provider === 'auto'
      ? (c.key ? ['tavily', 'bing', 'ddg', 'bingh'] : ['ddg', 'bingh'])
      : (c.provider === 'bing' && !c.key ? ['bingh'] : [c.provider]);

    let lastErr = null;
    for (const p of order) {
      try {
        let results = [];
        if (p === 'tavily' && c.key) results = await searchTavily(q, limit);
        else if (p === 'bing' && c.key) results = await searchBing(q, limit);
        else if (p === 'ddg') results = await searchDdg(q, limit);
        else if (p === 'bingh') results = await searchBingHtml(q, limit);
        else continue;
        if (results.length) return { provider: p, results };
      } catch (e) {
        lastErr = e;
      }
    }
    return { provider: order[0], results: [], error: lastErr ? lastErr.message : '没有搜到结果' };
  };

  const got = await withBudget(run(), budget);
  if (!got) {
    // 超时：不写缓存（下次网络好了还能查），记一笔失败
    markFail();
    return { query: q, provider: 'timeout', results: [], error: `等了 ${Math.round(budget / 1000)} 秒没回来` };
  }
  if (!got.results.length) {
    markFail();
    // 明确"没有结果"（不是超时）才缓存，免得同一句话反复打人家接口
    if (!got.error || got.error === '没有搜到结果' || got.error === '搜到的都不贴题') {
      return toCache(key, { query: q, provider: got.provider, results: [], error: got.error || '没有搜到结果' });
    }
    return { query: q, provider: got.provider, results: [], error: got.error };
  }
  markOk();
  return toCache(key, { query: q, provider: got.provider, results: got.results, score: got.score });
}

/**
 * 多路搜索：先按单个关键词各搜一次，再搜组合词，最后合并去重。
 *
 * 为什么不是"拿整句搜一次"：
 *   整句里全是"有哪些""多少钱""帮我查"，引擎会按这些虚词去配；
 *   拆成实词后，单关键词保召回（别漏），组合词保准确（别跑偏）。
 *
 * @param {{queries:string[], singles?:string[], combined?:string[], keywords?:string[], display?:string}} plan
 * @param {{limit?:number, auto?:boolean, budget?:number}} [opt]
 */
async function searchMany(plan, opt) {
  const o = opt || {};
  const auto = !!o.auto;
  const limit = Math.max(1, Math.min(8, o.limit || 5));
  const qs = Array.from(new Set((plan && plan.queries) || [])).filter(q => q && q.length >= 2).slice(0, 3);
  if (!qs.length) return { query: '', queries: [], groups: [], provider: 'multi', results: [] };

  const budget = o.budget || (auto ? 7000 : 14000);
  const deadline = Date.now() + budget;
  const groups = [];

  const run = async (q) => {
    const left = deadline - Date.now();
    if (left < 1500) return;
    // 走导出表而不是本函数：测试要能把 search 换掉（换掉等于拔网线）
    const r = await module.exports.search(q, { limit, auto, budget: Math.min(left, auto ? 5000 : 8000) });
    groups.push({
      query: q,
      provider: r.provider,
      results: r.results || [],
      error: r.error || '',
      skipped: !!r.skipped
    });
  };

  // 先单个：一起发，但结果各归各的
  const singles = (plan.singles || []).filter(q => qs.includes(q));
  await Promise.all(singles.map(run));
  // 再组合（以及模型额外给的那条）
  for (const q of qs) {
    if (groups.some(g => g.query === q)) continue;
    await run(q);
  }

  const results = queryKit.merge(groups, (plan && plan.keywords) || []);
  const allSkipped = groups.length > 0 && groups.every(g => g.skipped);
  const err = results.length ? '' : (allSkipped ? '网络这会儿不通'
    : (groups.find(g => g.error && g.error !== '没有搜到结果') || {}).error || '没有搜到结果');

  return {
    query: (plan && plan.display) || qs.join(' / '),
    queries: qs,
    groups,
    keywords: (plan && plan.keywords) || [],
    provider: 'multi',
    results,
    skipped: allSkipped,
    error: err
  };
}

/* ---------------- 正文提取 ---------------- */

const PAGE_MAX = 6000;

/**
 * 抓一页正文。搜索摘要不够用时才调，且只读公开网页。
 */
async function fetchPage(url, opt) {
  const u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) throw new Error('不是可访问的网址');
  const key = 'p:' + u;
  const hit = fromCache(key);
  if (hit) return hit;

  const res = await get(u, { timeout: (opt && opt.timeout) || 14000 });
  const type = String(res.headers.get('content-type') || '');
  const raw = await res.text();
  let text = '';
  if (/json/i.test(type)) {
    try { text = JSON.stringify(JSON.parse(raw), null, 2); } catch (_) { text = raw; }
  } else if (/html|xml/i.test(type) || /<\w+[^>]*>/.test(raw.slice(0, 400))) {
    text = htmlToText(raw);
  } else {
    text = raw;
  }
  text = text.slice(0, (opt && opt.max) || PAGE_MAX);
  const titleM = String(raw).match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return toCache(key, {
    url: u,
    title: titleM ? stripTags(titleM[1]).slice(0, 120) : u,
    text
  });
}

module.exports = {
  search, searchMany, searchInSite, fetchPage, htmlToText, parseDdg, stripTags, decodeEntities, cfg,
  relevance, pickBest,
  // 测试用：看一眼熔断状态、把它清掉
  _net: net, _resetNet: () => { net.fails = 0; net.until = 0; }
};

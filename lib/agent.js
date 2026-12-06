'use strict';
/**
 * 工具调度：先判断"这句话要不要动手"，再决定"动哪几件"
 *
 * 两条路：
 *   接了大模型 —— 让模型自己说要不要调工具（JSON 计划），最多两件；该查外面时默认就查
 *   只有本地引擎 —— 走规则路由，照样能用（不联网也能查磁盘、开记事本、读文件）
 *
 * 联网不再要用户说"搜一下"：由 lib/need.js 先判"这答案在不在外面"，
 * 强信号（价格、政策、分数线、天气、新闻）就算模型没安排搜索，也补一条。
 *
 * 无论哪条路，工具结果都会以「它去做了什么」的形式流给前端，用户看得见。
 */
const tools = require('./tools');
const llm = require('./llm');
const syswin = require('./syswin');
const need = require('./need');
const sites = require('./sites');

const MAX_CALLS = 2;

/* ---------------- 该不该动手 ---------------- */

const TRIGGERS = [
  /搜一下|搜搜|查一下|查查|帮我查|帮我搜|搜索|查下|找一下|网上|联网|最新|近期|新闻|行情|多少钱|价格|官网|政策|规定|标准|论文|资料/,
  /打开|启动|开一下|帮我开/,
  /磁盘|硬盘|C 盘|C盘|D 盘|D盘|剩余空间|还剩多少|存储空间/,
  /电池|电量|充电/,
  /内存|进程|占用|卡死|卡顿/,
  /电脑配置|系统版本|什么系统|CPU|处理器|开机多久/,
  /读一下|读读|看看这个文件|分析这个文件|提取|这个文件|这份文件|附件/,
  /剪贴板|复制到/,
  /https?:\/\//i
];

function needTool(text) {
  const t = String(text || '');
  return TRIGGERS.some(re => re.test(t));
}

/* ---------------- 本地规则路由 ---------------- */

const APP_WORDS = Object.keys(syswin.APPS).sort((a, b) => b.length - a.length);
const PATH_RE = /([A-Za-z]:\\[^\s"'，。；、）)]+|\/[\w./-]{4,})/;

function searchQuery(text) {
  return String(text)
    .replace(/^(请你|你|帮我|麻烦|能不能|可以)?\s*(搜一下|搜搜|查一下|查查|搜索|查下|找一下|帮我查|帮我搜)/g, '')
    .replace(/(是什么|怎么样|如何|吗|呢|吧|呗|呀|啊|？|\?)/g, '')
    .replace(/^(一下|下)/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

/** 规则路由：不需要模型也能判断该用哪个工具 */
function route(text, opt) {
  const t = String(text || '');
  const out = [];
  const push = (name, args, why) => {
    if (out.length >= MAX_CALLS) return;
    if (out.some(x => x.name === name && JSON.stringify(x.args) === JSON.stringify(args))) return;
    out.push({ name, args, why });
  };

  // 1. 明说网址 → 读网页
  const url = t.match(/https?:\/\/[^\s"'，。；）)]+/i);
  if (url) push('web_fetch', { url: url[0] }, '你给了网址');

  // 2. 打开应用 / 定位文件
  if (/打开|启动|开一下|帮我开/.test(t)) {
    const app = APP_WORDS.find(a => t.includes(a));
    if (app) push('open_app', { app }, '你要打开' + app);
    else {
      const p = t.match(PATH_RE);
      if (p) push('open_path', { path: p[1] }, '你要打开这个路径');
    }
  }

  // 3. 硬件与系统
  if (/磁盘|硬盘|剩余空间|还剩多少|存储空间|[A-Za-z]\s?盘/.test(t)) push('disk_space', {}, '你问磁盘');
  if (/电池|电量|充电/.test(t)) push('battery', {}, '你问电量');
  if (/进程|占用|卡死|卡顿/.test(t)) push('processes', { limit: 6 }, '你问进程');
  if (/电脑配置|电脑.{0,4}配置|什么配置|系统版本|什么系统|CPU|处理器|开机多久|内存多大|内存多少/.test(t)) push('sys_info', {}, '你问机器情况');

  // 4. 读文件
  if (/读一下|读读|看看|分析|提取|总结|这个文件|这份文件|附件/.test(t)) {
    const p = t.match(PATH_RE);
    if (p) push('file_extract', { path: p[1] }, '你让我读文件');
  }

  // 5. 复制到剪贴板（要有现成的文字）
  const copy = t.match(/复制(?:这段|以下|下面)?[:：]?\s*([\s\S]{4,})$/) || t.match(/把(.{4,80}?)复制到剪贴板/);
  if (copy) push('clipboard_write', { text: copy[1].trim() }, '你要复制一段话');

  /*
   * 6. 联网搜索：放在最后，前面能本地解决的不联网。
   *    但"要不要搜"不再看有没有"搜"字——问价格、政策、分数线、天气，没带"查"也照搜。
   *    写代码、记日程、聊情绪这些 need 会判成 no，不会白跑一趟。
   */
  const o = opt || need.outside(t);
  if (!out.length && o.level !== 'no') {
    const q = (o.query || searchQuery(t)).trim();
    if (q.length >= 2) {
      push('web_search', Object.assign({ query: q, limit: 5, auto: !need.explicit(t) },
        o.site ? { site: o.site } : {}), o.why || '要查外部事实');
    }
  }
  return out;
}

/* ---------------- 模型自己决定 ---------------- */

const PLANNER = tools.spec();

/** 调度判断最多等它这么久；到点按规则走，别把首字挂在一个没准的判断上 */
const PLAN_GRACE = 2500;

/** 等一件事，但只等到 ms 为止；超时返回 null（"没赶上"，和"说不用"区分开） */
function within(p, ms) {
  if (!p || typeof p.then !== 'function') return Promise.resolve(null);
  return new Promise(resolve => {
    let settled = false;
    const timer = setTimeout(() => { if (!settled) { settled = true; resolve(null); } }, ms);
    if (timer.unref) timer.unref();
    p.then(v => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } },
      () => { if (!settled) { settled = true; clearTimeout(timer); resolve(null); } });
  });
}

/** 我上一句说了什么（"这个不是舞台剧吧"要拿它找主语） */
function lastAsstOf(st) {
  const list = (st && st.messages) || [];
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (m && m.content && m.role !== 'user') return String(m.content);
  }
  return '';
}

/** 今天几号：搜索词里"今年""最新"要有个落点 */
function todayLine() {
  const d = new Date();
  const wk = '日一二三四五六'[d.getDay()];
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日（周${wk}）`;
}

async function planWithModel(text, st, o) {
  const recent = (st.messages || []).slice(-4, -1)
    .map(m => `${m.role === 'user' ? '用户' : 'Sherlot'}：${String(m.content || '').slice(0, 120)}`).join('\n');
  const hint = o && o.check
    ? `系统初判：他在挑你上一轮说的某个说法（"这个不是舞台剧吧"）——这一趟不是问资料，是去核你说得对不对，必须搜。
搜索词就用他和你争的那个东西（名字 + 那个说法），不要搜"是不是"这种整句。`
    : o && o.site
      ? `系统初判：他点了名，要在「${o.siteName}」站里找。web_search 必须带 site:"${o.site}"，
搜索词只留要找的东西（名字/账号/关键词），别把站名写进 query——工具会进站里搜，不需要你再加 site: 语法。`
      : !o || o.level === 'low'
        ? '系统初判：这句可能要外面的事实，也可能不用——你定。'
        : `系统初判：这句的答案只可能在外面（${o.why}），除非你确定自己知道，否则就搜。`;
  const sys = `你是 Sherlot 的调度器。先判断这句话要不要去外面拿东西，再决定调哪几个工具，最多 ${MAX_CALLS} 个。
今天是 ${todayLine()}。

可用工具：
${PLANNER}

判断顺序：
1. 只要答案可能取决于"外面现在是什么样"——新闻、价格、行情、政策、规定、分数线、招生、天气、汇率、航班、比赛、产品与版本、某机构某公司的做法、某个你没见过的名字——就搜。宁可多查一次，也不要拿记忆里的旧事实糊他。
2. 他接着上一轮往下问，而上一轮答的是会变的东西（价格/日期/排名/政策）→ 重新搜，别复用上一轮的结论。
3. 一次最多 ${MAX_CALLS} 个；同一件事要两个角度才说得清，就给两条 web_search（两个不同搜索词）。
4. 不用搜的：算术、写代码、翻译润色、纯情绪、记日程或动档案、问你自己是谁。
5. 搜索词 2~5 个词，只留必要的限定（地名、年份、型号、机构名）；去掉"帮我查""请问""是什么"。
   别把今天的具体日期写进去（"今日""2026年11月26日"会让搜索引擎拿"今日"去配"今日头条"）；
   要时效就写"2026""最新"。行话要写大家常用的那个（"金价"写"黄金价格"、"软考"就写"软考"）。
6. "这个/那家/还有呢/多少钱"这种指代句，要把指的到底是什么补进搜索词（写"相机 价格"，别写"这个多少钱"）。
   工具会自己再拆一遍词、并从上下文补主语，但你先补准了，它就不用猜。

${hint}

只输出 JSON：
{"tool":[{"name":"web_search","args":{"query":"上海 2026 落户政策","limit":5},"why":"≤12字"}]}
不需要就输出 {"tool":[]}`;

  const msgs = [
    { role: 'system', content: sys },
    { role: 'user', content: (recent ? recent + '\n' : '') + '用户刚说：' + text + '\n\n要不要调工具？' }
  ];
  // 这一问只为了拿一行 JSON：模型慢就别等它，超时按规则走，别把整轮对话挂在这儿
  const raw = await llm.chat(msgs, { json: true, temperature: 0, maxTokens: 300, timeout: 12000, fast: true });
  const j = llm.parseJSON(raw) || {};
  const arr = Array.isArray(j.tool) ? j.tool : [];
  return arr
    .filter(x => x && tools.byName.has(x.name))
    .slice(0, MAX_CALLS)
    .map(x => ({ name: x.name, args: x.args && typeof x.args === 'object' ? x.args : {}, why: String(x.why || '').slice(0, 20) }));
}

/**
 * 这一轮要不要动手、动哪几件。server 只调这一个。
 *
 * 三档：
 *   no    —— 连模型都不问（省一次往返），本地规则照走
 *   high  —— 问模型；模型忘了搜也补一条，不能空手答"现在多少钱"
 *   low   —— 问模型，听它的（它说不搜就不搜）
 *
 * 没接模型时一律走规则路由，规则里同样按 need 判断要不要搜。
 */
async function decide(text, st, mood) {
  const o = need.outside(text, { lastAsst: lastAsstOf(st), mood });
  if (!llm.available() || o.level === 'no') return route(text, o);

  /*
   * 这一问挡在正文前面：模型不回话，一个字都出不来。
   * 给它一口气（2.5 秒，大约是平峰时的正常耗时），到点还没回来就按规则走——
   * 强信号（价格、政策、他点名的站）照样搜；"可能要查也可能不用"的那档先不搜，
   * 不能为了一个没准的判断把人晾在那儿。模型那头的结果照常落地，只是不再等它。
   */
  let plan = [];
  try {
    plan = await within(planWithModel(text, st, o), PLAN_GRACE);
  } catch (e) {
    console.warn('[agent] 计划失败，改用规则：', e.message);
    return route(text, o);
  }
  if (!plan) {
    // 没赶上：按"规则能确定的"办，low 档不主动联网（模型本来也可能说不用）
    const fallback = route(text, o);
    return o.level === 'high' ? fallback : fallback.filter(x => x.name !== 'web_search');
  }

  /*
   * 模型自己挑的搜索，也要标清"这一趟是系统替你查的，还是你点名的"：
   * 自动查的那条，失败时不跟用户请功，摘要没数字时还会去翻正文；
   * 点名要查的，照实说没查到。
   */
  const auto = !need.explicit(text);
  plan = plan.map(x => {
    if (x.name !== 'web_search') return x;
    const args = Object.assign({}, x.args, { auto });
    if (o.site) {
      // 模型常把整句"When在B站有没有…"塞进 query：站内搜索只留名字
      const sc = sites.byId(o.site);
      const clean = sc ? sites.toQuery(sc, String(args.query || '')) : '';
      args.query = clean && clean.length >= 2 ? clean : (o.query || String(args.query || ''));
      if (!args.site) args.site = o.site;
    }
    return Object.assign({}, x, { args });
  });

  const hasWeb = plan.some(x => x.name === 'web_search' || x.name === 'web_fetch');
  if (o.level === 'high' && !hasWeb && String(o.query || '').length >= 2) {
    // 模型判断失误：这句的答案在外面，不能让它凭记忆答
    plan = [{
      name: 'web_search',
      args: Object.assign({ query: o.query, limit: 5, auto }, o.site ? { site: o.site } : {}),
      why: o.site ? `去${o.siteName}站里找` : '这句的答案在外面'
    }]
      .concat(plan)
      .slice(0, MAX_CALLS);
  }
  if (!plan.length) {
    /*
     * 模型说不用搜。
     * low 档听它的；high 档（价格、政策、还是他点名的站）不能空手回去——
     * "不对啊，B站有这个号啊"被模型当成改口时，规则这条得兜住，真的再进站查一次。
     */
    const fallback = route(text, o);
    return o.level === 'high' ? fallback : fallback.filter(x => x.name !== 'web_search');
  }
  return plan;
}

/* ---------------- 执行 + 汇报 ---------------- */

/**
 * @param {Array} plan [{name,args,why}]
 * @param {(ev:string,data:any)=>void} send
 * @returns {Promise<{results:Array, model:string, summaries:string[]}>}
 */
async function execute(plan, send, onStep) {
  const results = [];
  for (const step of plan.slice(0, MAX_CALLS)) {
    // 每一步开工前先报一声：服务端据此把"正在联网搜索 XX"换到思考条上
    try { if (onStep) onStep(step); } catch (_) { }
    send && send('tool', { phase: 'run', name: step.name, label: (tools.byName.get(step.name) || {}).label || step.name, args: step.args, why: step.why || '' });
    const r = await tools.run(step.name, step.args);
    results.push(Object.assign({ why: step.why || '' }, r));
    send && send('tool', {
      phase: 'done', name: r.tool, label: r.label, ok: r.ok,
      summary: r.brief || r.summary, ms: r.ms
    });
    // 做出来的文件立刻亮出来，用户不用等正文
    if (r.doc) send && send('doc', r.doc);
  }
  const model = results.map(r => '【' + r.label + '】' + (r.model || r.summary)).join('\n\n');
  return { results, model, summaries: results.map(r => r.summary) };
}

/** 本地引擎看文件：至少把"我读到了什么"说清楚，别装作没看见 */
function speakFile(file, text) {
  const t = String(text || '').replace(/\r/g, '');
  const lines = t.split('\n').map(s => s.trim()).filter(Boolean);
  const nums = (t.match(/-?\d+(?:\.\d+)?/g) || []).length;
  const head = lines.slice(0, 3).join('／').slice(0, 140);
  const bits = [`《${file.name}》读完了：${file.label}，${file.chars} 字，${lines.length} 段，${nums} 个数字。`];
  if (head) bits.push('开头是：' + head);
  if (!file.ok && file.note) bits.push(file.note);
  return bits.join('\n');
}

/** 本地引擎用：把工具结果说成人话 */function speak(results) {
  const parts = [];
  for (const r of results) {
    if (r.tool === 'web_search' && r.ok) {
      const list = (r.data.results || []).slice(0, 3);
      parts.push('查到的（别人写的，我没核实过每一条）：\n' + list.map((x, i) => `${i + 1}. ${x.title}\n   ${x.snippet ? x.snippet.slice(0, 90) : x.url}`).join('\n'));
    } else if (r.tool === 'web_fetch' && r.ok) {
      parts.push(`《${r.data.title}》里读到：\n` + String(r.data.text).slice(0, 260).replace(/\n+/g, ' '));
    } else if (r.tool === 'file_extract' && r.ok) {
      const t = String(r.data.text || '').replace(/\n{2,}/g, '\n');
      parts.push(`《${r.data.name}》${r.data.label}，${r.data.chars} 字。开头是这样：\n` + t.slice(0, 300));
    } else if (r.tool === 'disk_space' && r.ok) {
      const c = (r.data.drives || []).find(x => x.primary) || (r.data.drives || [])[0];
      const advice = !c ? '' : c.usedPct >= 90 ? ' 系统盘已经很紧了，先清临时文件和旧的安装包。'
        : c.usedPct >= 75 ? ' 系统盘偏紧，别往里堆大文件了。' : ' 空间还宽裕。';
      parts.push(r.summary + '。' + advice);
    } else if (r.tool === 'battery' && r.ok) {
      parts.push(r.summary + (r.data.percent <= 25 && !r.data.charging ? '，该插电了。' : '。'));
    } else if (r.tool === 'processes' && r.ok) {
      parts.push(r.summary + '。' + (r.data.top.some(x => /chrome|msedge|firefox/i.test(x.name)) ? '浏览器吃得多，标签页该收一收了。' : ''));
    } else if (r.tool === 'sys_info' && r.ok) {
      parts.push(`${r.data.os}｜${r.data.cpu}｜内存 ${r.data.memory}｜已开机 ${r.data.uptime}。`);
    } else if (r.tool === 'open_app' && r.ok) {
      parts.push('开了。');
    } else if (r.tool === 'open_path' && r.ok) {
      parts.push('给你打开了。');
    } else if (r.tool === 'clipboard_write' && r.ok) {
      parts.push('已经放进剪贴板，Ctrl+V 就能用。');
    } else if (r.tool === 'office_make' && r.ok) {
      parts.push((r.data && r.data.opened)
        ? `做好了，《${r.data.name}》，已经用 ${r.data.app} 打开，就在你屏幕上了。`
        : `做好了，《${r.data.name}》，在 ${r.data.path}。`);
    } else if (r.tool === 'office_open' && r.ok) {
      parts.push('开好了，在你屏幕上。');
    } else if (!r.ok) {
      parts.push(r.summary + '。');
    }
  }
  return parts.join('\n\n');
}

module.exports = { needTool, decide, route, planWithModel, execute, speak, speakFile, MAX_CALLS };

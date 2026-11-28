'use strict';
/**
 * Sherlot 服务端
 *  — 零依赖：静态资源 + JSON API + SSE 流式对话
 *  — 双引擎：配了模型 Key 走大模型，没配走本地推理（比赛现场无网也能演）
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const store = require('./lib/store');
const llm = require('./lib/llm');
const prompts = require('./lib/prompts');
const detective = require('./lib/detective');
const offline = require('./lib/offline');
const reason = require('./lib/reason');
const agent = require('./lib/agent');
const tools = require('./lib/tools');
const serve = require('./lib/serve');
const proactive = require('./lib/proactive');
const push = require('./lib/push');
const extract = require('./lib/extract');
const office = require('./lib/office');
const outline = require('./lib/outline');
const planner = require('./lib/planner');
const agenda = require('./lib/agenda');
const correct = require('./lib/correct');
const doubt = require('./lib/doubt');
const vent = require('./lib/vent');
const fact = require('./lib/fact');
const need = require('./lib/need');
const ask = require('./lib/ask');
const deepen = require('./lib/deepen');
// 改口（同维度同话题取值相反）：用 cf，别和复核里那个同名变量搅在一起
const cf = require('./lib/conflict');
const persona = require('./lib/persona');
const workshop = require('./lib/workshop');
const attach = require('./lib/attach');
const verify = require('./lib/verify');
const asr = require('./lib/asr');
const mood = require('./lib/mood');
const careKit = require('./lib/care');
const platform = require('./lib/platform');
const theme = require('./lib/theme');
// 到点交付物：空着的现补、只有本地那份就让模型再细化（见 lib/payload.js）
const payload = require('./lib/payload');
// 把本地定死的事实交给模型换个人话说（见 lib/wording.js）
const wording = require('./lib/wording');
// 局域网口令：只有别人也能连进来的时候才要（见 lib/lan.js）
const lan = require('./lib/lan');
// 一键导出 data/：赛前按一下，手里有份能带走的档案（见 lib/backup.js）
const backup = require('./lib/backup');
// 应用窗口：用浏览器的 --app 模式开，没有地址栏（见 lib/shell.js）
const shell = require('./lib/shell');

/* ---- 启动参数：三个系统同一套 ----
 *   node server.js                本机可访问（默认）
 *   node server.js --lan          同一局域网的其他电脑/手机也能打开
 *   node server.js --port 8080    换端口
 *   node server.js --no-open      不自动开浏览器
 *   node server.js --offline      强制本地引擎（演示 / 断网演练，Key 不用删）
 *   node server.js --key AB12-CD34  指定局域网口令（默认自动生成、存在 config.json）
 *   node server.js --no-key       局域网模式也不要口令（谁都能看，不推荐）
 */
const ARGV = process.argv.slice(2);
if (ARGV.includes('--offline')) process.env.SHERLOT_OFFLINE = '1';
function argValue(name) {
  const hit = ARGV.find(a => a === name || a.startsWith(name + '='));
  if (!hit) return '';
  if (hit.includes('=')) return hit.slice(hit.indexOf('=') + 1);
  const i = ARGV.indexOf(hit);
  const next = ARGV[i + 1];
  return next && !next.startsWith('--') ? next : '';
}
const WANT_LAN = ARGV.includes('--lan');
const HOST = argValue('--host') || process.env.SHERLOT_HOST || (WANT_LAN ? '0.0.0.0' : '127.0.0.1');
/*
 * 要不要口令：只看"别人连得进来吗"。
 * 127.0.0.1 / ::1 是自己跟自己说话，不用输；一旦绑到 0.0.0.0 或某个网卡地址，
 * 同网段的人打开就能读到全部档案、还能替你删日程——那就得对一句。
 * --no-key 是留给"我就想在会场投影上让所有人点开看看"的，会大声提示风险。
 */
const LAN_OPEN = !!(argValue('--host') || process.env.SHERLOT_HOST) &&
  !/^(127\.0\.0\.1|::1|localhost)$/i.test(argValue('--host') || process.env.SHERLOT_HOST || '');
const NEED_KEY = (WANT_LAN || LAN_OPEN) && !ARGV.includes('--no-key');
/*
 * 本机要不要也输口令。默认不要——一个人用的盒子不该每次打开先输密码。
 * 但有两种情况这个默认不合适：共用一台电脑，或者想照着"手机那套流程"走一遍（测试也靠它）。
 */
const KEY_ALL = ARGV.includes('--key-all') || process.env.SHERLOT_KEY_ALL === '1';
// 口令在第一次真正用到时才去读/生（那时 store 已经起来了，不会在模块加载时碰磁盘）
let KEY = null;
function lanKey() {
  if (!NEED_KEY) return null;
  if (!KEY) KEY = lan.tokenOf(store, argValue('--key') || process.env.SHERLOT_KEY || '');
  return KEY;
}
// 端口会被 startServer 改（被占时换下一个），所以是 let
let PORT = Number(argValue('--port') || process.env.PORT || 7788);
const PUBLIC_DIR = path.join(__dirname, 'public');
// 上传的文件也按助手分目录
function filesDir() { return path.join(store.dirOf(store.curId()), 'files'); }

// 只允许挂"能兑现"的追问：每一种都对应一份具体交付物
const PROBE_KEYS = new Set(['school', 'stack', 'major', 'city', 'goal']);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  // 应用清单：写错类型，浏览器会当附件下载，装不到桌面
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

/*
 * 所有 JSON 都走这里。
 *
 * 档案会越攒越大（真档案 513 条线索、200 条消息，一份 /api/state 就 470KB），
 * 前端每半分钟还要拉一次。JSON 是压缩率最高的一类内容——同一个包 gzip 之后
 * 二十几 KB，省的是本机的网络栈和浏览器解析，不改变任何字段。
 * 小的响应不压：几十字节的包压完反而更大，还多一次 CPU。
 */
function json(res, code, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const ae = String((res.req && res.req.headers && res.req.headers['accept-encoding']) || '');
  const canGzip = body.length > 1024 && /\bgzip\b/.test(ae);
  const payload = canGzip ? zlib.gzipSync(body, { level: 6 }) : body;
  const head = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': payload.length,
    Vary: 'Accept-Encoding'
  };
  if (canGzip) head['Content-Encoding'] = 'gzip';
  res.writeHead(code, head);
  res.end(payload);
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const parts = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('BODY_TOO_LARGE')); req.destroy(); return; }
      parts.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(parts).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('BAD_JSON')); }
    });
    req.on('error', reject);
  });
}

/** 原始字节：语音走的是音频，不是 JSON，不能按字符串读 */
function readRaw(req, limit = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    // Content-Length 已经超了就别读完：把流放掉，让它自己流干，前端才收得到 413 而不是连接被重置
    const declared = Number(req.headers['content-length'] || 0);
    if (declared && declared > limit) {
      try { req.resume(); } catch (_) { }
      return reject(new Error('BODY_TOO_LARGE'));
    }
    let size = 0, over = false;
    const parts = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { over = true; parts.length = 0; try { req.resume(); } catch (_) { } return; }
      if (!over) parts.push(c);
    });
    req.on('end', () => over ? reject(new Error('BODY_TOO_LARGE')) : resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}

/** 语音现在的状态：给设置面板和前端判断用 */
function asrPublic(cfg) {
  const h = asr.hint(cfg);
  return {
    ready: h.ready,
    text: h.text,
    model: h.pick.model,
    baseUrl: h.pick.baseUrl,
    from: h.pick.source,
    why: h.pick.why || ''
  };
}

/**
 * 静态文件：改完文件就生效，不让人对着旧脚本调半天。
 * - HTML 不缓存，并把里面引用的 js/css 加上 ?v=<文件修改时间>，
 *   文件一变 URL 就变，浏览器不可能再拿旧的。
 * - 其余资源走 no-cache + Last-Modified：没改返回 304，改了立刻拿到新的
 *   （换形象图之后刷一下就是新图，不用清缓存）。
 */
function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('forbidden'); }

  fs.stat(file, (serr, st) => {
    if (serr || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404');
    }
    const ext = path.extname(file).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';

    // 资源没变就直接 304，省一次传输（HTML 例外，它必须每次重新解析）
    const lastMod = st.mtime.toUTCString();
    const ims = req.headers['if-modified-since'];
    if (ext !== '.html' && ims) {
      const since = Date.parse(ims);
      if (Number.isFinite(since) && Math.floor(st.mtimeMs / 1000) * 1000 <= since) {
        res.writeHead(304, { 'Cache-Control': 'no-cache', 'Last-Modified': lastMod });
        return res.end();
      }
    }

    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('404');
      }
      let body = data;
      if (ext === '.html') body = Buffer.from(stampAssets(data.toString('utf8')), 'utf8');
      res.writeHead(200, {
        'Content-Type': type,
        'Cache-Control': ext === '.html' ? 'no-store' : 'no-cache',
        'Last-Modified': lastMod
      });
      res.end(body);
    });
  });
}

/** 把 html 里的 /js/x.js、/css/x.css 补上 ?v=<修改时间>，改一次文件换一次地址 */
function stampAssets(html) {
  const ver = rel => {
    try { return String(Math.floor(fs.statSync(path.join(PUBLIC_DIR, rel)).mtimeMs)); } catch (_) { return '0'; }
  };
  return html
    .replace(/(["'])(\/js\/[\w.-]+\.js)\1/g, (m, q, p) => q + p + '?v=' + ver(p.slice(1)) + q)
    .replace(/(["'])(\/css\/[\w.-]+\.css)\1/g, (m, q, p) => q + p + '?v=' + ver(p.slice(1)) + q);
}

/* ------------------------------------------------------------------ */
/* 对话                                                                */
/* ------------------------------------------------------------------ */

function sse(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  if (res.socket) res.socket.setNoDelay(true);
  let closed = false;
  res.on('close', () => { closed = true; });
  return (event, data) => {
    if (closed || res.writableEnded) return;
    try { res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'); } catch (_) { closed = true; }
  };
}

/** 日志里用的短时间戳：11/26 15:00 */
function stampOf(v) {
  const d = new Date(v);
  if (isNaN(d.getTime())) return String(v);
  const p = x => String(x).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 模型给的时间，得对得上他原话。
 *
 * 模型偶尔会把「下午三点」写成 03:00、「今晚八点」落到 08:00、
 * 把「明天」算成今天——到点一响就是假的。
 * 也可能他根本没说几点，模型自己替他挑了个 9:00：那不是记错时间，
 * 是记了一个他没说过的时刻。
 *
 * 原话就在手边，本地解析器逐字读它，比模型稳。所以落库前对一次表：
 *   对得上     原样放行
 *   读出了钟点 用本地的（fix）
 *   只读出哪天 按整天记着、不响铃，等他自己给钟点（vague）
 */
function auditReminderTime(r, text, send) {
  if (!r || !text) return r;
  if (!r.vague && !r.dueAt) return r;
  let a = null;
  try { a = offline.auditWhen(text, r.title, r.dueAt, new Date()); }
  catch (e) { return r; }
  /*
   * 模型标成"待定"的（vague），本来整条都不该再验——占位不响铃，改它没意义。
   * 除非这句话是期限（"下周一之前"）：那是他要它响的全天，不是"等他说钟点"。
   * 模型判错了这一档，就按期限订正，别让一条死线安静地挂在日历上。
   */
  if (r.vague) {
    if (!(a && a.allDay)) return r;
    const to = a.dueAt || r.dueAt;
    if (!to) return r;
    return Object.assign({}, r, {
      dueAt: to, untilAt: null, vague: false,
      allDay: true, deadline: a.deadline || null,
      leadMinutes: 0, leadAsked: true
    });
  }
  if (!a || a.action === 'ok') {
    // 时间对得上，但"要写三天"这种尾巴模型常常漏——本地认出来了就补上
    const patch = {};
    if (a && a.untilAt && !r.untilAt) patch.untilAt = a.untilAt;
    /*
     * 期限（"下周一之前"）：模型可能正好写了 20:00，但不会标"整天"。
     * 这一档的三样（全天 / 期限原话 / 到点就提）本地补齐，别只改时间不改读法。
     */
    if (a && a.allDay && !r.allDay) {
      Object.assign(patch, { allDay: true, deadline: a.deadline || null, leadMinutes: 0, leadAsked: true });
    }
    return Object.keys(patch).length ? Object.assign({}, r, patch) : r;
  }

  if (a.action === 'fix') {
    console.warn('[agenda] 时间按原话订正：' + stampOf(r.dueAt) + ' → ' + stampOf(a.dueAt) + '｜' + r.title);
    const fixed = Object.assign({}, r, { dueAt: a.dueAt });
    if (a.allDay) {
      // 期限：整天的事，不留"到哪天结束"的尾巴，也不写某个钟点
      Object.assign(fixed, {
        allDay: true, deadline: a.deadline || null,
        leadMinutes: 0, leadAsked: true, vague: false, untilAt: null
      });
      return fixed;
    }
    // 跨天的事：本地认出了终点就用本地的；没认出就别动模型给的尾巴
    if (a.untilAt) fixed.untilAt = a.untilAt;
    // 尾巴跑到开头前面去了（改期改错了方向）：这条尾巴没有意义
    if (fixed.untilAt && new Date(fixed.untilAt).getTime() <= new Date(fixed.dueAt).getTime()) {
      delete fixed.untilAt;
    }
    return fixed;
  }

  /*
   * 「明天交报告」——日子他给了，钟点他没给。
   * 按整天记着：日历上占住那天，到点不响铃。等他自己说"下午三点"。
   */
  if (send) {
    send('notice', {
      text: '「' + String(r.title || '').slice(0, 20) + '」这句里没说几点，我先按整天记着，不响铃——想定几点，跟我说一声。'
    });
  }
  return Object.assign({}, r, {
    dueAt: a.dueAt,
    untilAt: null,
    vague: true,
    leadMinutes: null,
    leadAsked: true,
    payload: null,
    payloadStatus: 'idle'
  });
}

/**
 * 把一次分析结果落库并推给前端（本地/大模型共用）
 * 顺序很重要：先推"拆词 + 分路 + 合流"让推理台立刻亮起来，
 * 再一条条盖线索章，最后挂追问卡。
 */
/**
 * 上一句问过的"还想知道"（打什么球、明天几点、什么水平）：他答一句就补一格。
 *
 * 答上来的进侦探档案（线索），答到时间的那条顺手落进日历；
 * 他要是不接这个话茬、或者干脆在说别的事，这一问当场作废——
 * 绝不拿一句追问把他后面的话堵住（这条是"哪一条？"死循环留下的教训）。
 *
 * 返回 null 表示"没答，接着往下走"；返回 { asst } 表示这一轮到此为止。
 */
async function answerDeep(text, send, st, mm, at) {
  // 这一轮他答的可能只是"下午四点"：判"这是不是一件事"要看他最初那句话
  const src = String(st.deep.src || '') || text;
  const d = deepen.turn(st.deep, text, at || new Date(), st);
  if (!d) {
    store.clearDeep();
    return null;
  }
  // 答上了（或还要再问一轮）才算问过；一句作废的不算，下次同话题还能再问
  store.clearDeep({ keepTopic: !!d.session || (d.clues || []).length > 0 });
  if (d.mute) store.muteDeep(d.mute);
  if ((d.clues || []).length || d.reminder) {
    await applyAnalysis({
      text, keywords: [], branches: [], cross: [], deep: [],
      clues: d.clues || [],
      reminders: d.reminder ? [d.reminder] : []
    }, send, st, { text, engine: 'local', agendaText: src, mood: mm });
  }
  if (d.session) store.setDeep(d.session);
  const asst = d.line ? await speakLine(d.line, send, st, { about: text }) : null;
  send('done', { state: store.publicState() });
  return { asst };
}

async function applyAnalysis(a, send, st, ctx) {
  const text = (ctx && ctx.text) || '';
  // 判断"这是不是日程"用带上下文的那句，写入档案的仍是用户原话
  const judgeText = (ctx && ctx.agendaText) || text;
  const engine = (ctx && ctx.engine) || 'local';

  if (a.keywords && a.keywords.length) {
    send('reasoning', {
      text,
      keywords: a.keywords,
      branches: a.branches || [],
      cross: a.cross || [],
      deep: a.deep || []
    });
    await sleep(140); // 留一口气，让前端把拆词动画走完
  }

  const clueIds = [];
  /*
   * 改口这条线索由本地内核给（模型不知道旧账原来记的是什么，也不会自己改）。
   * 本地引擎那条路已经在 a.clues 里带上了（replaces 非空），这里只补模型那条路。
   */
  if (ctx && ctx.conflict) {
    const list = Array.isArray(a.clues) ? a.clues.slice() : [];
    if (!list.some(c => c && c.replaces)) list.push(cf.clueFor(ctx.conflict, text || ctx.text));
    a.clues = list;
  }
  for (const c of (a.clues || [])) {
    /*
     * 模型有时会把他的反驳原样收成线索："我没说自己能吃辣啊" →
     * 一条标题就叫「我没说自己能吃辣啊」的偏好，置信度还很高。
     * 那不是他的口味，是他在说"你记岔了"。这种不收。
     */
    if (!doubt.clueOk(c)) continue;
    const { clue, isNew } = store.mergeClue(c);
    clueIds.push(clue.id);
    send('clue', { clue, isNew });
    await sleep(70);
  }

  /*
   * 已经确认过的事，这一次又被推到 / 又被他提到：只加一次印证（可信度上去），
   * 不再往档案里添第二条。本地内核给的是话题名，不是线索。
   */
  if ((a.corroborate || []).length) store.corroborate(a.corroborate);

  if (a.mood || a.summary) {
    st.insight = {
      mood: a.mood || st.insight.mood,
      summary: a.summary || st.insight.summary,
      at: store.nowISO()
    };
    store.save();
    send('insight', st.insight);
  }

  if (clueIds.length) {
    const lastUser = [...st.messages].reverse().find(m => m.role === 'user');
    if (lastUser) {
      lastUser.clues = Array.from(new Set([...(lastUser.clues || []), ...clueIds]));
      store.save();
      send('user_clues', { messageId: lastUser.id, clues: lastUser.clues });
    }
  }

  // 追问：只挂一张，且不会追着同一件事问第二遍。
  // 情绪很重或危机时不挂——他刚说"撑不住了"，你转头问"哪个方向"，那口气就断了。
  const noProbe = ctx && ((ctx.mood && (ctx.mood.crisis.hit || ctx.mood.level === 'heavy')) || ctx.vent || ctx.fact || ctx.push);
  let probe = null;
  if (!noProbe && a.probe && a.probe.question && PROBE_KEYS.has(a.probe.key)) {
    // 模型不一定给出"这是调研报告还是学位论文"，用本地词表补上，
    // 否则追问换来的模板会一律按学位论文发
    if (!a.probe.kind || !a.probe.city) {
      const local = reason.extractKeywords(text);
      const art = local.find(k => k.type === 'artifact');
      const place = local.find(k => k.type === 'place');
      if (!a.probe.kind && art && art.meta.kind) a.probe.kind = art.meta.kind;
      if (!a.probe.city && place && place.meta.city) a.probe.city = place.meta.city;
    }
    if (!a.probe.meta) a.probe.meta = {};
    if (a.probe.key === 'school') {
      a.probe.meta.city = a.probe.meta.city || a.probe.city || '';
      a.probe.meta.kind = a.probe.meta.kind || a.probe.kind || '';
    }

    const openProbes = (st.probes || []).filter(p => p.status === 'open');
    // 还有一张没答的卡挂着，就别再堆一张（超过 30 分钟的旧卡视为已过期）
    const freshOpen = openProbes.some(p => Date.now() - new Date(p.at || p.createdAt).getTime() < 30 * 60000);
    const dup = (st.probes || []).some(p => p.key === a.probe.key && p.status === 'answered'
      && Date.now() - new Date(p.at).getTime() < 36e5);
    if (!dup && !freshOpen) {
      probe = store.addProbe(a.probe);
      if (probe) send('probe', { probe });
    }
  }

  // 落一条推理记录（推理台用的完整快照）；这句话没拆出词就不占位置
  let rsn = null;
  if ((a.keywords || []).length) {
    rsn = store.addReasoning({
      text, engine,
      messageId: (() => { const u = [...st.messages].reverse().find(m => m.role === 'user'); return u ? u.id : null; })(),
      keywords: a.keywords || [],
      branches: (a.branches || []).map(b => Object.assign({}, b, {
        clueId: (() => {
          const t = String(b.title || '').slice(0, 10);
          const c = (st.clues || []).find(x => x.title.startsWith(t));
          return c ? c.id : null;
        })()
      })),
      cross: a.cross || [],
      deep: a.deep || [],
      probe
    });
  }
  if (rsn) send('reasoning_done', { reasoning: rsn });

  /*
   * 日程：模型偶尔会把"今天好累""明天有组会"也当成日程，或者同一件事每轮都报一遍。
   * 落库前统一过闸：不是安排的不记，已经记过的就地改期，不新增。
   *
   * 还有一处必须兜住：模型可能只顾着接情绪，把同一句里的日程漏了。
   * 情绪被听见了、事情没记上，是这轮最常见的"多任务互相覆盖"。
   * 所以模型没给 reminders 时，让本地内核再判一次；判得出来就补一条。
   */
  let remList = Array.isArray(a.reminders) ? a.reminders.slice() : [];
  // 真记下了一条日程，就说明"还等他补时间"的那条已经过去了，别再挂着
  if (remList.length && store.get().pending) store.clearPending();
  if (!remList.length && text) {
    /*
     * 指代上一句的说法（"把这一项也计入日程中"）自己不带时间，
     * 要记的是上文那件事；不然本地兜底也解析不出东西，只能干看着。
     */
    const pointing = judgeText && judgeText !== text && agenda.POINT_BACK.test(text);
    const src = pointing ? String(judgeText).split('｜')[0] : text;
    const local = offline.remindersOf(src, new Date());
    if (local.length) {
      remList = local;
      // 指代上一句时补的是同一件事，别再说"又记了一件新的"
      if (!pointing) send('notice', { text: '这句里还交代了一件事，我单独记下了。' });
    }
  }
  const taken = [];
  /*
   * 「三周后交报告」：这句话的时间只到"一段"这一级，不是一个日子。
   * 模型（或任何一层）要是已经把它折算成了某天，在这儿拉回来：
   * 按他说的那一段占住，标成"还没定"，别拿一个自己算出来的日期去响铃。
   * 只看他这一句（text）——补时间那一轮 text 是"12月17号十点"，
   * 别拿上文的"三周后"把刚定下来的日子又推回一段里去。
   */
  const fuzzy = text ? offline.fuzzyWindowOf(text, new Date()) : null;
  for (const raw of remList) {
    let r = fuzzy ? Object.assign({}, raw, {
      dueAt: fuzzy.from.toISOString(),
      untilAt: fuzzy.to.toISOString(),
      vague: true,
      payload: null,
      leadMinutes: null,
      leadAsked: true
    }) : raw;
    /*
     * 一段事（"写三天""25号到30号出差"）模型常常只写开头那一刻，把时长丢了。
     * 只看他这一句，把终点补回来——不然日历只标第一天，到点也只响一个点。
     * 只补唯一的一条：一句话里两件事时，终点属于哪件说不准。
     */
    if (!r.vague && r.dueAt && !r.untilAt && remList.length === 1 && text) {
      const end = offline.spanEnd(text, new Date(r.dueAt), new Date());
      if (end) r.untilAt = end.toISOString();
    }
    // 时间和他原话对不上（算错钟点 / 算错日子 / 替他挑了个他没说的钟点）→ 在这儿拦住
    r = auditReminderTime(r, text, send);
    const v = agenda.judge(judgeText, r, [...(st.reminders || []), ...taken], new Date());
    if (!v.ok) {
      console.warn('[agenda] 没记这条：' + v.reason + '｜' + r.title);
      continue;
    }
    // 同一句话里两件事互相判重（模型偶尔把一件拆成两条）：只刷新卡片，不再新增
    if (v.dup === 'skip') {
      send('reminder_update', { reminder: v.item });
      continue;
    }
    // 这句里说了"提前一小时"就用他说的；没说就留空，回头问他一句
    const saidLead = agenda.leadOf(judgeText);
    const lead = (r.leadMinutes === undefined || r.leadMinutes === null)
      ? saidLead
      : agenda.clampLead(r.leadMinutes);
    const hasPayload = !!r.payload;
    const item = store.addReminder(Object.assign({}, r, {
      // 模型给的类别只当"猜"：本地的词表和学过的说法先说话，认不出才轮到它
      catGuess: r.cat,
      cat: undefined,
      leadMinutes: lead,
      leadAsked: lead != null ? true : !!r.leadAsked,
      /*
       * 交付物状态三种：
       *   local      —— 本地按这件事拆的（能用，模型在线时还能再细化）
       *   ready      —— 模型按他这个人写的，成品
       *   generating —— 还没有，等下面补
       * 别把 local 一律抬成 ready，抬了模型就再也没机会接手。
       */
      payloadStatus: r.vague ? 'idle'
        : (hasPayload ? (r.payloadStatus === 'local' ? 'local' : 'ready') : 'generating')
    }), { settle: !!(ctx && ctx.settle) });
    taken.push(item);
    // 他给了具体时间：之前占着这一天的那条已经被收走了，让前端把日历上的格子撤掉
    if (item.__absorbed) {
      for (const id of item.__absorbed) send('reminder_remove', { id });
    }
    const dup = item.__dup;
    if (dup === 'skip') {
      // 同一件事、同一个时间：这条早就记着了，只把卡片刷新一下
      send('reminder_update', { reminder: item });
      // 早就记着的那条要是还空着（老版本卡的 generating），趁这一轮补上
      await payload.ensure(item, st, send);
      continue;
    }
    send(dup === 'update' ? 'reminder_update' : 'reminder', { reminder: item });
    // 还没定提前量：问一句。只问一次，问过就不再缠着。
    // 预测性日程不问——它连几点都还没定，问"提前多久"没有意义。
    if (item.leadMinutes == null && !item.leadAsked && !item.vague) {
      store.updateReminder(item.id, { leadAsked: true });
      const opts = agenda.leadOptions(item.dueAt);
      send('ask_lead', {
        reminder: item,
        options: opts.map(m => ({ minutes: m, label: agenda.leadText(m) }))
      });
    }
    /*
     * 交付物：'local' 是落库时按类别现拆的那一份（能看、能用），但不是终点——
     * 模型在线时按他这个人再细化一层；空着的（generating）就在这儿补上。
     */
    await payload.ensure(item, st, send);
  }
  // 这一轮落了新日程：挂在同一件事上的旧问法该收了，别再追着问
  store.syncPending();
}

/** 把本地引擎的一句话拆解成统一的分析结构（模型失败时兜底） */
function localAnalysis(text, st, opt) {
  const r = offline.respond(text, st, opt);
  const rs = r.reasoning || { keywords: [], branches: [], cross: [], probe: null };
  return {
    text: r.text,
    keywords: rs.keywords || [],
    branches: rs.branches || [],
    cross: rs.cross || [],
    deep: rs.deep || [],
    clues: r.clues || [],
    // 被"已经确认过"挡下的推断：不新增条目，只给原条加一次印证
    corroborate: r.corroborate || [],
    probe: rs.probe || null,
    reminders: r.reminders || [],
    pending: r.pending || null,
    mood: r.mood,
    summary: r.summary
  };
}

/**
 * 日程判定的上下文
 *
 * 上一条我要是刚问过"几点"或"要做什么"，他回一句"明天九点"或"交报告"是完全正常的，
 * 但单看这半句既没有动作也没有事项，会被闸门当成闲聊。这时把上一轮那句接上再判——
 * 只接一轮，免得把前几天的话也拖进来。
 */
function agendaContext(text, st) {
  return agenda.contextFor(text, (st && st.messages) || []);
}

/** 把上传的文件读成模型能吃的上下文；重启后内存里的正文没了，就从磁盘再解一次 */
function fileContext(file, fileId, opt) {
  if (!file) return '';
  let text = store.getFileText(fileId);
  if (text == null && file.path) {
    try {
      const r = extract.extractFile(file.path);
      if (r.ok) text = r.text;
    } catch (_) { }
  }
  return attach.context(file, text, opt);
}

/** 每条消息的反馈 + 现在还能为他做什么，一起推给前端 */
function emitServe(send, st, ctx) {
  // 工坊里不谈"我能为你做什么"：这是干活的地方，不是推销画像的地方
  if ((ctx && ctx.ws) || store.isWorkshop()) return;
  const fb = serve.feedback({
    analysis: ctx.analysis,
    toolResults: ctx.toolResults,
    payload: ctx.payload,
    probe: ctx.probe,
    file: ctx.file,
    docs: ctx.docs
  });
  if (fb && ctx.asst) {
    // 旁路里不写档案：反馈条只活在前端这一屏
    if (!store.isEphemeral()) {
      ctx.asst.feedback = fb;
      store.save();
    }
    send('feedback', { messageId: ctx.asst.id, feedback: fb });
  }
  if (!store.isEphemeral()) {
    if (ctx.push) {
      const card = proactive.card(ctx.push);
      st.servePush = Object.assign({}, card, { at: store.nowISO() });
      store.save();
    }
    // 这一轮没东西递也不急着撤：上一件留着，serveView 那边 12 小时后自然不摆
  }
  const v = serveView(st);
  if (v.actions.length || v.push) send('serve', { actions: v.actions, push: v.push });
}

/**
 * 侧栏此刻该显示什么：这一轮递出去的那件东西排第一。
 * 侧栏里原来那条"想吃点什么"是同一件事的弱版本，推送来了就别重复推销。
 * 超过 12 小时的那张不再摆着——昨天推的店，今天看着像没在听人说话。
 */
function serveView(st) {
  const sp = st && st.servePush;
  const push = (sp && (Date.now() - new Date(sp.at || 0).getTime()) < 12 * 3600e3) ? sp : null;
  const acts = serve.actions(st).filter(a => !(push && /^taste/.test(push.key) && a.key === 'taste-pick'));
  return { actions: acts, push };
}

/**
 * 这句话是不是在要一份文件？是就直接做出来、用 Office 打开
 * 内容取他刚看到的那份正文——所以文件跟他屏幕上读到的一字不差，
 * 不会出现"正文一套、文件另一套"。
 */
async function maybeProduce(text, send, st, ctx) {
  // 旁路：不做自动交付。文件一出来就要登记进 docs，那是档案的一部分
  if (store.isEphemeral()) return null;
  const want = office.wanted(text);
  if (!want) return null;
  if (ctx.docs && ctx.docs.length) return null;   // 工具已经做过了，别重复出文件

  let src = null;
  if (want.fromPrevious) {
    const prev = (store.visibleMessages() || []).slice().reverse()
      .find(m => m.role === 'sherlot' && m.id !== (ctx.asst && ctx.asst.id) && String(m.content || '').length > 40);
    if (prev) {
      // 标题跟着"那一轮他提的要求"走，比拿小节标题当文件名像话
      const users = (store.visibleMessages() || []).filter(m => m.role === 'user');
      let title = (prev.payload && prev.payload.title) || '';
      for (let i = users.length - 1; i >= 0 && !title; i--) {
        if (String(users[i].content || '').trim() !== text) title = planner.topicOf(users[i].content);
      }
      src = { text: prev.content, payload: prev.payload, title };
    }
  }
  if (!src && ctx.asst) {
    const content = String(ctx.asst.content || '');
    if (content.replace(/\s/g, '').length >= 60) {
      src = { text: content, payload: ctx.payload, title: (ctx.payload && ctx.payload.title) || planner.topicOf(text) };
    }
  }
  if (!src) {
    // 他要文件，我却只有两行话——说清楚缺的是内容，不是能力
    send('notice', { text: '要做成文件得先有正文：这句我只写了几行，凑不成一篇。配个模型 Key，我能写满再交给你。' });
    return null;
  }

  const label = (office.KIND[want.kind] || office.KIND.word).label;
  send('notice', { text: '正在做成 ' + label + '…' });
  try {
    const spec = office.specFrom(src, want.kind);
    const rec = await office.produce({ kind: want.kind, spec, messageId: ctx.asst && ctx.asst.id });
    const doc = office.pub(rec);
    ctx.docs.push(doc);
    if (ctx.asst) {
      ctx.asst.docs = (ctx.asst.docs || []).concat([doc]);
      store.save();
    }
    send('doc', doc);
    return doc;
  } catch (e) {
    console.warn('[office]', e.message);
    send('notice', { text: '做成文件没成功：' + e.message });
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* 解题复核：先算一遍，再验一遍                                        */
/* ------------------------------------------------------------------ */

/** 工坊的采样温度：解题要的是准，不是花 */
function tempFor(wsm) {
  if (!wsm) return 0.85;
  return wsm.id === 'solve' ? 0.2 : 0.55;
}

/** 给前端与存档的瘦身版结论（别把整段复核原文塞进 state） */
function packVerify(v) {
  if (!v) return null;
  const out = {
    status: v.status,
    answer: v.answer || '',
    draftAnswer: v.draftAnswer || '',
    reviewAnswer: v.reviewAnswer || '',
    answerMismatch: !!v.answerMismatch,
    conflict: !!v.conflict,
    conflictValues: (v.conflictValues || []).slice(0, 4),
    unified: v.unified || null,
    verdict: v.verdict || 'none',
    confidence: v.confidence || 0,
    issues: (v.issues || []).slice(0, 6),
    checks: (v.checks || []).slice(0, 6),
    local: v.local || null,
    headline: v.headline || verify.headline(v)
  };
  return out;
}

/**
 * 复核一份草稿。
 * 返回 { asst, verify }：asst 可能是重写后的新消息，也可能还是原来那条。
 */
async function reviewSolve(opts) {
  const { question, draft, asst, send, st, wsm } = opts;
  // 复核要再算一遍，得几秒。先给界面一个"正在复核"的交代，别让人以为卡住了
  send('verify', { phase: 'reviewing', messageId: asst.id });

  // 先收拢答案，再复核。模型最常见的翻车不是算错，是"开头报一个、后面改口却没回去改"——
  // 复核只认答案行，开头那句没被认作答案，正文里更晚的结果又没被采纳，两个答案就都留在了屏幕上。
  const uni = verify.unifyAnswer(draft);
  let work = draft;
  if (uni.changed) {
    work = uni.text;
    store.patchMessage(asst.id, { content: work });
    send('answer_fix', {
      messageId: asst.id,
      content: work,
      from: uni.from || '',
      to: uni.value || '',
      corrected: !!uni.corrected
    });
  }
  // 用原稿判"前后打架"：收拢之后就看不出它曾经改过口了
  const conflict = verify.conflictOf(draft);

  const audit = verify.audit(work);
  const draftAns = verify.extractAnswer(work);

  // 没有模型 Key 的情况不会走到这里；走到这儿就说明能真的复核
  let review = null;
  const sys = '你是严格的阅卷人。只输出一个 JSON 对象，不要解释文字，不要代码围栏。';
  const ask = (json) => llm.chat([
    { role: 'system', content: sys },
    { role: 'user', content: verify.reviewPrompt({ question, draft: work, audit }) }
  ], { temperature: 0, maxTokens: 1600, json, timeout: 120000 });

  try {
    let raw = '';
    try {
      raw = await ask(true);
    } catch (e) {
      // 有的兼容网关不吃 response_format，换纯文本再来一次
      if (e.status === 400) raw = await ask(false);
      else throw e;
    }
    review = verify.parseReview(raw);
    if (!review) console.warn('[verify] 复核结果不是合法 JSON，按"未验住"处理');
  } catch (e) {
    console.warn('[verify] 复核失败：', e.message);
  }

  const v = verify.merge({
    audit,
    review,
    draftAnswer: draftAns.answer,
    conflict,
    unified: uni.changed ? { from: uni.from || '', to: uni.value || '', corrected: !!uni.corrected } : null
  });
  v.headline = verify.headline(v);

  if (v.status === 'bad') {
    // 先把"这份作废"摆到明面上，再重写——不能让错的答案留在那儿像没事一样
    const packed = packVerify(v);
    store.patchMessage(asst.id, { verify: packed });
    store.markSuperseded(asst.id, v.conflict ? '同一份解答里有两个答案' : (v.answerMismatch ? '复核答案不一致' : '复核发现错误'));
    send('verify', { status: 'bad', supersede: true, messageId: asst.id, verify: packed });
    try {
      // 把"打架"这条也交给重写：光改答案行不够，正文里那句错的也得一起改掉
      const brief = {
        answer: v.answer,
        issues: v.issues,
        checks: v.checks,
        confidence: v.confidence
      };
      const r = await rewriteSolve({ question, draft: work, review: brief, audit, send, st, wsm, reviewAnswer: v.answer });
      return { asst: r.asst, verify: r.verify };
    } catch (e) {
      console.error('[verify] 重写失败：', e.message);
      const fallback = Object.assign({}, packVerify(v), {
        status: 'bad',
        headline: v.answer ? '已作废 · 复核给出的答案：' + v.answer : '已作废 · 复核认为原答案不对'
      });
      store.patchMessage(asst.id, { verify: fallback });
      send('verify', { status: 'bad', messageId: asst.id, verify: fallback, note: '重写没成功' });
      return { asst, verify: v };
    }
  }

  // ok / unsure：草稿留着，把结论钉在它身上
  const packed = packVerify(v);
  store.patchMessage(asst.id, { verify: packed });
  send('verify', { status: v.status, messageId: asst.id, verify: packed });
  return { asst, verify: v };
}

/** 带着"错在哪"重做一份，交能直接抄的 */
async function rewriteSolve(opts) {
  const { question, draft, review, audit, send, st, wsm, reviewAnswer } = opts;
  send('rewrite_start', { why: '复核没通过，重新算一遍' });

  const sys = prompts.buildWorkshop(st, wsm, { toolBlock: '', fileBlock: '' });
  const user = verify.rewritePrompt({
    question,
    draft,
    review: review || { answer: reviewAnswer || '', issues: [] },
    audit,
    format: workshop.format('solve')
  });

  let full = '';
  await llm.stream(
    [{ role: 'system', content: sys }, { role: 'user', content: user }],
    d => { full += d; send('delta', { text: d }); },
    { temperature: 0.15, timeout: 150000 }
  );
  if (!full.trim()) throw new Error('重写返回空');

  // 重写也可能"说一套、留一套"：再收拢一次，保证交出去的那份只有一个答案
  const uni2 = verify.unifyAnswer(full);
  const body = uni2.changed ? uni2.text : full;
  const conflict2 = verify.conflictOf(full);

  // 重写也要过一遍本地算术：改了还错，就如实说"重写后仍不成立"，不能再吹一次
  const audit2 = verify.audit(body);
  const ans2 = verify.extractAnswer(body);
  const v2 = {
    status: 'fixed',
    answer: ans2.answer || reviewAnswer || '',
    draftAnswer: verify.extractAnswer(draft).answer,
    reviewAnswer: reviewAnswer || '',
    answerMismatch: false,
    conflict: conflict2.conflict,
    conflictValues: conflict2.values,
    unified: uni2.changed ? { from: uni2.from || '', to: uni2.value || '', corrected: !!uni2.corrected } : null,
    verdict: 'correct',
    confidence: review ? review.confidence : 0.5,
    issues: review ? (review.issues || []).filter(x => !x.falseAlarm) : [],
    checks: review ? review.checks : [],
    local: { total: audit2.total, pass: audit2.pass, fail: audit2.fail, skip: audit2.skip, hardFail: audit2.hardFail, softFail: audit2.softFail, failures: audit2.failures }
  };
  v2.headline = (audit2.hardFail || 0) > 0
    ? '已重写 · 但仍有算式算错，务必自己核一遍'
    : (conflict2.conflict
      ? '已重写 · 但这份里仍有两处不同答案，请只认最后那行'
      : (v2.answer ? '已重写 · 答案 ' + v2.answer : '已重写'));

  const asst2 = store.addMessage({
    role: 'sherlot',
    content: body,
    engine: 'llm',
    verify: packVerify(v2)
  });
  send('message', { message: asst2 });
  send('verify', { status: v2.status, messageId: asst2.id, verify: packVerify(v2) });
  return { asst: asst2, verify: v2 };
}

/**
 * 这一轮给模型的情绪块。
 * 旁路（本子合上）里不带任何旧事——但很重或危机时不能装没看见，
 * 只给"怎么接住"，不给"他以前怎样"。
 */
function careBlockOf(mm, st, eph, text) {
  // 他这句是在求一句人话（"你不问问我哪天体测吗"）：把"该问哪一句"写进提示词，
  // 模型就不会拿"我查一下"或一串建议去接。
  const asking = careKit.read(text);
  const extra = asking.hit ? '\n\n' + careKit.block(asking) : '';
  if (!mm || !mm.hit) return extra.trim();
  if (!eph) return mood.brief(mm, st, { trend: mm.trend }) + extra;
  if (mm.crisis.hit || mm.level === 'heavy') return mood.brief(mm, { clues: [] }, {}) + extra;
  return extra.trim();
}

/** 危机兜底：模型没给求助渠道时，用一张卡补上，不让它停在"我很难过" */
function markSafety(asst, mm, send) {
  if (!asst || !mm || !mm.crisis.hit) return;
  const hasHotline = /12356|120|110|心理援助/.test(asst.content);
  store.patchMessage(asst.id, { safety: true });
  send('safety', {
    messageId: asst.id,
    hasHotline,
    hotline: mood.SAFETY.hotline,
    text: mood.SAFETY.text
  });
}

async function llmTurn(text, send, st, ctx) {
  const eph = !!(ctx && ctx.eph);
  const wsm = (ctx && ctx.ws) ? workshop.get(ctx.ws) : null;
  const mm = (ctx && ctx.mood) || null;
  const care = careBlockOf(mm, st, eph, text);
  /*
   * 主动服务：他说"心情不太好"，档案里记着「嗜甜」「在上海」——
   * 那就别只给一句安慰，把具体的东西摆上来。本地引擎那条路同理（offline.respond）。
   * 旁路和工坊不推：一个不记档案，一个只干活。
   */
  const push = (ctx && ctx.push) || null;
  const pushBlock = push ? proactive.block(push) : '';
  // 旁路取这一轮的临时对话；工坊取本模块自己的对话；两者都不带旧档案
  const src = eph ? store.ephMessages() : store.visibleMessages();
  const history = src.slice(-10).map(m => ({
    role: m.role === 'user' ? 'user' : 'assistant',
    content: m.content
  }));
  const limit = wsm ? 12000 : 6000;
  const file = ctx && ctx.file;
  // 追问由本地内核先定（几毫秒），这样正文里问的那一句和卡片上的一致
  const pre = (eph || wsm) ? null : reason.reason(text, st);

  // 图片：能附就真的附上去，让它直接看图；附不上去就明说"没看到图"
  const img = (file && attach.isImage(file))
    ? attach.withImage(history, file)
    : { messages: history, attached: false, reason: '' };
  const blockSee = file ? fileContext(file, file.id, { limit, vision: true }) : '';
  const blockBlind = file ? fileContext(file, file.id, { limit, vision: false, reason: img.reason }) : '';

  const build = (block) => [{
    role: 'system',
    content: wsm
      ? prompts.buildWorkshop(st, wsm, {
        toolBlock: (ctx && ctx.toolModel) || '',
        fileBlock: block
      })
      : eph
        ? prompts.buildBypass(st, {
          toolBlock: (ctx && ctx.toolModel) || '',
          fileBlock: block,
          moodBlock: care
        })
        : prompts.buildSystem(st, {
          probe: pre.probe,
          toolBlock: (ctx && ctx.toolModel) || '',
          fileBlock: block,
          serveBlock: serve.digest(st),
          pushBlock: pushBlock,
          moodBlock: care
        })
  }];

  let messages = build(img.attached ? blockSee : (file ? blockBlind : (ctx && ctx.fileBlock) || '')).concat(img.messages);
  const plainMessages = img.attached ? build(blockBlind).concat(history) : null;

  // 风格锚点放在最后：系统提示在整段对话的最前面，聊几轮就被历史冲淡，
  // 紧挨着要生成的那句话再提一次，人格才稳得住。
  // 情绪重的时候，把"先接住人"也压进这一行——系统提示再长，也长不过最后这句。
  const moodAnchor = (!wsm && mm && mm.hit) ? mood.anchorLine(mm) : '';
  const anchorMsg = {
    role: 'system',
    content: '〔' + persona.anchor(st.persona) + (moodAnchor ? '｜' + moodAnchor : '') + '〕'
  };
  messages.push(anchorMsg);

  // 推理与对话并行，推理结果后到也不影响正文先流出来。旁路/工坊时这一步整段不做。
  const analysisP = (eph || wsm) ? Promise.resolve(null) : detective.analyze(text, st, st.messages.slice(-6, -1)).catch(e => {
    console.warn('[analysis] 失败：', e.message);
    return null;
  });

  let full = '';
  let visionSent = !!img.attached;
  try {
    await llm.stream(messages, d => { full += d; send('delta', { text: d }); }, { temperature: tempFor(wsm), timeout: 120000 });
  } catch (e) {
    // 少数兼容网关不认"system 排在 user 后面"，去掉锚点重来一次，别让人一句话都收不到
    if (!full && e.status === 400) {
      if (visionSent && plainMessages) {
        // 这个模型不收图：把图放下，按纯文字再问一次（系统提示也换成"没看到图"的版本）
        visionSent = false;
        send('notice', { text: '这个模型看不了图。我先把图放下，按你打的字来——要它真读图，把模型换成 GLM-4V / Qwen-VL / GPT-4o 这类。' });
        messages = plainMessages.concat([anchorMsg]);
        try {
          await llm.stream(messages, d => { full += d; send('delta', { text: d }); }, { temperature: tempFor(wsm), timeout: 120000 });
        } catch (e2) {
          if (!full && e2.status === 400) {
            await llm.stream(plainMessages, d => { full += d; send('delta', { text: d }); }, { temperature: tempFor(wsm), timeout: 120000 });
          } else throw e2;
        }
      } else {
        console.warn('[stream] 网关不收末尾锚点，退回纯系统提示：', e.message);
        await llm.stream(messages.slice(0, -1), d => { full += d; send('delta', { text: d }); }, { temperature: tempFor(wsm), timeout: 120000 });
      }
    } else if (!full) throw e;
    else console.warn('[stream] 中途断开：', e.message);
  }
  if (!full.trim()) full = (eph || wsm) ? '……我没接上话。' : '……我没接上话。刚才那句我记下了。';

  /*
   * 改口那句由本地内核补上，不交给模型：它不知道档案里原来记的是什么，
   * 也不会主动承认"我之前记错了"。正文说完，紧接着把这句缀上去，
   * 走同一条流，屏幕上不会突然冒出第二个气泡。
   */
  if (!eph && !wsm && ctx && ctx.conflict && full.trim()) {
    const add = '\n\n' + ctx.conflict.line;
    for (const c of (add.match(/[\s\S]{1,7}/g) || [])) {
      send('delta', { text: c });
      await sleep(10);
    }
    full += add;
  }

  /*
   * 进一步询问：正文说完，再把这几问缀在同一口气里。
   * 走的是同一条流（delta 接着推），所以屏幕上不会突然冒出第二个气泡。
   */
  const deep = (!eph && !wsm) ? (ctx && ctx.deep) : null;
  if (deep && full.trim()) {
    for (const c of (deep.block.match(/[\s\S]{1,7}/g) || [])) {
      send('delta', { text: c });
      await sleep(10);
    }
    full += deep.block;
  }

  const asst = store.addMessage({ role: 'sherlot', content: full, engine: 'llm' });
  send('message', { message: asst });
  markSafety(asst, mm, send);
  if (deep) store.setDeep(deep.session);

  // 工坊解题：答完不算完。有人复核、有机器真算，验不过就重写一遍再交。
  // 这一步只在解题模块做——论文、汇报要的是结构与措辞，没有"标准答案"可验。
  if (wsm && wsm.id === 'solve' && full.trim() && !/我没有接上话|我没接上话/.test(full.slice(0, 40))) {
    const r = await reviewSolve({ question: text, draft: full, asst, send, st, wsm });
    return { asst: r.asst, analysis: null };
  }

  // 旁路：正文给完就结束，不拆词、不落线索、不记日程、不挂追问
  // 工坊：同样到此为止——只干活，不画像
  if (eph || wsm) return { asst, analysis: null };

  let analysis = await analysisP;
  let engine = 'llm';
  if (!analysis) {
    // 模型只回了话、没给出结构化推理：用本地内核把这句拆一遍，别让档案空着
    analysis = localAnalysis(text, st);
    engine = 'local';
    if (!analysis.clues.length && !analysis.keywords.length && !(analysis.reminders || []).length) {
      return { asst, analysis: null };
    }
  }
  await applyAnalysis(analysis, send, st, { text, engine, agendaText: ctx && ctx.agendaText, mood: mm, conflict: ctx && ctx.conflict });
  return { asst, analysis };
}

async function localTurn(text, send, st, ctx) {
  const wsm = (ctx && ctx.ws) ? workshop.get(ctx.ws) : null;
  // 这句话最后是不是模型改写的：是的话，消息上的引擎标记也照实写
  let voiced = false;
  // 工坊里没配模型：给的是"这道题该怎么拆"的骨架，并且老实说算不到底
  const a = wsm
    ? { text: workshop.localReply(wsm.id, text), clues: [], reminders: [] }
    : localAnalysis(text, st, { eph: !!(ctx && ctx.eph), mood: ctx && ctx.mood });
  // 工具是先动手、再开口：查到的先说，模板话垫在后面
  if (ctx && ctx.toolResults && ctx.toolResults.length) {
    const spoken = agent.speak(ctx.toolResults);
    if (spoken) {
      // 他挑我说错了一句：本地引擎没有改写能力，至少先把话认下来，
      // 再把查到的原样递过去——别只说"查到的"，听着像我要跟他辩。
      const lead = (ctx.fact && !(ctx.mood && ctx.mood.crisis.hit))
        ? '我上一句那句说得不一定准。查到的先原样给你，我不替你下结论：'
        : '';
      a.text = lead + spoken + (a.text && a.text.length > 40 ? '\n\n' + a.text : '');
    }
  }
  if (ctx && ctx.file) {
    // 本地引擎也得把文件内容接住，不能只会说"记下了"
    const raw = store.getFileText(ctx.file.id) || '';
    if (wsm || attach.isImage(ctx.file)) {
      // 工坊：先把"这是什么文件"说清楚；图片看不了就直说，别装
      a.text = attach.localLine(ctx.file, raw) + (a.text ? '\n\n' + a.text : '');
    } else {
      a.text = agent.speakFile(ctx.file, raw);
    }
  }
  /*
   * 进一步询问：「几点？」不再单独问一句，并进那三问里一起问。
   * 正文尾巴上原本挂着的那句要摘掉，否则同一件事会问两遍。
   */
  /*
   * 这一轮已经递了具体东西上去（"心情不好"→上海几家甜的），就别再挂三问：
   * 推送刚把话落到实处，转头问"最耗人的是哪一段"，像换了一个人在说话。
   */
  const deep = (!wsm && !(ctx && ctx.eph) && !(ctx && ctx.push)) ? (ctx && ctx.deep) : null;
  if (deep) {
    const q = String((a.pending && a.pending.question) || '');
    if (q && String(a.text || '').trimEnd().endsWith(q)) {
      a.text = String(a.text).trimEnd().slice(0, -q.length).trimEnd();
    }
    a.pending = null;
    /*
     * 光秃秃三问太生硬：前面什么都没说时垫一句。
     * 这句高兴（"好爽"）就先接一句，别把人家的话当没听见——本地引擎
     * 原本会把"几点"放在最后，情绪那句被它挡掉了；这里补回来。
     */
    if (a.text) {
      /*
       * "记下了。再给我两句，我好知道你是哪种人。"——三问本身就是在问他多说两句，
       * 两句话叠在一起，像还没想清楚要问什么。留一句"记下了"，把尾巴摘掉。
       */
      a.text = String(a.text).replace(/\s*再给我两句[^。\n]*。?\s*$/, '').trimEnd();
    }
    // 先换人话说，再挂三问：顺序反了，改写会把三问拧成一句，卡片和正文就对不上了
    {
      /*
       * 主动服务那一段不改写：店名、人均、"三步"都是事实，
       * 交给模型换说法只会换出一个听起来像真的、实际不存在的店。
       */
      const said = a.push ? a.text : await wording.say(a.text, st, { about: text });
      if (said !== a.text) { a.text = said; voiced = true; }
    }
    if (a.text) a.text += deep.block;
    else {
      const lead = (ctx && ctx.mood && ctx.mood.positive) ? String(mood.positiveLine(ctx.mood) || '') : '';
      a.text = lead ? lead + deep.block : '想多知道一点：' + deep.bare;
    }
    a.deepAsk = deep.session;   // 不能叫 deep：那个字段是推理台的分层，会被覆盖
  } else {
    /*
     * 本地内核定下的那句话（"记下了：…""…几点？"）：日期日程一个字不动，
     * 只让模型换个人话说。模型不在线、或者改写里冒出事实中没有的日期钟点，
     * wording 自己会退回原句——这里不用先问引擎是谁。
     */
    const said = a.push ? a.text : await wording.say(a.text, st, { about: text });
    if (said !== a.text) { a.text = said; voiced = true; }
  }
  const chunks = String(a.text).match(/[\s\S]{1,7}/g) || [];
  for (const c of chunks) {
    send('delta', { text: c });
    await sleep(11);
  }
  const asst = store.addMessage({ role: 'sherlot', content: a.text, engine: voiced ? 'llm' : 'local' });
  send('message', { message: asst });
  markSafety(asst, ctx && ctx.mood, send);
  // 旁路：本地引擎也把话说完就停，不往回写任何东西
  // 工坊：只把话写进本模块，不画像、不登日程
  if (ctx && (ctx.eph || wsm)) return { asst, analysis: null };
  // 只说了"哪天"没说"几点"：把这条挂起来，下一句补上时间就落库
  // 先落库、再挂起：这一轮如果同时记下了一条（比如"还没定"的整天占位），
  // applyAnalysis 会顺手清掉旧的挂起，别把刚建好的静默等待又清没了。
  await applyAnalysis(a, send, st, { text, engine: 'local', agendaText: ctx && ctx.agendaText, mood: ctx && ctx.mood, conflict: ctx && ctx.conflict });
  // 问过的这几格挂起来，等他下一句补——和"补时间"的 pending 只留一个
  if (a.deepAsk) store.setDeep(a.deepAsk);
  else if (a.pending) store.setPending(a.pending);
  return { asst, analysis: a };
}

/**
 * 用户回答了追问：直接给出专属交付物，不再走一遍大模型
 * （这一步要快——他刚说完学校，东西就该出现）
 */
async function probeTurn(hit, send, st, text) {
  const res = reason.resolveProbe(hit, { text });

  const chunks = String(res.reply).match(/[\s\S]{1,7}/g) || [];
  for (const c of chunks) {
    send('delta', { text: c });
    await sleep(14);
  }

  if (!res.payload) {
    const asst = store.addMessage({ role: 'sherlot', content: res.reply, engine: 'local' });
    send('message', { message: asst });
    return { asst, payload: null };
  }

  // 交付物作为消息的一部分存下来，刷新后还在
  const asst = store.addMessage({ role: 'sherlot', content: res.reply, payload: res.payload, engine: 'local' });
  send('message', { message: asst });

  const clueIds = [];
  for (const c of (res.clues || [])) {
    const { clue, isNew } = store.mergeClue(Object.assign({ source: 'probe' }, c));
    clueIds.push(clue.id);
    send('clue', { clue, isNew });
    await sleep(70);
  }
  const lastUser = [...st.messages].reverse().find(m => m.role === 'user');
  if (lastUser && clueIds.length) {
    lastUser.clues = Array.from(new Set([...(lastUser.clues || []), ...clueIds]));
    store.save();
    send('user_clues', { messageId: lastUser.id, clues: lastUser.clues });
  }

  const answered = store.answerProbe(hit.probe.id, text);
  store.updateReasoningProbe(hit.probe.id, 'answered', text);
  send('probe_answered', { probe: answered, payload: res.payload });
  return { asst, payload: res.payload };
}

/**
 * 用户回的那句是不是"纯提前量"
 * "提前一小时""半小时前提醒我""准时就行" → 是；
 * "提前一小时提醒我明天交报告" → 不是（里面还有别的事）
 */
function pureLead(text) {
  const mins = agenda.leadOf(text);
  if (mins == null) return null;
  const rest = String(text)
    .replace(/提前\s*[0-9]+(\.[0-9])?\s*个?\s*(半)?\s*(分钟|分|小时|钟头|天|日|周|星期|礼拜)/g, '')
    .replace(/提前\s*[一二两三四五六七八九十半]{1,3}\s*个?\s*(半)?\s*(分钟|分|小时|钟头|天|日|周|星期|礼拜)/g, '')
    .replace(/[0-9]+(\.[0-9])?\s*个?\s*(半)?\s*(分钟|分|小时|钟头|天|日|周|星期|礼拜)\s*(?:之?前|以前)/g, '')
    .replace(/[一二两三四五六七八九十半]{1,3}\s*个?\s*(半)?\s*(分钟|分|小时|钟头|天|日|周|星期|礼拜)\s*(?:之?前|以前)/g, '')
    .replace(/准时|准点|提前|提醒我|提醒一下|提醒|通知我|叫我|就行|就好|都可以|都行|吧|啊|呢|嗯|好的?|行|可以|谢谢|那|就/g, '')
    .replace(/[\s，,。.！!？?、~…—]/g, '');
  return rest.length <= 2 ? mins : null;
}

/** 还没定提前量、又刚登记不久的日程（就是刚才问过的那条） */
function pendingLead(st) {
  const now = Date.now();
  const list = (st.reminders || []).filter(r => !r.done && !r.vague && r.leadMinutes == null
    && r.createdAt && now - new Date(r.createdAt).getTime() < 2 * 3600 * 1000);
  list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return list[0] || null;
}

function clockOf(d) {
  const x = new Date(d);
  if (isNaN(x.getTime())) return '到时候';
  const hh = String(x.getHours()).padStart(2, '0');
  const mm = String(x.getMinutes()).padStart(2, '0');
  return (x.getMonth() + 1) + '月' + x.getDate() + '日 ' + hh + ':' + mm;
}

/**
 * 把"纠正"落到库里：删掉、改时间、划掉线索。
 * 卡片同步推给前端——他改完抬头看右上角，那条得已经不在了才算真的改了。
 */
/** 我上一句说了什么（"你确定？"要指着它，不能凭空认错） */
function lastAsstText(st) {
  const list = (st && st.messages) || [];
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (m && m.content && m.role !== 'user') return String(m.content);
  }
  return '';
}

/** 他上一句说了什么（"你这也没给我记上"要指着上一条原话） */
function prevUserText(st) {
  const list = (st && st.messages) || [];
  let seen = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (!m || m.role !== 'user' || !m.content) continue;
    seen++;
    if (seen === 2) return String(m.content);
  }
  return '';
}

function applyAct(act, send, st) {
  if (!act) return null;
  // relearn 是"新记一条"，本来就没有旧 id；其余动作都必须指名道姓
  if (!act.id && act.op !== 'relearn') return null;

  if (act.op === 'delete') {
    const before = (st.reminders || []).find(x => x.id === act.id);
    if (!before) return null;
    store.removeReminder(act.id);
    send('reminder_remove', { id: act.id });
    return before;
  }

  if (act.op === 'move') {
    const before = (st.reminders || []).find(x => x.id === act.id);
    if (!before) return null;
    const patch = Object.assign({}, act.patch);
    /*
     * 原来只占着"某天/某段"（不响铃），现在他把钟点说出来了：
     * 这条要转正——挂上提前量、备交付物，否则日历上改对了，到点还是不会响。
     */
    const became = !!(before.vague && act.concrete);
    if (became) {
      // 一段事转正时保留尾巴（patch 里带了 untilAt 就用它），只占一天的不留 untilAt
      Object.assign(patch, {
        vague: false, payloadStatus: 'idle',
        leadMinutes: null, leadAsked: false
      });
      if (patch.untilAt === undefined) {
        const end = before.untilAt ? new Date(before.untilAt).getTime() : NaN;
        const a = new Date(before.dueAt).getTime();
        const b = new Date(act.patch && act.patch.dueAt).getTime();
        patch.untilAt = (!isNaN(end) && !isNaN(a) && !isNaN(b) && end - a >= 864e5 && end > b)
          ? new Date(end).toISOString()
          : null;
      }
    }
    /*
     * 原来记的是个期限（"下周一之前"，整天 + 晚上八点），现在他给了具体钟点：
     * 那两样都不作数了——日历上再写"全天"，就成了他不认的读法。
     */
    if (act.concrete && before.allDay && patch.allDay === undefined) {
      Object.assign(patch, { allDay: false, deadline: null });
    }
    const r = store.updateReminder(act.id, patch);
    if (!r) return null;
    send('reminder_update', { reminder: r });
    if (became) {
      store.updateReminder(r.id, { leadAsked: true });
      send('ask_lead', {
        reminder: r,
        options: agenda.leadOptions(r.dueAt).map(m => ({ minutes: m, label: agenda.leadText(m) }))
      });
    }
    return r;
  }

  if (act.op === 'forget') {
    const ok = store.forgetClue(act.id);
    if (ok) send('clue_remove', { id: act.id });
    return ok ? act.id : null;
  }

  /*
   * 他质疑了一条推断（"你怎么知道我周末有空"）：先别划掉。
   * 只是把它降下来——置信度打对折、记一笔"被质疑过"，
   * 之后模型看到的是 20%~30%，不会再拿它当准数说话。他确认了，置信度自己会涨回去。
   */
  if (act.op === 'doubt') {
    const c = (st.clues || []).find(x => x && x.id === act.id);
    if (!c) return null;
    const base = Number(c.confidence) || 0.5;
    c.confidence = Math.max(0.05, Math.round(base * 0.55 * 100) / 100);
    c.doubtedAt = new Date().toISOString();
    store.save();
    send('clue', { clue: c });
    return c.id;
  }

  // 他纠正了推断，还给了对的那条（"不是同济，是复旦"）：旧的不留，新的记上
  if (act.op === 'relearn') {
    const { clue, isNew } = store.mergeClue({
      dim: act.dim,
      title: act.title,
      kind: act.kind || 'fact',
      confidence: 0.92,
      evidence: '用户当场纠正',
      source: 'correction',
      reasoning: '他自己说的，按他的来'
    });
    send('clue', { clue, isNew });
    return clue;
  }

  return null;
}

/** 一句话直接说完、存好（补时间、取消这类不需要模型的短回话） */
async function speakLocal(text, send, st, engine) {
  const chunks = String(text).match(/[\s\S]{1,7}/g) || [];
  for (const c of chunks) { send('delta', { text: c }); await sleep(11); }
  const asst = store.addMessage({ role: 'sherlot', content: text, engine: engine || 'local' });
  send('message', { message: asst });
  return asst;
}

/**
 * 本地内核定的句子，先让模型换个人话说，再发出去。
 *
 * 为什么要有这一步：日程、日期、该问哪一句必须本地定死（模型会把"不是明天"读成
 * "明天"，会把周末记成周六），可话要是也交给模板念，「记下了：11/28 周六 09:00 ·
 * 去爬山」念多了就是机器。所以事实不改、说法交出去——模型不在线、或者改写碰了
 * 日期和时间（lib/wording 会逐项比对），就照原句念。
 */
async function speakLine(line, send, st, opt) {
  const src = String(line || '');
  if (!src) return null;
  let said = src;
  try {
    said = await wording.say(src, st, opt || {});
    if (process.env.SHERLOT_VOICE_DEBUG) console.warn('[speakLine] ' + (said === src ? '原样' : '改写') + '｜' + src.slice(0, 16));
  } catch (e) {
    said = src;
    if (process.env.SHERLOT_VOICE_DEBUG) console.warn('[speakLine] 出错：' + e.message);
  }
  return speakLocal(said, send, st, said === src ? 'local' : 'llm');
}


/** 回答"提前多久"：一句话的事，不用麻烦模型 */
async function leadTurn(rem, mins, send, st) {
  const upd = store.updateReminder(rem.id, { leadMinutes: mins, leadAsked: true });
  const at = agenda.notifyAt(upd);
  const text = mins === 0
    ? '行，那就准时——' + clockOf(upd.dueAt) + ' 我到点直接提你，提前不打扰。'
    : '行，' + agenda.leadText(mins) + '——' + clockOf(at) + ' 我先提你一次，'
    + clockOf(upd.dueAt) + ' 那件事到点。想改随时说一声。';
  const chunks = String(text).match(/[\s\S]{1,7}/g) || [];
  for (const c of chunks) { send('delta', { text: c }); await sleep(11); }
  const asst = store.addMessage({ role: 'sherlot', content: text, engine: 'local' });
  send('message', { message: asst });
  send('reminder_update', { reminder: upd });
  return { asst };
}

async function handleChat(req, res) {
  let body;
  try { body = await readBody(req); } catch (e) { return json(res, 400, { error: '请求格式有误' }); }

  /*
   * 这一句是从哪说的，得由前端说清楚——不能看"工坊还开着没有"。
   * 工坊的 active 落在 state.json 里，会跨刷新、跨关页面活下来：
   * 上一轮没点"退出工坊"，下一次从主对话说一句，就会被上一轮的模块接走。
   *   mode:'chat'                → 主对话
   *   mode:'workshop' + ws:'x'   → 工坊某个模块（连模块一起钉住，中途退出也不写错格）
   * 老前端不带 mode 时保持原行为（回头看 active）。
   */
  const mode = body.mode === 'workshop' ? 'workshop' : (body.mode === 'chat' ? 'chat' : '');
  let scope = '';
  if (mode === 'chat') scope = 'chat';
  else if (mode === 'workshop') {
    const act = store.workshopActive();
    const want = workshop.norm(body.ws) || (act && act.id);
    scope = want ? ('ws:' + want) : 'ws:';
  }

  return store.runScope(scope, () => chatTurn(req, res, body));
}

async function chatTurn(req, res, body) {
  const text = String(body.text || '').trim().slice(0, 3000);
  const fileId = String(body.fileId || '').slice(0, 60);
  const file = fileId ? store.getFile(fileId) : null;
  if (!text && !file) return json(res, 400, { error: '说点什么吧' });

  const ctx = {
    file,
    // 工坊里干的是整篇论文/整张表的活，多给一倍正文；对话里仍按 6000 字节选
    fileBlock: file ? fileContext(file, fileId, { limit: store.isWorkshop() ? 12000 : 6000 }) : '',
    toolResults: [],
    toolModel: '',
    analysis: null,
    asst: null,
    payload: null,
    probe: null,
    docs: []
  };

  const st = store.get();
  // 局内旁路：这一轮只聊天、只动手，不拆词、不画像、不落库
  const eph = store.isEphemeral();
  // 工坊：进某个模块后就只干那个模块的活。话照旧留在这个模块里，但不画像
  const wsm = store.workshopActive();

  /*
   * 对话隔断：他开了新的一段话（新标签页、新窗口、清空后重来）。
   *
   * 前端每一段对话有一个户口（sessionStorage 里的 conv），刷新不变、关掉重开就换。
   * 户口对不上，说明上一问已经不在这段对话里了——按"他没答"处理，当场封掉。
   * 否则新对话的头一句话（常常就是"你好"）会被上一问吞成答案：
   * "主要练哪一块？" → "健身内容：你好"。
   *
   * 不带户口的老前端照旧：没有 conv 就不做判断，别把正常的一条追问误杀。
   */
  const conv = String(req.headers['x-conversation'] || body.conv || '').trim().slice(0, 48);
  if (!eph && !wsm && st.deep && conv) {
    if (!st.deep.conv) {
      // 升级前挂起的那一问：头一次见到户口，就认在这段对话上，别无缘无故作废
      st.deep.conv = conv;
      store.save();
    } else if (st.deep.conv !== conv) {
      store.clearDeep();
    }
  }

  const userMsg = store.addMessage({
    role: 'user',
    content: text || ('[文件] ' + file.name),
    fileId: fileId || null
  });
  /*
   * 情绪先读：不等模型、不等工具，几毫秒内就有结论。
   * 旁路和工坊照读（要用来决定怎么说话），但不落轨迹——
   * 旁路是"这一轮别记"，工坊是"只干活"，都不能往档案里写情绪。
   */
  const mm = mood.read(text || ('[文件] ' + (file ? file.name : '')), { now: new Date(userMsg.at) });
  ctx.mood = mm;
  // 每轮这句原话：主动服务要按"他这一句要什么"去档案里找能接上的东西
  ctx.text = text;
  /*
   * 主动服务在这里就算一次：提示词、本地回复、右栏那张卡用的必须是同一件东西。
   * 三处各算一遍的话，模型说的和卡片上写的有时候会对不上。
   */
  ctx.push = (eph || wsm || mm.crisis.hit) ? null : proactive.build(st, { text, mood: mm, now: new Date() });

  /*
   * 时间是模糊的（"两天后""明天""今天下午"）：这一轮先问一句"几点"。
   * 不交给模型——它会自己定一个 9:00 落库，到点一响就是在替他说一个他没说的时间。
   * 这一轮走本地内核：问句、挂起的那条、下一轮补完，都是同一套逻辑。
   */
  // 他是在要一份东西（报告/方案/表格）：这一轮先办这件事，别拿问题岔开
  const docAsk = (!eph && !wsm) ? planner.docRequest(text, st, new Date(userMsg.at)) : null;
  /*
   * 他这句是在质疑、在否认自己说过（"我没说自己能吃辣啊"）：
   * 哪怕句子里带着"明天"，那也不是在交代日程，别拿"几点"去追他。
   * 这一条同时挡住下面那条挂起——否则他刚抱怨完被记岔，
   * 这句就先被上一条"几点？"吞成答案，质疑层连开口的机会都没有。
   */
  const doubtFirst = (!eph && !wsm && !mm.crisis.hit) && doubt.isDoubt(text);
  /*
   * 他只是在出气（"不要啊，不想考高数"）：这一轮不要任何追问。
   * 三问（从什么时候开始 / 最卡哪一步 / 试过什么）对这时候的人是问卷；
   * 模型自己想挂的那张追问卡也一样不挂——先让他把这口气出完。
   */
  const ventFirst = (!eph && !wsm) ? vent.isVent(text) : false;
  ctx.vent = ventFirst;
  /*
   * 他在挑我上一句说的那个说法（"这个不是舞台剧吧""你确定这是舞台剧？"）：
   * 这一轮要去外面核，核完把话说对——不是把这条撤掉。
   * 所以这里要拦三件事：不许拿"几点"追他、不许被上一问吞成答案、不许再挂追问卡。
   */
  const factFirst = (!eph && !wsm && !mm.crisis.hit)
    ? fact.check(text, { lastAsst: lastAsstText(st) })
    : null;
  ctx.fact = factFirst;
  const askClock = (!eph && !wsm && !mm.crisis.hit && !docAsk && !doubtFirst && !ventFirst && !factFirst)
    ? offline.clockAsk(text, new Date(userMsg.at))
    : null;
  const engine = askClock ? 'local' : (llm.available() ? 'llm' : 'local');
  ctx.eph = eph;
  ctx.ws = wsm ? wsm.id : null;

  /*
   * 改口：他刚说的和档案里记的对不上（同维度、同话题、取值互斥）。
   *
   * 这件事必须由本地内核当场定下来，理由和"几点"那件事一样：
   * 模型不知道档案里原来是怎么记的，更不会主动承认"我之前记错了"；
   * 让它自由发挥，只会顺着新话往下说，档案里那两条互相打架的旧账还在。
   *
   * 定下来之后三件事一起做：说一句"这跟你之前不一样"（追加在正文后）、
   * 把新取值写进档案、把旧的那条标成被改口（不删，留着当证据）。
   */
  const profConflict = (!eph && !wsm) ? cf.detect(text, st, new Date(userMsg.at)) : null;
  ctx.conflict = profConflict;

  // 上一轮刚问过"几点/做什么"，这一轮就允许把两句连起来判日程
  ctx.agendaText = agendaContext(text, st);

  const send = sse(res);
  send('start', { engine, messageId: userMsg.id, at: userMsg.at, eph, ws: ctx.ws });

  if (mm.hit) {
    mm.trend = (!eph && !wsm) ? mood.trend(st.moods, new Date(userMsg.at)) : null;
    if (!eph && !wsm) {
      // 气泡下那条小注只给"明显往上"的情绪看：每句话都贴一个标签，人会觉得被盯着
      const showTag = !mm.positive && mm.level !== 'light';
      if (showTag) {
        userMsg.mood = {
          label: mm.label, level: mm.level, intensity: mm.intensity,
          about: (mm.about || []).map(a => a.label), need: mm.need,
          subject: mm.subject, crisis: mm.crisis.hit
        };
      }
      store.addMood(mm);
      if (!mm.positive) {
        st.insight = { mood: mm.label, summary: st.insight.summary, at: store.nowISO() };
        store.save();
      }
      // 不管贴不贴标签，轨迹都要更新——轻的那几次也是"这几天"的一部分
      send('mood', { messageId: userMsg.id, mood: userMsg.mood || null, moods: store.recentMoods(40) });
      if (!mm.positive) send('insight', st.insight);
    }
  }

  /*
   * 进一步询问：他刚说的这件事只交代了个大概（"今天去打球了，好爽，明天继续"），
   * 把档案里还空着的最多三格一次问完——什么球、几点、什么水平。
   *
   * 要不要问、问哪几格、他这句里已经说过的还问不问，全在 lib/deepen 里定：
   * 一个话题三天内只问一次，上一问之后至少隔两句，情绪重的时候一句都不问。
   */
  let deepPlan = null;
  if (!eph && !wsm) {
    try {
      const pre = reason.reason(text, st) || {};
      // 改口的时候不问别的：这一口气里已经问过"是这阵子变了，还是我记岔了"，
      // 再叠三问就成了审问，而且他刚改完口，先得把这条账落稳
      deepPlan = (docAsk || profConflict) ? null : deepen.plan(text, st, { now: new Date(userMsg.at), mood: mm, probe: pre.probe });
    } catch (e) {
      console.warn('[deep] 挑选问题失败：', e.message);
      deepPlan = null;
    }
  }
  // 两条回复路径（本地/大模型）都从这儿取，问的话一模一样
  ctx.deep = deepPlan;
  // 这一问落在哪段对话里：下一句换了户口，就按"没答"封掉
  if (deepPlan && conv) deepPlan.session.conv = conv;

  /*
   * 刚问过"几点"，他回一句"九点"（或者"算了不记了"）：这条当场补完。
   * 补出来的那条仍走落库的总闸——判重、提前量、到点交付物都在这儿，
   * 只是不再经过模型：他答的是一句时间，不需要重新理解一遍。
   *
   * 开口之前先把"已经没意义的那一问"撤掉：他可能中途在记事簿里把时间定了、
   * 那条占位删了，或者早就手动补完了。挂起还留着的话，这句随口的"三点"
   * 就会被扣到一件早就定好的事上；刷新页面后那句追问也还在，像又弹了一次。
   */
  if (!eph && !wsm) store.syncPending();
  const pend = (eph || wsm) ? null : st.pending;
  // 这一问已经被"进一步询问"吸收（"几点"并进那三问里）——不再单独追一遍
  if (doubtFirst || ventFirst || factFirst) {
    // 他是在质疑、在出气、在挑我说错的话，不是回答上一问：挂起先留着，让下面各层自己作废
  } else if (pend && deepPlan && deepPlan.fold) store.clearPending();
  else if (pend) {
    const stale = pend.askedAt && Date.now() - new Date(pend.askedAt).getTime() > 6 * 3600 * 1000;
    if (stale) store.clearPending();
    else {
      const done = offline.resolvePending(pend, text, new Date(userMsg.at), st);
      /*
       * 他答非所问：把"你要动哪一条"的清单丢开了（"算了"），或者在问别的事。
       * 挂起作废，别让一句"哪一条？"把他真正想说的话堵回去。
       * 只是插一句题外话的（keep）不清——问完了回头说"第一条"还认。
       */
      if (done && done.dropPending) {
        if (!done.keep) store.clearPending();
        if (done.line) {
          ctx.asst = await speakLine(done.line, send, st, { about: text });
          send('done', { state: store.publicState() });
          return res.end();
        }
      } else if (done) {
        if (done.reask) {
          // 事记下了，几点还不知道：接着问，别替他定一个时间
          store.setPending(done.reask);
          ctx.asst = await speakLine(done.line, send, st, { about: text });
        } else {
          store.clearPending();
          ctx.asst = await speakLine(done.line, send, st, { about: text });
          // 点名"改哪一条"之后落到库里：删/改/划掉线索
          if (done.act) applyAct(done.act, send, st);
          if (done.reminder) {
            /*
             * 判"这算不算一件事"要把原话和这句答复接起来看：
             * 「提醒我充饭卡」本身没有时间，单看它过不了"说得出时间吗"那一关；
             * 时间在"下周一之前"这句里。两句合起来才是一条完整的托付。
             */
            await applyAnalysis(
              { text: done.line, keywords: [], branches: [], cross: [], deep: [], clues: [], reminders: [done.reminder] },
              send, st, {
                text, engine: 'local',
                /*
                 * 判"这算不算一件事"要把原话和这句答复接起来看。
                 * 但"问他要不要被问"的那一条（「你不问问我哪天体测吗」）整句都是情绪，
                 * 拿去判只会得到 not-agenda——那件事是「体测」，不是那句抱怨。
                 */
                agendaText: [pend.care ? pend.title : pend.src, text].filter(Boolean).join('，'),
                mood: mm,
                settle: !!(done.reminder && done.reminder.settlePlaceholder)
              }
            );
          }
          /*
           * 他说"还没定"的那条已经挂到日历上了，但还留着一个静默的"等他补时间"：
           * 下一句"下周三下午三点"就能直接落成带提醒的那条，不用把事再说一遍。
           * 这个 pending 不带问句——已经问过一次，不能再追着问。
           */
          if (done.follow) store.setPending(done.follow);
        }
        send('done', { state: store.publicState() });
        return res.end();
      }
    }
  }

  /*
   * 他在反问、在质疑（"你确定？""我什么时候说过周末去爬山""你怎么知道我周末有空"）：
   * 这不是"这条不要了"。
   * 以前这类句子掉进纠错那层：`FIX` 里的「记错」一命中就当纠正，
   * 一句「你是不是记错了」洗出个"是"字，正好命中三条辣味线索，回一句"划掉了 3 条"；
   * 没有可删的时候，回的是"好，这条不往档案里记"——听着像他刚要求记一条。
   * 现在先认成质疑：把出处摆出来；我替他填的时间当场退回"待定"，推断降成"不当真"。
   */
  /*
   * 他在出气，上一问（几点/哪一条）显然没在答：当场作废，
   * 别让下一句"明天再说"被它吞成时间。
   */
  if (ventFirst && !doubtFirst) {
    store.syncPending();
    store.clearPending();
  }

  if (doubtFirst) {
    const db = doubt.plan(text, st, new Date(userMsg.at), { lastAsst: lastAsstText(st), prevUser: prevUserText(st), mood: mm });
    if (db) {
      for (const act of (db.acts || [])) applyAct(act, send, st);
      // 他质疑的是我刚才那一问：这一问作废，别追着要答案
      if (db.kind === 'none') store.clearPending();
      store.syncPending();
      if (db.pending) store.setPending(db.pending);
      ctx.asst = await speakLine(db.line, send, st, { about: text });
      send('done', { state: store.publicState() });
      return res.end();
    }
  }

  /*
   * 上一句问过的"还想知道"（打什么球、明天几点、什么水平）：他答一句就补一格。
   *
   * 答上来的进侦探档案（线索），答到时间的那条顺手落进日历；
   * 他要是不接这个话茬、或者干脆在说别的事，这一问当场作废——
   * 绝不拿一句追问把他后面的话堵住（这条是"哪一条？"死循环留下的教训）。
   */
  if (!eph && !wsm && st.deep && !mm.crisis.hit) {
    /*
     * 改口优先：他说的是"我现在不一样了"，不是"回答你上一个问题"。
     * 让 turn 去试，很容易把这句拆成上次那一格（"作息：我最近不熬夜了"），
     * 于是改口没说出口、账也没改。这一问当场作废，下次同话题还能再问。
     */
    if (profConflict) {
      store.clearDeep();
    } else {
      const ans = await answerDeep(text, send, st, mm, new Date(userMsg.at));
      if (ans) {
        if (ans.asst) ctx.asst = ans.asst;
        return res.end();
      }
    }
  }

  /*
   * 他在纠正（"不是明天，是后天""取消明天的会""我没在上海"）：
   * 先认出改的是哪一条，就地改；不能把纠正句当成一条新日程再记一遍——
   * 那样日历上会同时留下一条错的、一条对的，改完还得他自己删。
   *
   * 他在问（"我明天有安排吗""这周还剩几件""你记得我喜欢什么吗"）：
   * 档案里就有答案，先照着答；不登记日程，也不拿"记下了"糊过去。
   *
   * 两件都走本地：模型会把"不是明天"读成"明天"，这正是要修的那件事。
   */
  if (!eph && !wsm && !(mm.crisis.hit)) {
    const fix = correct.plan(text, st, new Date(userMsg.at));
    /*
     * 改口和"画像否定"会撞车：「我不吃辣了」在纠正那条路上只回一句
     * "好，这条不往档案里记"，可他其实是在说"现在不一样了"，得当场把账改对。
     * 所以纯否定的纠正让给改口那条路走；只有真动了日程（"不是明天，是后天"）
     * 才留在这儿，并且把改口那句补在后面。
     */
    const fixActs = fix ? (fix.acts || []).length : 0;
    if (fix && !(profConflict && !fixActs)) {
      const touched = [];
      for (const act of (fix.acts || [])) {
        const r0 = applyAct(act, send, st);
        // 改时间、或把"待定"那条定了点：交付物跟着换，别留着旧的/空着
        if (r0 && r0.id) touched.push(r0);
      }
      // 纠正落地之后，指着旧说法的那一问就作废；新的那一问在下面重新挂
      store.syncPending();
      if (fix.pending) store.setPending(fix.pending);
      for (const id of new Set(touched.map(r0 => r0.id))) {
        // 从库里重新取：删掉的那条不补；同一句改了两遍也只补一次
        const now0 = (store.get().reminders || []).find(x => x.id === id);
        if (now0) await payload.ensure(now0, st, send);
      }
      const fixLine = (profConflict && fixActs) ? profConflict.line + '\n\n' + fix.line : fix.line;
      // 这一句里既有改动日程、又有改口：日程已经改完，画像那条也得落库，
      // 否则"这跟你之前不一样"说出口了，档案还是老样子
      if (profConflict && fixActs) {
        const merged = store.mergeClue(Object.assign({ source: 'chat' }, cf.clueFor(profConflict, text)));
        send('clue', { clue: merged.clue, isNew: merged.isNew });
        userMsg.clues = Array.from(new Set([...(userMsg.clues || []), merged.clue.id]));
        store.save();
      }
      ctx.asst = await speakLine(fixLine, send, st, { about: text });
      send('done', { state: store.publicState() });
      return res.end();
    }
    const qa = ask.turn(text, st, new Date(userMsg.at));
    if (qa) {
      ctx.asst = await speakLine(qa.line, send, st, { about: text });
      send('done', { state: store.publicState() });
      return res.end();
    }
    /*
     * 他给某一格"还没定几点"的占位补了个时间（"下午三点"）：
     * 这不是新日程，是把那一格定下来。
     * 挂起只记得住紧挨着的下一句——中间插一件事就断了，所以这一层不能靠挂起。
     */
    const sv = correct.settlePlan(text, st, new Date(userMsg.at));
    if (sv) {
      const touched = [];
      for (const act of (sv.acts || [])) {
        const r0 = applyAct(act, send, st);
        if (r0 && r0.id) touched.push(r0);
      }
      store.syncPending();
      if (sv.pending) store.setPending(sv.pending);
      // 占位补上钟点之后，交付物要跟着这条真实的时间走
      for (const id of new Set(touched.map(r0 => r0.id))) {
        const now0 = (store.get().reminders || []).find(x => x.id === id);
        if (now0) await payload.ensure(now0, st, send);
      }
      ctx.asst = await speakLine(sv.line, send, st, { about: text });
      send('done', { state: store.publicState() });
      return res.end();
    }
  }

  // 刚问完"提前多久"，他回一句"提前一小时"：直接落到那条日程上，
  // 不叫模型、不生成新日程，也别把这句话当成闲聊再拆一遍。
  // 旁路/工坊时不许动档案，这条捷径整条跳过。
  const leadMins = (eph || wsm) ? null : pureLead(text);
  const leadTarget = leadMins == null ? null : pendingLead(st);
  if (leadTarget) {
    try {
      const r = await leadTurn(leadTarget, leadMins, send, st);
      ctx.asst = r.asst;
    } catch (e) {
      console.error('[lead] 失败：', e.message);
      send('error', { message: '没记上：' + e.message });
    }
    send('done', { state: store.publicState() });
    return res.end();
  }

  let emitted = false;
  const sendTracked = (ev, data) => { if (ev === 'delta') emitted = true; send(ev, data); };

  try {
    // 该动手就先动手：搜、读、看机器——结果会以轨迹条的形式先亮出来
    // 危机时先说话：查资料可以等，接住人不能等
    let plan = [];
    try {
      /*
       * 联网是常开的：这一句要不要去外面查，由 agent.decide 判——
       * 判据是"答案在不在外面"（价格、政策、分数线、天气…），不是他说没说"搜一下"。
       * 判成 no 的（情绪、记日程、写代码）连模型都不问，省一次往返。
       */
      plan = (ctx.mood && ctx.mood.crisis.hit) ? []
        : engine === 'llm' ? await agent.decide(text, st, ctx.mood)
          : agent.route(text, need.outside(text, { lastAsst: lastAsstText(st), mood: ctx.mood }));
    } catch (e) {
      console.warn('[agent] 计划失败：', e.message);
    }
    if (plan.length) {
      const tr = await agent.execute(plan, send);
      ctx.toolResults = tr.results;
      ctx.toolModel = tr.model;
      ctx.docs = tr.results.map(r => r.doc).filter(Boolean);
    }

    // 先看他这句是不是在回答上一次的追问（旁路/工坊时不认领，免得把话写进档案）
    // 危机时也不认领：这一刻不接"交付物"的话茬
    const hit = (eph || wsm || (ctx.mood && ctx.mood.crisis.hit))
      ? null
      : reason.matchProbeAnswer(text, st.probes || []);
    if (hit) {
      send('notice', { text: '收到你的回答' });
      const r = await probeTurn(hit, sendTracked, st, text);
      ctx.asst = r && r.asst;
      ctx.payload = r && r.payload;
      ctx.probe = hit.probe;
    } else if (engine === 'llm') {
      const r = await llmTurn(text, sendTracked, st, ctx);
      ctx.asst = r.asst;
      ctx.analysis = r.analysis;
      ctx.probe = r.analysis && r.analysis.probe;
    } else {
      const r = await localTurn(text, sendTracked, st, ctx);
      ctx.asst = r.asst;
      ctx.analysis = r.analysis;
      ctx.probe = r.analysis && r.analysis.probe;
    }
    await maybeProduce(text, sendTracked, st, ctx);
    emitServe(sendTracked, st, ctx);
  } catch (e) {
    console.error('[chat] 主流程失败：', e.message);
    if (!emitted) {
      try {
        send('notice', { text: '模型没接上，先用本地引擎应你。' });
        const r = await localTurn(text, sendTracked, st, ctx);
        ctx.asst = r.asst;
        ctx.analysis = r.analysis;
        emitServe(sendTracked, st, ctx);
      } catch (e2) {
        send('error', { message: '回应失败：' + e2.message });
      }
    } else {
      send('notice', { text: '模型连接中断，刚才那段可能不完整。' });
    }
  }

  send('done', { state: store.publicState() });
  res.end();
}

/* ------------------------------------------------------------------ */
/* 路由                                                                */
/* ------------------------------------------------------------------ */

async function handle(req, res, u) {
  const p = u.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, X-Assistant',
      'Access-Control-Allow-Methods': 'GET,POST,DELETE'
    });
    return res.end();
  }

  try {
    if (p === '/api/health') {
      return json(res, 200, {
        ok: true,
        // 认人用的：启动时靠它判断"这个端口上是不是已经有一份 Sherlot"
        app: 'sherlot',
        engine: llm.available() ? 'llm' : 'local',
        at: store.nowISO(),
        platform: platform.caps(),
        // 是不是坐在这台机器前：局域网进来的人不该看到"退出程序"这种按钮
        local: lan.isLocal(req),
        port: PORT
      });
    }

    if (p === '/api/state' && req.method === 'GET') {
      {
        const st0 = store.get();
        const v = serveView(st0);
        return json(res, 200, Object.assign(store.publicState(), { serve: v.actions, push: v.push }));
      }
    }

    if (p === '/api/chat' && req.method === 'POST') return handleChat(req, res);

    /*
     * 一键导出档案：赛前按一下，得到一个能带走的 zip。
     *
     * 只读磁盘上已经落好的那份，所以先 flush——不然刚说的那句话可能还只在内存里，
     * 导出来正好缺掉最新的一句，那这份包就没意义了。
     * 包里不带 Key（lib/backup.js 里抹掉），所以可以直接发给评委。
     * ?files=1 才把 docs/、files/、wallpaper.jpg 一起带上。
     */
    if (p === '/api/backup/info' && req.method === 'GET') {
      store.flush();
      const want = u.searchParams.get('files') === '1';
      return json(res, 200, backup.info({ dir: store.DATA_DIR, includeFiles: want }));
    }

    if (p === '/api/backup' && req.method === 'GET') {
      store.flush();
      const want = u.searchParams.get('files') === '1';
      const pack = backup.make({ dir: store.DATA_DIR, includeFiles: want });
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': 'attachment; filename="' + pack.name + '"',
        'Content-Length': pack.buffer.length,
        'Cache-Control': 'no-store'
      });
      return res.end(pack.buffer);
    }

    /* ---- 局内旁路：开了就只聊天、只动手，不拆词不画像不落库 ---- */
    if (p === '/api/ephemeral') {
      if (req.method === 'GET') {
        return json(res, 200, Object.assign({}, store.ephemeralInfo(), { state: store.publicState() }));
      }
      let body;
      try { body = await readBody(req); } catch (e) { body = {}; }
      /*
       * 退出旁路时有三种交代：
       *   {on:false}              → 整段作废，一条不留（「否」）
       *   {on:false, keep:[id…]}  → 只留点中的那几条，其余作废（「是」）
       *   {on:true}               → 进入旁路
       * keep 只认数组，别的形状当没给——宁可全清，也不能凭一个脏值往档案里塞东西。
       */
      const keep = Array.isArray(body.keep) ? body.keep.map(String).slice(0, 400) : null;
      const info = store.setEphemeral(!!body.on, { clear: !!body.clear, keep });
      return json(res, 200, Object.assign({}, info, { state: store.publicState() }));
    }

    /* ---- 工坊：三个模块，进去只干活；对话按模块留着，下次接着看 ---- */
    if (p === '/api/workshop') {
      if (req.method === 'GET') {
        return json(res, 200, Object.assign({}, store.workshopInfo(), { state: store.publicState() }));
      }
      let body;
      try { body = await readBody(req); } catch (e) { body = {}; }
      // { mod, action:'enter'|'exit'|'clear' }
      const action = String(body.action || (body.mod ? 'enter' : 'exit'));
      let info;
      if (action === 'clear') info = store.clearWorkshop(body.mod ? String(body.mod) : null);
      else if (action === 'exit') info = store.setWorkshop(null);
      else info = store.setWorkshop(String(body.mod || ''));
      return json(res, 200, Object.assign({}, info, { state: store.publicState() }));
    }

    /* ---- 文件：base64 上传 → 落盘 → 提取 ---- */
    if (p === '/api/upload' && req.method === 'POST') {
      let body;
      try { body = await readBody(req, 32 * 1024 * 1024); } catch (e) {
        return json(res, 413, { error: '文件太大了（上限 20MB）' });
      }
      const name = path.basename(String(body.name || 'file')).replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'file';
      const b64 = String(body.data || '').replace(/^data:[^,]*,/, '');
      if (!b64) return json(res, 400, { error: '没有收到文件内容' });
      const buf = Buffer.from(b64, 'base64');
      if (!buf.length) return json(res, 400, { error: '文件是空的' });
      if (buf.length > 20 * 1024 * 1024) return json(res, 413, { error: '文件太大了（上限 20MB）' });

      fs.mkdirSync(filesDir(), { recursive: true });
      const safe = store.uid('f') + '-' + name;
      const abs = path.join(filesDir(), safe);
      fs.writeFileSync(abs, buf);

      const r = extract.extractBuffer(buf, name);
      const file = store.addFile(Object.assign({}, r, {
        path: abs,
        text: r.text,
        preview: String(r.text || '').slice(0, 300)
      }));
      return json(res, 200, { file: store.pubFile(file), state: store.publicState() });
    }

    /* ---- 语音：浏览器自带识别不灵时的后路，录音直接丢给转写服务 ---- */
    if (p === '/api/asr' && req.method === 'POST') {
      const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
        || String(u.searchParams.get('mime') || 'audio/webm');
      let buf;
      try {
        buf = await readRaw(req, asr.MAX_BYTES);
      } catch (e) {
        return json(res, 413, { ok: false, code: 'TOO_LARGE', message: '这段录音太大了（上限 12MB）' });
      }
      if (!buf || !buf.length) return json(res, 400, { ok: false, code: 'EMPTY_AUDIO', message: '没有收到录音' });

      const cfg = store.get().config;
      const info = asrPublic(cfg);
      if (!info.ready) {
        // 没配转写不是错误：前端本来就该优先用浏览器自带的识别，这里只负责把原因说清
        return json(res, 200, { ok: false, code: 'NO_ASR', message: info.text, asr: info });
      }
      try {
        const lang = String(u.searchParams.get('lang') || 'zh').slice(0, 8);
        const r = await asr.transcribe(buf, mime, { cfg, lang });
        return json(res, 200, { ok: true, text: r.text, ms: r.ms, model: r.model, asr: info });
      } catch (e) {
        return json(res, 200, {
          ok: false,
          code: e.code || 'ASR_FAIL',
          message: e.message || '转写失败',
          detail: e.detail || '',
          asr: info
        });
      }
    }

    /* ---- 推送：前端轮询，服务端只算该不该发 ---- */
    if (p === '/api/push/pending' && req.method === 'GET') {
      // 旁路时不生成新推送：推送是从画像里长出来的，这一轮不画像就没有可推的
      if (store.isEphemeral() || store.isWorkshop()) {
        return json(res, 200, { pushes: [], unread: [], eph: store.isEphemeral(), ws: store.isWorkshop() });
      }
      const st = store.get();
      const cands = push.evaluate(st, new Date());
      const created = cands.map(c => store.addPush(c)).filter(Boolean);
      return json(res, 200, { pushes: created, unread: store.unreadPushes() });
    }
    let pm = p.match(/^\/api\/push\/([\w-]+)\/read$/);
    if (pm && req.method === 'POST') {
      const it = store.readPush(pm[1]);
      return it ? json(res, 200, { push: it }) : json(res, 404, { error: '没有这条推送' });
    }

    /* ---- 工具：给界面看的清单 + 手动跑一次 ---- */
    if (p === '/api/tools' && req.method === 'GET') {
      return json(res, 200, { tools: tools.list(), system: require('./lib/syswin').digest() });
    }
    if (p === '/api/tools/run' && req.method === 'POST') {
      const body = await readBody(req);
      if (!tools.byName.has(body.name)) return json(res, 400, { error: '没有这个工具' });
      const r = await tools.run(body.name, body.args || {});
      return json(res, 200, { result: { tool: r.tool, ok: r.ok, summary: r.summary, ms: r.ms } });
    }

    /* ---- Office：生成 / 打开 / 导 PDF / 下载 ---- */
    if (p === '/api/office' && req.method === 'GET') {
      const det = await office.detect();
      return json(res, 200, {
        available: det.available, dir: det.dir, note: det.note,
        mode: det.mode || (platform.IS_WIN ? 'office' : 'system'),
        caps: office.caps(),
        kinds: ['word', 'excel', 'ppt'].map(k => ({
          key: k, label: office.KIND[k].label, icon: office.KIND[k].icon,
          ok: !!(det[k] && det[k].ok)
        })),
        docs: store.readDocs(12).map(office.pub)
      });
    }

    /* 手动把某条消息 / 某份交付物做成文件（卡片上的按钮走这里） */
    if (p === '/api/office/make' && req.method === 'POST') {
      const body = await readBody(req);
      const kind = ['word', 'excel', 'ppt'].includes(body.kind) ? body.kind : 'word';
      let src = null;
      let messageId = null;
      if (body.messageId) {
        const m = (store.get().messages || []).find(x => x.id === body.messageId);
        if (!m) return json(res, 404, { error: '找不到这条消息' });
        src = { text: m.content, payload: m.payload, title: body.title || (m.payload && m.payload.title) };
        messageId = m.id;
      } else if (body.payload) {
        src = { text: '', payload: body.payload, title: body.title || body.payload.title };
      } else if (body.text) {
        src = { text: String(body.text).slice(0, 12000), title: body.title };
      } else {
        const last = (store.get().messages || []).slice().reverse()
          .find(m => m.role === 'sherlot' && String(m.content || '').length > 40);
        if (!last) return json(res, 400, { error: '还没有能做成文件的内容' });
        src = { text: last.content, payload: last.payload };
        messageId = last.id;
      }
      const spec = office.specFrom(src, kind);
      const rec = await office.produce({ kind, spec, messageId });
      if (messageId) {
        const m = (store.get().messages || []).find(x => x.id === messageId);
        if (m) { m.docs = (m.docs || []).concat([office.pub(rec)]); store.save(); }
      }
      return json(res, 200, { doc: office.pub(rec), docs: store.readDocs(8).map(office.pub) });
    }

    if (p === '/api/office/open' && req.method === 'POST') {
      const body = await readBody(req);
      const rec = body.id ? store.getDoc(String(body.id)) : null;
      const target = rec ? rec.path : String(body.path || '');
      if (!target) return json(res, 400, { error: '要一个文件' });
      if (!fs.existsSync(target)) return json(res, 404, { error: '文件不在了：' + target });
      const r = await office.openFile(target, office.guessKind(target));
      if (rec) { store.addDoc(Object.assign({}, rec, { opened: r.ok, app: r.app, openNote: r.note })); }
      return json(res, 200, { ok: r.ok, app: r.app, note: r.note, stats: r.stats, ms: r.ms });
    }

    if (p === '/api/office/pdf' && req.method === 'POST') {
      const body = await readBody(req);
      const rec = body.id ? store.getDoc(String(body.id)) : null;
      const target = rec ? rec.path : String(body.path || '');
      if (!target) return json(res, 400, { error: '要一个文件' });
      const r = await office.toPdf(target, office.guessKind(target));
      return json(res, 200, { pdf: r, url: '/api/office/file?path=' + encodeURIComponent(r.path) });
    }

    if (p === '/api/office/file' && req.method === 'GET') {
      const q = u.searchParams;
      const rec = q.get('id') ? store.getDoc(q.get('id')) : null;
      const target = rec ? rec.path : String(q.get('path') || '');
      const root = path.resolve(office.docsDir());
      const abs = path.resolve(target || '');
      // 只发自己生成的目录里的东西，别变成任意文件下载器
      if (!abs.startsWith(root + path.sep)) return json(res, 403, { error: '只能取它自己做的文件' });
      if (!fs.existsSync(abs)) return json(res, 404, { error: '文件不在了' });
      const ext = path.extname(abs).toLowerCase();
      res.writeHead(200, {
        'Content-Type': ext === '.pdf' ? 'application/pdf' : 'application/octet-stream',
        'Content-Length': fs.statSync(abs).size,
        'Content-Disposition': 'attachment; filename="' + encodeURIComponent(path.basename(abs)) + '"'
      });
      return fs.createReadStream(abs).pipe(res);
    }

    if (p === '/api/env' && req.method === 'POST') {
      const body = await readBody(req);
      // 旁路/工坊时不记现场：UA、时区、IP 这些本来就属于画像，这一段不采
      if (store.isEphemeral() || store.isWorkshop()) {
        return json(res, 200, { report: null, clues: [], eph: store.isEphemeral(), state: store.publicState() });
      }
      const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
        (req.socket.remoteAddress || '').replace('::ffff:', '') || 'unknown';
      const report = {
        at: store.nowISO(),
        ip,
        ua: String(body.ua || req.headers['user-agent'] || '').slice(0, 400),
        platform: String(body.platform || '').slice(0, 80),
        lang: String(body.lang || req.headers['accept-language'] || '').slice(0, 40),
        langs: String(body.langs || '').slice(0, 120),
        tz: String(body.tz || '').slice(0, 60),
        tzOffset: Number(body.tzOffset) || 0,
        screen: String(body.screen || '').slice(0, 40),
        viewport: String(body.viewport || '').slice(0, 40),
        cores: Number(body.cores) || null,
        touch: Number(body.touch) || 0,
        localTime: String(body.localTime || '').slice(0, 60)
      };
      detective.saveEnvReport(report);
      const clues = detective.envClues(report);
      const created = clues.map(c => store.mergeClue(c).clue);
      return json(res, 200, { report, clues: created, state: store.publicState() });
    }

    if (p === '/api/reminders' && req.method === 'POST') {
      const body = await readBody(req);
      const item = store.addReminder({
        title: String(body.title || '待办').slice(0, 40),
        detail: String(body.detail || '').slice(0, 200),
        dueAt: body.dueAt || null,
        untilAt: body.untilAt || null,
        leadMinutes: body.leadMinutes === undefined ? null : body.leadMinutes,
        leadAsked: body.leadMinutes !== undefined && body.leadMinutes !== null,
        repeat: body.repeat || 'none',
        source: 'manual',
        payloadStatus: 'generating'
      });
      // 手动添加也一样判重：同一件事同一个时间，不重复占一行
      const dup = item.__dup;
      // 这条要是把某条占位的窟窿补上了，挂在它上面的那一问也一起收掉
      store.syncPending();
      const res0 = { reminder: item };
      if (dup) res0.duplicate = dup;
      json(res, 200, res0);
      if (dup === 'skip') return;
      // 异步补交付物（改期后旧的那份也一并换掉）
      payload.ensure(item, store.get(), null).catch(() => {});
      return;
    }

    if (p === '/api/reminders/due' && req.method === 'GET') {
      const now = Date.now();
      // 按"该提醒的时刻"算，而不是事项本身的时间——用户可能要求提前一天
      const due = store.get().reminders.filter(r => {
        // 只到"整天/整段"的占位不进提醒队列：它没有钟点，提醒是在替用户编时间
        if (r.vague) return false;
        if (r.done || r.firedAt || !r.dueAt) return false;
        const t = agenda.notifyAt(r);
        return t != null && t <= now + 5000;
      });
      // 到点还没交付物的，临时补一份
      for (const r of due) {
        // 没有交付物，或者只有本地那份、还没让模型试过的，到点前再试一次
        const want = !r.payload || (r.payloadStatus === 'local' && !r.payloadTried);
        /*
         * 这里以前还要求"状态不是 generating"，本意是别和正在生成的那一路撞车；
         * 可真卡在 generating 的那条（模型给的日程没人接手）就永远轮不到——
         * 到点了也拿不出东西。现在只用 payloadTried 挡重复，状态不再当门。
         */
        if (want && !r.payloadTried) {
          r.payloadStatus = 'generating';
          store.updateReminder(r.id, { payloadTried: true });
          detective.buildDeliverable(r, store.get()).then(payload => {
            store.updateReminder(r.id, {
              payload,
              payloadStatus: payload && payload.from === 'llm' ? 'ready' : 'local'
            });
          }).catch(() => store.updateReminder(r.id, { payloadStatus: r.payload ? 'local' : 'failed' }));
        }
      }
      return json(res, 200, { due, now: new Date().toISOString() });
    }

    let m = p.match(/^\/api\/reminders\/([\w-]+)\/fired$/);
    if (m && req.method === 'POST') {
      const r = store.updateReminder(m[1], { firedAt: store.nowISO() });
      return r ? json(res, 200, { reminder: r }) : json(res, 404, { error: '没有这条日程' });
    }
    m = p.match(/^\/api\/reminders\/([\w-]+)$/);
    if (m && req.method === 'POST') {
      const body = await readBody(req);
      const r = store.get().reminders.find(x => x.id === m[1]);
      if (!r) return json(res, 404, { error: '没有这条日程' });
      const patch = {};
      if (body.title) patch.title = String(body.title).slice(0, 40);
      if (body.dueAt !== undefined) patch.dueAt = body.dueAt;
      if (body.repeat) patch.repeat = body.repeat;
      // 换类别：只认那七个（store 里还会再校验一次，认不出的回落"其他"）
      if (body.cat !== undefined) patch.cat = body.cat;
      // 提前量：0 = 准时，null = 还没定（会再问一次）
      if (body.leadMinutes !== undefined) {
        const lm = body.leadMinutes === null ? null : agenda.clampLead(body.leadMinutes);
        patch.leadMinutes = lm;
        patch.leadAsked = lm !== null;
        // 已经提醒过、但新提前量落在将来，就重新算一次；别把已完成的又翻出来
        if (r.firedAt && !r.done && lm !== null) {
          const t = agenda.notifyAt({ dueAt: r.dueAt, leadMinutes: lm, createdAt: r.createdAt });
          if (t != null && t > Date.now()) patch.firedAt = null;
        }
      }
      if (body.firedAt === null) patch.firedAt = null;
      if (typeof body.done === 'boolean') {
        // 重复日程：完成即顺延到下一个周期，不算真正结束
        if (body.done && r.repeat && r.repeat !== 'none') {
          const step = r.repeat === 'daily' ? 86400000 : 7 * 86400000;
          let next = new Date(r.dueAt || Date.now()).getTime() + step;
          while (next < Date.now()) next += step;
          patch.dueAt = new Date(next).toISOString();
          patch.done = false;
          patch.firedAt = null;
        } else {
          patch.done = body.done;
        }
      }
      const updated = store.updateReminder(m[1], patch);
      // 他在记事簿里把时间定了 / 把这条做完了：留在这一条上的追问就不用再问了
      store.syncPending();
      return json(res, 200, { reminder: updated });
    }
    if (m && req.method === 'DELETE') {
      const ok = store.removeReminder(m[1]);
      store.syncPending();
      return json(res, ok ? 200 : 404, { ok });
    }

    // 批量处理：遗忘 / 修改 / 合并。放在单条删除之前，否则会被 :id 抢走
    if (p === '/api/clues/batch' && req.method === 'POST') {
      const body = await readBody(req);
      const ids = (Array.isArray(body.ids) ? body.ids : [])
        .filter(x => typeof x === 'string' && x).slice(0, 500);
      if (!ids.length) return json(res, 400, { error: '没有选中任何线索' });
      let out;
      if (body.op === 'forget') out = store.batchForget(ids);
      else if (body.op === 'patch') out = store.batchPatch(ids, body.patch);
      else if (body.op === 'merge') out = store.mergeClues(ids, body.targetId);
      else return json(res, 400, { error: '不认识的操作：' + String(body.op || '') });
      return json(res, 200, Object.assign({ ok: true, op: body.op }, out, { state: store.publicState() }));
    }

    if (p === '/api/clues/undo' && req.method === 'POST') {
      const r = store.undoBatch();
      if (!r) return json(res, 409, { error: '没有可撤销的批量操作' });
      return json(res, 200, Object.assign({ ok: true }, r, { state: store.publicState() }));
    }

    m = p.match(/^\/api\/clues\/([\w-]+)$/);
    if (m && req.method === 'DELETE') {
      const ok = store.forgetClue(m[1]);
      return json(res, ok ? 200 : 404, { ok, state: store.publicState() });
    }

    m = p.match(/^\/api\/probes\/([\w-]+)$/);
    if (m && req.method === 'DELETE') {
      const ok = store.dropProbe(m[1]);
      return json(res, ok ? 200 : 404, { ok, state: store.publicState() });
    }

    // 外观：换一个主题色。只认白名单里的 id，脏值回落默认，不会把界面弄坏
    if (p === '/api/ui' && req.method === 'POST') {
      const body = await readBody(req);
      const id = store.setTheme(body.theme);
      // 选了色卡就是"我要这套颜色"：照片推出来的那套让位，背景一起收起来。
      // 不这么做的话，壁纸开着时点色卡界面一个像素都不变，看着像坏了。
      const dropped = !!store.wallOf();
      if (dropped) store.clearWall();
      return json(res, 200, {
        ui: { theme: id, wall: null },
        themes: store.publicState().themes,
        changed: id !== String(body.theme || '').trim().toLowerCase(),
        droppedWall: dropped
      });
    }

    /* ---- 外观：自己的照片当背景（浏览器裁好、算好主色，服务器只落盘） ---- */
    if (p === '/api/ui/wallpaper') {
      if (req.method === 'GET') {
        const file = store.wallFile();
        let st;
        try { st = fs.statSync(file); } catch (_) { return json(res, 404, { error: '还没有背景图' }); }
        const wall = store.wallOf();
        const lastMod = st.mtime.toUTCString();
        // 地址里的 v 就是对得上的那一版：同一地址永远是同一张图，可以放心长缓存
        const immutable = !!wall && String(u.searchParams.get('v') || '') === String(wall.at);
        const cache = immutable ? 'public, max-age=31536000, immutable' : 'no-cache';
        const ims = req.headers['if-modified-since'];
        if (ims) {
          const since = Date.parse(ims);
          if (Number.isFinite(since) && Math.floor(st.mtimeMs / 1000) * 1000 <= since) {
            res.writeHead(304, { 'Cache-Control': cache, 'Last-Modified': lastMod });
            return res.end();
          }
        }
        return fs.readFile(file, (err, buf) => {
          if (err) return json(res, 404, { error: '背景图读不出来' });
          res.writeHead(200, {
            'Content-Type': 'image/jpeg',
            'Content-Length': buf.length,
            'Cache-Control': cache,
            'Last-Modified': lastMod
          });
          res.end(buf);
        });
      }

      if (req.method === 'POST') {
        let body;
        try { body = await readBody(req, 16 * 1024 * 1024); } catch (e) {
          return json(res, 413, { error: '图片太大了（上限 8MB）' });
        }
        const b64 = String(body.data || '').replace(/^data:[^,]*,/, '');
        if (!b64) return json(res, 400, { error: '没有收到图片' });
        const buf = Buffer.from(b64, 'base64');
        if (buf.length > 8 * 1024 * 1024) return json(res, 413, { error: '图片太大了（上限 8MB）' });
        // 浏览器那边已经统一转了 JPEG，这里再核一遍文件头：别把别的东西当图存下来
        if (buf.length < 4 || buf[0] !== 0xFF || buf[1] !== 0xD8 || buf[2] !== 0xFF) {
          return json(res, 400, { error: '只收 JPEG 图片' });
        }
        // 主色由服务器从缩略样本里自己算：客户端的说法一概不信，换张图也不会串色
        // 样本只该是 64 像素宽那点东西；给个上限，别让人拿一份几兆的数组来算到天亮
        const sample = Buffer.from(String(body.sample || ''), 'base64');
        if (sample.length < 48 || sample.length % 3 || sample.length > 192000) {
          return json(res, 400, { error: '照片读不出来，换一张试试' });
        }
        const pal = theme.paletteFrom(sample);
        const wall = store.setWall(buf, pal.hex, pal.lum);
        return json(res, 200, {
          ok: true,
          ui: { theme: store.themeOf(), wall },
          themes: store.publicState().themes
        });
      }

      if (req.method === 'DELETE') {
        store.clearWall();
        return json(res, 200, { ok: true, ui: { theme: store.themeOf(), wall: null } });
      }

      return json(res, 405, { error: '不支持的方法' });
    }

    if (p === '/api/config' && req.method === 'POST') {
      const body = await readBody(req);
      const cfg = store.get().config;
      if (typeof body.baseUrl === 'string' && body.baseUrl.trim()) cfg.baseUrl = body.baseUrl.trim();
      if (typeof body.model === 'string' && body.model.trim()) cfg.model = body.model.trim();
      if (typeof body.apiKey === 'string') {
        const k = body.apiKey.trim();
        if (k === '__clear__') cfg.apiKey = '';
        else if (k) cfg.apiKey = k;
      }
      if (typeof body.searchProvider === 'string' && body.searchProvider.trim()) {
        const v = body.searchProvider.trim().toLowerCase();
        if (['auto', 'ddg', 'tavily', 'bing'].includes(v)) cfg.searchProvider = v;
      }
      // 语音转写：可选。留空 = 不单独配，能借主连接就借，借不上就只靠浏览器识别
      if (typeof body.asrBaseUrl === 'string') {
        const v = body.asrBaseUrl.trim();
        if (v && !/^https?:\/\//i.test(v)) return json(res, 400, { error: '转写地址要以 http:// 或 https:// 开头' });
        cfg.asrBaseUrl = v.slice(0, 300);
      }
      if (typeof body.asrModel === 'string') {
        cfg.asrModel = body.asrModel.trim().replace(/[^\w.\-:/@]/g, '').slice(0, 60);
      }
      if (typeof body.asrKey === 'string') {
        const k = body.asrKey.trim();
        if (k === '__clear__') cfg.asrKey = '';
        else if (k) cfg.asrKey = k;
      }
      if (typeof body.searchKey === 'string') {
        const k = body.searchKey.trim();
        if (k === '__clear__') cfg.searchKey = '';
        else if (k) cfg.searchKey = k;
      }
      store.save();
      return json(res, 200, { config: store.publicState().config });
    }

    if (p === '/api/config/test' && req.method === 'POST') {
      if (!llm.available()) return json(res, 200, { ok: false, message: '还没有配置 API Key' });
      try {
        const t0 = Date.now();
        const reply = await llm.chat([{ role: 'user', content: '只回复两个字：在的' }], { temperature: 0.2, maxTokens: 16, timeout: 30000 });
        return json(res, 200, { ok: true, message: `连通正常（${Date.now() - t0}ms）：${String(reply).slice(0, 20)}`, config: store.publicState().config });
      } catch (e) {
        return json(res, 200, { ok: false, message: '连接失败：' + e.message.slice(0, 160) });
      }
    }

    /*
     * 退出程序。
     *
     * 做成应用之后没有黑窗口可以按 Ctrl+C，用户关掉那个窗口，后台还留着 70MB 的进程，
     * 下次双击又起一份、去抢同一份档案。所以给自己留一个体面的出口。
     *
     * 只认本机：局域网里别人也能连进来，不能让他按一下就把这台机器上的服务关了。
     * 先 flush 再退：不等那 150ms 的自动保存，刚说的话立刻落盘。
     */
    if (p === '/api/quit' && req.method === 'POST') {
      if (!lan.isLocal(req)) return json(res, 403, { error: '只能在这台机器上关掉它' });
      store.flush();
      json(res, 200, { ok: true, bye: true });
      // 给这次响应留出写出去的时间，再退；慌着 exit 会让前端看到一个断掉的请求
      setTimeout(() => process.exit(0), 150);
      return;
    }

    if (p === '/api/reset' && req.method === 'POST') {
      const body = await readBody(req);
      // 这里指的永远是主对话；工坊那一格有自己的清空（/api/workshop 的 clear）
      if (body.scope === 'chat') store.newSessionFor(store.curId());
      else store.resetAll();
      return json(res, 200, { state: store.publicState() });
    }

    /* ---- 助手：新建 / 切换 / 改名 / 删除 ---- */
    if (p === '/api/assistants' && req.method === 'GET') {
      return json(res, 200, { list: store.listAssistants(), activeId: store.curId() });
    }

    /* 新建助手向导要的选项：性别、回复风格、默认名 */
    if (p === '/api/persona/options' && req.method === 'GET') {
      return json(res, 200, persona.options());
    }

    if (p === '/api/assistants' && req.method === 'POST') {
      let body;
      try { body = await readBody(req); } catch (e) { return json(res, 400, { error: '请求格式有误' }); }
      const op = String(body.op || 'create');

      if (op === 'create') {
        const a = store.createAssistant({
          name: body.name, gender: body.gender, style: body.style, userName: body.userName
        });
        store.switchAssistant(a.id);
        // 换到新助手再取状态：它眼里一片空白，这才是"全新"
        return json(res, 200, Object.assign(store.run(a.id, () => store.publicState()), {
          created: a,
          serve: store.run(a.id, () => serve.actions(store.get()))
        }));
      }

      if (op === 'switch') {
        const r = store.switchAssistant(String(body.id || ''));
        if (!r.ok) return json(res, 404, { error: r.error });
        return json(res, 200, Object.assign(store.run(r.activeId, () => store.publicState()), {
          serve: store.run(r.activeId, () => serve.actions(store.get()))
        }));
      }

      if (op === 'rename') {
        const r = store.renameAssistant(String(body.id || ''), body.name);
        if (!r) return json(res, 400, { error: '名字不能为空' });
        return json(res, 200, { ok: true, assistant: r, list: store.listAssistants() });
      }

      if (op === 'delete') {
        const here = store.curId();
        const r = store.removeAssistant(String(body.id || ''));
        if (!r.ok) return json(res, 400, { error: r.error });
        // 删的是当前这个才回默认助手；删别人就别把人带走
        const to = r.id === here ? r.activeId : here;
        return json(res, 200, Object.assign(store.run(to, () => store.publicState()), {
          removed: r,
          serve: store.run(to, () => serve.actions(store.get()))
        }));
      }

      if (op === 'reset') {
        store.newSessionFor(store.curId());
        return json(res, 200, Object.assign(store.publicState(), {
          serve: serve.actions(store.get())
        }));
      }

      return json(res, 400, { error: '不认识的操作' });
    }

    if (p.startsWith('/api/')) return json(res, 404, { error: '接口不存在' });

    return serveStatic(req, res, p);
  } catch (e) {
    console.error('[server]', e);
    if (!res.headersSent) return json(res, 500, { error: e.message });
    try { res.end(); } catch (_) { }
  }
}

/**
 * 每个请求带上"我是哪个助手"：优先请求头 X-Assistant，其次 ?a=。
 * 拿不到就用上次用的那个。确定之后把整条异步链钉在它上面——
 * 中途别的助手再进来，也改不掉这一轮的归属。
 */
const server = http.createServer((req, res) => {
  let u;
  try { u = new URL(req.url, 'http://' + (req.headers.host || 'localhost')); }
  catch (_) { return json(res, 400, { error: '地址不对' }); }

  /*
   * 局域网口令闸门。单机模式（127.0.0.1）NEED_KEY 是 false，这里一行都不执行，
   * 一个人用的时候不该多一步输密码。
   *
   * 放行的只有三样：
   *   /api/health  连不连得上——手机第一次打不开时，得能先分清是网络问题还是口令问题
   *   /__key       交口令（自己就是门）
   *   带 ?k= 的链接 收下 cookie 之后立刻跳回干净地址，地址栏不留口令
   */
  if (NEED_KEY) {
    const k = lanKey();
    if (u.pathname === '/__key' && req.method === 'POST') return lan.submit(req, res, { token: k.token });
    // 坐在这台机器前的人不用输：只认 TCP 那一头，伪造的 X-Forwarded-For 不算
    if ((KEY_ALL || !lan.isLocal(req)) && u.pathname !== '/api/health') {
      const hit = lan.from(req, u, k.token);
      if (!hit.ok) {
        // 接口给 JSON，页面给那张卡片：浏览器打开时看到的是能输入的东西，不是一段 {"error":...}
        if (u.pathname.startsWith('/api/')) return lan.denyJson(res, 401);
        return lan.deny(res, lan.page({ to: u.pathname + (u.search || '') }), 200);
      }
      if (hit.via === 'query') return lan.adopt(res, u, k.token);
    }
  }

  const asked = String(req.headers['x-assistant'] || u.searchParams.get('a') || '').slice(0, 40);
  const known = asked && store.listAssistants().some(a => a.id === asked);
  const id = known ? asked : store.activeId();

  store.run(id, () => handle(req, res, u).catch(e => {
    console.error('[server] 未捕获：', e);
    if (!res.headersSent) { try { json(res, 500, { error: e.message }); } catch (_) { } }
    else { try { res.end(); } catch (_) { } }
  }));
});

function onListening() {
  const cfg = store.publicState().config;
  const caps = platform.caps();
  const isLan = HOST === '0.0.0.0' || HOST === '::';
  console.log('');
  console.log('  ╭──────────────────────────────────────────╮');
  console.log('  │   Sherlot · 记事小盒 & 兼职侦探           │');
  console.log('  ╰──────────────────────────────────────────╯');
  console.log('   系统   ' + platform.label());
  // 展示也写 127.0.0.1：跟自动打开的那个地址保持一致，免得"它开的能开、我粘的打不开"
  console.log('   地址   http://' + (HOST === '127.0.0.1' || HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : HOST) + ':' + PORT);
  if (isLan) {
    // 内网地址优先；VPN / 虚拟网卡在有真实网卡时不报
    const all = platform.netAddrs();
    const real = all.filter(a => !a.virtual);
    const addrs = (real.length ? real : all).slice(0, 2);
    if (addrs.length) {
      console.log('   同网段 ' + addrs.map(a => 'http://' + a.address + ':' + PORT + '（' + a.iface + '）').join('  '));
    } else {
      console.log('   同网段 （没读到可用地址，用 ipconfig / ifconfig 看一眼本机 IP）');
    }
    console.log('          （局域网模式：同一网络下的人都能打开。除这台机器外，第一次要输下面的口令）');
  }
  if (NEED_KEY) {
    const k = lanKey();
    console.log('   口令   ' + k.token + (k.from === 'new' ? '（新生成，已记进 config.json，下次还是它）' : ''));
    console.log('          这台机器自己打开不用输；手机 / 别的电脑第一次输一次，之后那台设备就记住了。');
  } else if (WANT_LAN || LAN_OPEN) {
    console.log('   口令   （没开：谁都能打开，也能替你删日程——只适合当场演示）');
  }
  console.log('   引擎   ' + (cfg.engine === 'llm' ? '大模型（' + cfg.model + '）' : '本地推理（未配置 Key，可在设置里接入）'));
  console.log('   Office ' + (caps.officeAuto ? '本机 Word / Excel / PowerPoint' : '系统默认程序（文件照常生成）')
    + (caps.pdf ? '，可导 PDF' : ''));
  console.log('   档案   ' + path.resolve(process.env.SHERLOT_DATA || path.join(__dirname, 'data')));
  /*
   * 这些字本该由 start.bat 打印，但 cmd 读 .bat 用的是控制台码页：
   * 文件里的 UTF-8 中文会在字符中间被截断，剩下的半个字当成命令执行，
   * 于是每开一次就冒出几行 "不是内部或外部命令"。.bat 里现在全是 ASCII，
   * 中文从这儿出——Node 往控制台写字是 UTF-16，换哪种语言的 Windows 都对。
   */
  if (process.env.SHERLOT_FROM_BAT) {
    console.log('   窗口   关掉这个黑窗口就停止服务；也可以 设置 → 退出程序');
    console.log('          平时双击 Sherlot.vbs 就行：没有黑窗口，只出应用窗口');
  }
  if (isLan) {
    console.log('   提醒   口令只挡得住随手点开看看的人，挡不住真动手的；公共 Wi-Fi 上别久开。');
  }
  console.log('');

  /*
   * 老档案里那些"标了准备中、其实没人接手"的日程，起来之后补一遍。
   * 放到三秒后：先让页面拿得到初始状态，别为了补交付物把首屏拖住；
   * 之后每十分钟看一次，只为将来再出现这种半截状态兜底（平时一条都挑不出来）。
   */
  setTimeout(() => { payload.sweep().catch(() => { }); }, 3000);
  const sweepTimer = setInterval(() => { payload.sweep().catch(() => { }); }, 10 * 60 * 1000);
  if (sweepTimer.unref) sweepTimer.unref();

  // 启动后自动开窗口（本地小工具，省得手动敲地址）
  if (!process.env.SHERLOT_NO_OPEN && !ARGV.includes('--no-open')) {
    /*
     * 地址写 127.0.0.1，不写 localhost：有的 Windows 上 localhost 先解析到 ::1，
     * 而服务只听着 IPv4，浏览器会打开一个"打不开"的页面——看着就像没打开。
     *
     * 用 --app 开：没有地址栏、没有标签页，任务栏里是独立的一项。
     * 找不到 Chromium 系浏览器就退回默认浏览器——宁可像网页，不可打不开。
     */
    const url = 'http://127.0.0.1:' + PORT;
    let r = null;
    try {
      r = shell.openWindow(url);
    } catch (e) {
      // 开不了不至于让服务起不来，但得说清楚，别让人以为程序坏了
      console.log('   窗口   没能自动打开：' + (e.message || '未知原因'));
    }
    if (r && r.ok) {
      console.log('   窗口   ' + (r.app
        ? '应用窗口已打开（' + r.via + '，没有地址栏）'
        : '已用默认浏览器打开（这台机器上没有 Edge / Chrome，装一个会更像应用）'));
    } else {
      console.log('           手动访问 ' + url + ' 就行，服务已经在跑。');
    }
    console.log('');
  }
}

/*
 * 起服务：端口被占就换下一个再试。
 *
 * 以前 server.listen 没有 error 处理，7788 被占（最常见的原因：上一次的窗口还开着，
 * 或者另一个终端里也跑着一份）是一屏红色堆栈，看着像程序坏了。其实换一个端口就能用。
 * 所以：占着就往后找，最多试十个；实在都被占，才把话说清楚——关掉那个窗口，
 * 或者自己指定一个端口。注意浏览器只在真起来了之后才打开，地址永远是真的那一个。
 */
const PORT_TRIES = 10;

function startServer(port, left) {
  PORT = port;
  const onError = err => {
    server.removeListener('error', onError);
    const busy = err && err.code === 'EADDRINUSE';
    if (busy && left > 1) {
      console.log('   端口 ' + port + ' 被占用了（多半是上一次的窗口还没关），换成 ' + (port + 1) + ' 再试。');
      startServer(port + 1, left - 1);
      return;
    }
    if (busy) {
      console.log('');
      console.log('  ' + port + ' 附近连着 ' + PORT_TRIES + ' 个端口都占着，起不来了。');
      console.log('  两个办法：');
      console.log('    1) 把多余的那个 Sherlot 窗口关掉，再双击 start.bat；');
      console.log('    2) 自己指定一个空闲端口：');
      console.log('       start.bat --port 7800          （Windows）');
      console.log('       PORT=7800 npm start            （macOS / Linux）');
      console.log('');
      process.exit(1);
    }
    // 端口被占之外的事（没权限、地址不合法）：原样说出来，别吞
    console.log('');
    console.log('  服务起不来：' + ((err && err.message) || err));
    if (err && err.code === 'EACCES') {
      console.log('  这个端口要用管理员权限才能开，换一个 1024 以上的：start.bat --port 7800');
    }
    console.log('');
    process.exit(1);
  };
  server.once('error', onError);
  server.listen(port, HOST, () => {
    server.removeListener('error', onError);
    // 起来之后还得有个兜底：运行中再出错，不该是一屏没人管的红字
    server.on('error', e => console.error('[server] ' + ((e && e.message) || e)));
    onListening();
  });
}

/**
 * 启动前先问一句：这个端口上是不是已经有一份 Sherlot 在跑？
 *
 * 以前的处理是"端口被占就往后换一个"。一个人用没问题，但双击两次就会变成
 * 两个进程同时读写同一个 data/state.json——没有文件锁，后写的会把先写的盖掉。
 * 做成应用之后这件事更容易发生（图标双击两下、或者关窗口时忘了它在后台）。
 *
 * 所以先认人：/api/health 里带着 app:"sherlot"，是自家人就只把窗口叫出来，
 * 这一份立刻退掉，一个字节都不写。
 */
async function boot() {
  const url = 'http://127.0.0.1:' + PORT;
  const hit = await shell.probe(PORT);
  if (hit) {
    console.log('');
    console.log('  Sherlot 已经在跑了：' + url);
    console.log('  再起一份只会去抢同一份档案，所以这一次只帮你把窗口叫出来。');
    if (!process.env.SHERLOT_NO_OPEN && !ARGV.includes('--no-open')) {
      let r = null;
      try { r = shell.openWindow(url); } catch (_) { }
      console.log('  窗口   ' + (r && r.ok ? '已打开（' + r.via + '）' : '没能打开，手动访问 ' + url));
    }
    // 这一份没读过档案；把内存里的引用放掉，退出钩子就不会写回一个空档案
    store.dispose();
    process.exit(0);
  }
  startServer(PORT, PORT_TRIES);
}

boot();

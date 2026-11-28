'use strict';
/**
 * 局域网口令：只在"这台机器之外的人也能连上来"时才要一句口令
 *
 * 单机模式（127.0.0.1）根本不启用——一个人用的东西，每次打开还要输密码，
 * 那是给自己添堵。
 *
 * 局域网模式（--lan）下，同网段任何人打开那个地址就能看到全部档案，
 * 还能替你删日程。所以这里做三件事：
 *   ① 发一个八位口令（去掉 0/O/1/I 这些看不清的字母），存在 config.json 里，
 *      重启不变，手机输一次就记住了（cookie 一年）；
 *   ② 没口令的一律挡在门外：页面给一张"输口令"的卡片，接口回 401 JSON；
 *   ③ 连错五次锁半分钟，别让人拿脚本在这台机器上慢慢试。
 *
 * 口令永远不出现在 /api/state 里（publicState 的 config 是白名单），
 * 只打在启动窗口那一行——那个窗口只有坐在机器前的人看得见。
 */
const crypto = require('crypto');

const COOKIE = 'sherlot_key';
// 去掉了 0 O 1 I：手抄 / 口述的时候最容易错的就是这四个
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const LEN = 8;
const MAX_AGE = 365 * 24 * 3600;      // cookie 记一年：这是个私人小盒子，不是网银
const LIMIT = 5;                       // 连错几次
const COOL = 30 * 1000;                // 锁多久
const TRIES_MAX = 500;                 // 记性有个头，别把全网的 IP 都攒着

/** 生成一个口令：ABCD-2345。rand 可注入，测试里就不用猜随机数 */
function make(rand) {
  const buf = rand || crypto.randomBytes(LEN);
  let s = '';
  for (let i = 0; i < LEN; i++) s += ALPHABET[buf[i] % ALPHABET.length];
  return s.slice(0, 4) + '-' + s.slice(4);
}

/** 只留字母数字并转大写：ABCD-2345 / abcd 2345 / ABCD2345 是同一个口令 */
function norm(s) {
  return String(s == null ? '' : s).toUpperCase().replace(/[^0-9A-Z]/g, '');
}

/** 定长比较：不因为"前几位对了"而多花一点时间 */
function same(a, b) {
  const x = Buffer.from(norm(a));
  const y = Buffer.from(norm(b));
  if (!x.length || x.length !== y.length) return false;
  try { return crypto.timingSafeEqual(x, y); } catch (e) { return false; }
}

/**
 * 这次用哪个口令
 *   given：命令行 --key / 环境变量 SHERLOT_KEY 指定的（演示时想用固定口令就靠它）
 *   store：config.json 里存着的；没有就生成一个存进去
 */
function tokenOf(store, given) {
  if (norm(given).length >= 6) return { token: String(given).trim(), from: 'given' };
  const saved = typeof store.lanKeyOf === 'function'
    ? store.lanKeyOf()
    : (((store.get() || {}).config || {}).lanKey || '');
  if (norm(saved).length >= 6) return { token: saved, from: 'saved' };
  const token = make();
  if (typeof store.setLanKey === 'function') store.setLanKey(token);
  else {
    const cfg = (store.get() || {}).config || {};
    cfg.lanKey = token;
    try { store.save(); } catch (e) { /* 存不下也照用这一次，只是下次会换一个 */ }
  }
  return { token, from: 'new' };
}

function cookieOf(req) {
  const raw = String((req.headers && req.headers.cookie) || '');
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() !== COOKIE) continue;
    const v = part.slice(i + 1).trim();
    try { return decodeURIComponent(v); } catch (e) { return v; }
  }
  return '';
}

/** 请求里带没带口令：cookie（平时）/ 请求头（脚本）/ ?k=（复制链接时） */
function from(req, u, token) {
  const c = cookieOf(req);
  if (c && same(c, token)) return { ok: true, via: 'cookie' };
  const h = String((req.headers && req.headers['x-sherlot-key']) || '');
  if (h && same(h, token)) return { ok: true, via: 'header' };
  if (u && u.searchParams) {
    const q = String(u.searchParams.get('k') || '');
    if (q && same(q, token)) return { ok: true, via: 'query' };
  }
  return { ok: false, via: '' };
}

/**
 * 谁在敲门：只认 TCP 那一头，不认 X-Forwarded-For
 * 那个头是请求里自称的，谁都能写一句"我是 127.0.0.1"——本机免口令、连错计数
 * 都靠这个判断，认了假地址，这两道就一起废了。
 */
function ipOf(req) {
  const raw = (req.socket && (req.socket.remoteAddress || (req.socket.socket && req.socket.socket.remoteAddress))) || '';
  return String(raw).replace(/^::ffff:/, '') || 'unknown';
}

/** 就是这台机器自己（浏览器在本地打开 / start.bat 自动开的那一个） */
function isLocal(req) {
  const ip = ipOf(req);
  return ip === '127.0.0.1' || ip === '::1' || ip === '0:0:0:0:0:0:0:1';
}

/* ---- 连错就慢一点 ---- */
const tries = new Map();

function blocked(ip) {
  const t = tries.get(ip);
  if (!t || !t.until) return 0;
  const left = t.until - Date.now();
  return left > 0 ? left : 0;
}

function miss(ip) {
  const t = tries.get(ip) || { n: 0, until: 0 };
  t.n += 1;
  if (t.n >= LIMIT) { t.until = Date.now() + COOL; t.n = 0; }
  if (tries.size > TRIES_MAX) tries.clear();
  tries.set(ip, t);
  return t;
}

function clear(ip) { tries.delete(ip); }

function safeTo(p) {
  const s = String(p || '/');
  if (!s.startsWith('/') || s.startsWith('//')) return '/';
  return s.slice(0, 200);
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * 输口令那张卡片
 * 自己带全套样式：此时静态资源也要口令，不能指望 css/js（也不指望它联网）。
 * 版式照着主界面：深蓝底、青色细线、等宽小标签。
 */
function page(o) {
  const to = safeTo(o && o.to);
  const bad = (o && o.bad) || '';
  const wait = Math.ceil(((o && o.wait) || 0) / 1000);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Sherlot · 要一句口令</title>
<style>
  :root{--bg:#070a12;--panel:#111726;--line:rgba(124,152,255,.18);--acc:#3ee6dd;--dim:#8b97b8;--bad:#ff8b8b}
  *{box-sizing:border-box}
  html,body{height:100%}
  body{margin:0;background:radial-gradient(1200px 700px at 70% -10%,rgba(62,230,221,.10),transparent 60%),
    radial-gradient(900px 600px at 10% 110%,rgba(139,123,247,.12),transparent 60%),var(--bg);
    color:#e8eefc;font:15px/1.7 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
    display:flex;align-items:center;justify-content:center;padding:24px}
  .box{width:100%;max-width:380px;background:rgba(17,23,38,.82);border:1px solid var(--line);
    border-radius:18px;padding:26px 24px 22px;box-shadow:0 24px 60px rgba(0,0,0,.45);
    backdrop-filter:blur(8px)}
  .case{font:11px/1.4 ui-monospace,Menlo,Consolas,monospace;letter-spacing:.22em;color:var(--acc);opacity:.85}
  h1{font-size:19px;margin:8px 0 4px;font-weight:600}
  p{margin:0 0 18px;color:var(--dim);font-size:13px}
  label{display:block;font:11px/1.4 ui-monospace,Menlo,Consolas,monospace;letter-spacing:.16em;
    color:var(--dim);margin-bottom:8px}
  input{width:100%;padding:13px 14px;border-radius:11px;border:1px solid var(--line);
    background:rgba(7,10,18,.75);color:#e8eefc;font:600 18px/1.2 ui-monospace,Menlo,Consolas,monospace;
    letter-spacing:.16em;text-transform:uppercase;outline:none}
  input:focus{border-color:rgba(62,230,221,.55);box-shadow:0 0 0 3px rgba(62,230,221,.12)}
  button{width:100%;margin-top:14px;padding:12px;border:0;border-radius:11px;cursor:pointer;
    background:linear-gradient(120deg,#5470f7,#7a5cf0);color:#fff;font-size:15px;font-weight:600}
  button:active{transform:translateY(1px)}
  .bad{margin:0 0 14px;padding:9px 11px;border-radius:9px;background:rgba(255,139,139,.10);
    border:1px solid rgba(255,139,139,.28);color:var(--bad);font-size:13px}
  .tip{margin:16px 0 0;font-size:12px;color:var(--dim);opacity:.85}
  .tip b{color:#c7f4f0;font-weight:600}
</style>
</head>
<body>
  <form class="box" method="post" action="/__key">
    <div class="case">SHERLOT · LAN</div>
    <h1>这台机器开了局域网</h1>
    <p>同一网络下的人都能打开它，所以先对一句口令。</p>
    ${bad ? '<div class="bad">' + esc(bad) + '</div>' : ''}
    <label for="k">口令 · 八位，中间一个横杠</label>
    <input id="k" name="k" inputmode="latin" autocomplete="current-password"
           autocapitalize="characters" spellcheck="false" maxlength="20" autofocus
           placeholder="ABCD-2345">
    <input type="hidden" name="to" value="${esc(to)}">
    <button type="submit">进来</button>
    <p class="tip">口令在<b>启动 Sherlot 的那个窗口</b>里，<code>口令</code> 那一行。输对一次，这台设备下次就不用再输了。</p>
  </form>
</body>
</html>`;
}

/** 读一小段请求体：表单（浏览器）和 JSON（脚本）都认 */
function readSmall(req, limit) {
  return new Promise((resolve) => {
    let size = 0, over = false;
    const parts = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { over = true; parts.length = 0; try { req.resume(); } catch (e) { } return; }
      if (!over) parts.push(c);
    });
    req.on('end', () => {
      if (over) return resolve({});
      const raw = Buffer.concat(parts).toString('utf8');
      if (!raw) return resolve({});
      const type = String(req.headers['content-type'] || '');
      if (/json/i.test(type)) { try { return resolve(JSON.parse(raw)); } catch (e) { return resolve({}); } }
      const out = {};
      for (const kv of raw.split('&')) {
        const i = kv.indexOf('=');
        if (i < 0) continue;
        const k = decodeURIComponent(kv.slice(0, i).replace(/\+/g, ' '));
        out[k] = decodeURIComponent(kv.slice(i + 1).replace(/\+/g, ' '));
      }
      return resolve(out);
    });
    req.on('error', () => resolve({}));
  });
}

function deny(res, body, code) {
  res.writeHead(code || 403, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

/** 接口那边：不带页面，就一句 JSON，前端好处理 */
function denyJson(res, code) {
  const body = JSON.stringify({ error: '要在局域网里用，得先在首页输一次口令', needKey: true });
  res.writeHead(code || 401, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

/**
 * 交口令。
 *  成功 → 种 cookie，跳回原来想去的地方（地址栏不留 ?k=）
 *  失败 → 还是这张卡片，多一行红字；连错五次就先等半分钟
 */
async function submit(req, res, opt) {
  const token = opt.token;
  const ip = ipOf(req);
  const wait = blocked(ip);
  if (wait) return deny(res, page({ to: '/', wait, bad: '试得有点多，等 ' + Math.ceil(wait / 1000) + ' 秒再来。' }), 429);

  const body = await readSmall(req, 4096);
  const given = body.k || body.key || '';
  const to = safeTo(body.to || '/');

  if (!same(given, token)) {
    const t = miss(ip);
    const left = t.until ? '连着错了 ' + LIMIT + ' 次，等半分钟再来。' : '口令不对（还差 ' + (LIMIT - t.n) + ' 次就锁）。';
    return deny(res, page({ to, bad: left }), 403);
  }

  clear(ip);
  res.writeHead(303, {
    'Set-Cookie': COOKIE + '=' + encodeURIComponent(token) + '; Path=/; Max-Age=' + MAX_AGE + '; HttpOnly; SameSite=Lax',
    'Location': to,
    'Cache-Control': 'no-store',
    'Content-Length': 0
  });
  res.end();
}

/** 从网页上带 ?k= 进来的：收下 cookie，把地址栏里那串擦掉再跳 */
function adopt(res, u, token) {
  let to = u.pathname || '/';
  const rest = [];
  for (const [k, v] of u.searchParams) if (k !== 'k') rest.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
  if (rest.length) to += '?' + rest.join('&');
  res.writeHead(303, {
    'Set-Cookie': COOKIE + '=' + encodeURIComponent(token) + '; Path=/; Max-Age=' + MAX_AGE + '; HttpOnly; SameSite=Lax',
    'Location': to,
    'Cache-Control': 'no-store',
    'Content-Length': 0
  });
  res.end();
}

module.exports = {
  COOKIE, ALPHABET, LEN, LIMIT, COOL,
  make, norm, same, tokenOf, from, cookieOf, ipOf, isLocal,
  blocked, miss, clear, safeTo, page, submit, adopt, deny, denyJson, readSmall
};

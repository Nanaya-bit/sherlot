(() => {
'use strict';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
// 转义与 Markdown 排版都在 js/md.js 里（那里还要处理公式），这里只取来用
const esc = MDRender.esc;
const md = MDRender.md;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const S = {
  state: null,
  view: 'chat',
  sending: false,
  fired: new Set(),
  clueMap: new Map(),
  envCluesReady: false,
  liveRsn: null,
  lastProbe: null,
  // 档案批量处理：是否在批量模式、选中了哪些线索
  file: { batch: false, sel: new Set() },
  // 待发送的附件（上传完先挂在这里）
  pendingFile: null,
  // 工坊里待发送的附件：和主对话分开，切模块/退出就作废，别把 solve 的图发进 paper
  wsFile: null,
  wsUploading: false,
  // 它能为你做的事（服务端按画像算出来的动作）
  serveActions: [],
  pushSeen: new Set(),
  // 局内旁路：开着就只聊天、只动手。这一份消息只在内存里，不进档案
  eph: { on: false, since: null, msgs: [], files: [] },
  // 工坊：当前在哪个模块、三个模块各多少句、当前模块的对话（这份是落盘的）
  ws: { active: null, modules: [], msgs: [], files: [], cur: null },
  // 这一轮的话算谁的：发送那一刻钉死（true=工坊，false=主对话，null=不在发送中）
  chatInWs: null,
  wsLeaving: false,
  // 当前在跟哪个助手说话；每个请求都带着它走，服务端才知道读哪份档案
  asstId: '',
  // 记事簿里的日历：看哪个月、点了哪一天
  cal: { y: new Date().getFullYear(), m: new Date().getMonth(), pick: null },
  // 正在改哪一条的类别（展开那排颜色按钮）；null = 没在改
  catPick: null,
  // 外观：当前主题 id（真正生效的是 <style id="themeVars"> 里那套变量）
  theme: '',
  // 对话这一屏先画多少条旧话（翻更早的时候一页页加，见 renderFeed）
  feedShown: 200
};

const VIEW_META = {
  chat: { eye: 'INTERROGATION ROOM', title: '对话', sub: '你说的每一句，都会被拆成词，再变成线索。' },
  notes: { eye: 'CASE LOG', title: '记事簿', sub: '登记过的事，到点由它敲门。' },
  file: { eye: 'DETECTIVE FILE', title: '侦探档案', sub: '这是它眼里的你——可以一条条删，也可以勾起来整批改。' },
  reason: { eye: 'REASONING BOARD', title: '推理台', sub: '一句话怎么被拆成三条线，又怎么合成一个判断。' },
  workshop: { eye: 'THE WORKSHOP', title: '工坊', sub: '只干活的地方：不拆词、不画像，把手上这件事做完。' },
  scene: { eye: 'SCENE REPORT', title: '现场勘查', sub: '不用你开口，它先看到的东西。' },
  appearance: { eye: 'APPEARANCE', title: '外观', sub: '八种色调，或者一张自己的照片——版式一动不动。' }
};

/* ───────────── 工具 ───────────── */

/*
 * 这一段对话的"户口"：一个标签页一个。
 * 刷新还在（sessionStorage），关掉重开、另开一个窗口就是一个新的。
 * 每个请求都带着它走——服务端据此认出"他开了新的一段话"，
 * 上一问按"他没答"处理，不拿新对话的第一句去补旧问题。
 */
function freshConv() {
  return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
let convId = '';
try {
  convId = sessionStorage.getItem('sherlot.conv') || '';
  if (!convId) { convId = freshConv(); sessionStorage.setItem('sherlot.conv', convId); }
} catch (e) { convId = ''; }

function nextConv() {
  convId = freshConv();
  try { sessionStorage.setItem('sherlot.conv', convId); } catch (e) { }
  return convId;
}

async function api(path, opt) {
  const o = Object.assign({}, opt || {});
  o.headers = Object.assign(
    { 'Content-Type': 'application/json' },
    S.asstId ? { 'X-Assistant': S.asstId } : {},
    convId ? { 'X-Conversation': convId } : {},
    (opt && opt.headers) || {}
  );
  if (o.body && typeof o.body !== 'string') o.body = JSON.stringify(o.body);
  const r = await fetch(path, o);
  const t = await r.text();
  let j = null;
  try { j = t ? JSON.parse(t) : null; } catch (_) { j = { raw: t }; }
  if (!r.ok) throw new Error((j && (j.error || j.message)) || ('HTTP ' + r.status));
  return j;
}

function dimInfo(key) {
  return (S.state.dimensions || []).find(d => d.key === key) || { key, label: key, code: key.slice(0, 3).toUpperCase() };
}

function fmtTime(iso, withDay) {
  if (!iso) return '未定';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '未定';
  const p = n => String(n).padStart(2, '0');
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const tmr = new Date(now); tmr.setDate(tmr.getDate() + 1);
  const day = sameDay ? '今天' : (d.toDateString() === tmr.toDateString() ? '明天' : (d.getMonth() + 1) + '/' + d.getDate());
  const hm = p(d.getHours()) + ':' + p(d.getMinutes());
  return withDay === false ? hm : day + ' ' + hm;
}

function relTime(iso) {
  const d = new Date(iso);
  const diff = d.getTime() - Date.now();
  if (isNaN(diff)) return '';
  if (diff < 0) return '已过期 ' + Math.round(-diff / 60000) + ' 分钟';
  const m = Math.round(diff / 60000);
  if (m < 60) return '还有 ' + m + ' 分钟';
  if (m < 60 * 24) return '还有 ' + Math.floor(m / 60) + ' 小时 ' + (m % 60) + ' 分';
  return '还有 ' + Math.floor(m / 1440) + ' 天';
}

/** 提前量：分钟 → 「准时 / 提前 1 小时 / 提前 30 分钟」 */
function leadText(min) {
  if (min == null || min === '') return '待定';
  const n = Math.max(0, Math.round(Number(min) || 0));
  if (n === 0) return '准时';
  if (n % 1440 === 0) return '提前 ' + (n / 1440) + ' 天';
  if (n % 60 === 0) return '提前 ' + (n / 60) + ' 小时';
  return '提前 ' + n + ' 分钟';
}

/** 这条日程到底什么时候响：事项时间往前推你设的提前量；占位日程不响 */
function notifyAt(r) {
  if (!r || !r.dueAt || r.vague) return null;
  const due = new Date(r.dueAt).getTime();
  if (isNaN(due)) return null;
  let t = due - Math.max(0, Number(r.leadMinutes) || 0) * 60000;
  const born = r.createdAt ? new Date(r.createdAt).getTime() : NaN;
  if (!isNaN(born) && t < born + 60000) t = Math.min(born + 60000, due);
  return t;
}

/** 提前量选项：离那件事越近，能选的越短 */
function leadOptionsOf(dueAt) {
  const due = dueAt ? new Date(dueAt).getTime() : NaN;
  const mins = isNaN(due) ? 0 : Math.max(0, Math.floor((due - Date.now()) / 60000));
  const picks = mins > 36 * 60 ? [1440, 180, 60, 0]
    : mins > 3 * 60 ? [120, 60, 30, 0]
      : mins > 60 ? [30, 15, 5, 0]
        : [10, 5, 0];
  const out = [];
  for (const p of picks) {
    if (p > 0 && p >= mins) continue;
    if (!out.includes(p)) out.push(p);
  }
  if (!out.includes(0)) out.push(0);
  return out;
}

/* -- 日历：把"整天/整段"的占位和定好时间的日程画在同一张月历上 -- */

/** 这条日程在日历上怎么念：普通日程给时刻，一段事给起止，预测性日程给"全天/整段" */
function remWhenText(rem) {
  if (!rem || !rem.dueAt) return '未定时间';
  const a = new Date(rem.dueAt);
  const b = rem.untilAt ? new Date(rem.untilAt) : a;
  const cross = !isNaN(a.getTime()) && !isNaN(b.getTime())
    && (a.getFullYear() !== b.getFullYear() || a.getMonth() !== b.getMonth() || a.getDate() !== b.getDate());
  if (rem.vague) {
    if (cross) {
      const md = d => (d.getMonth() + 1) + '/' + d.getDate();
      return md(a) + '–' + md(b) + ' 整段';
    }
    return fmtTime(rem.dueAt).replace(/\s00:00$/, '') + ' 全天';
  }
  /*
   * 期限（"下周一之前"）：占的是整天，响在截止那天晚上八点。
   * 日历上写 20:00 会让人以为那是件"晚上八点要做的事"，所以只说全天。
   */
  if (rem.allDay) return fmtTime(rem.dueAt).replace(/\s\d{2}:\d{2}$/, '') + ' 全天（截止）';
  // 会响的一段：开头那一刻 + 到哪天 + 共几天
  if (cross) {
    const md = d => (d.getMonth() + 1) + '/' + d.getDate();
    const hm = d => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const days = Math.round((new Date(b.getFullYear(), b.getMonth(), b.getDate())
      - new Date(a.getFullYear(), a.getMonth(), a.getDate())) / 864e5) + 1;
    return md(a) + ' ' + hm(a) + ' 起，到 ' + md(b) + '（共 ' + days + ' 天）';
  }
  return fmtTime(rem.dueAt);
}

/* -- 日程分类：颜色只在 lib/kind.js 定义一份，后端随 state 带过来 -- */

/*
 * 兜底表只为一件事：首屏 state 还没到的时候，卡片不能光秃秃的。
 * 真值是 lib/kind.js 里的 CATS，这里改了不会生效——两处不一致时以那边为准。
 */
const CAT_FALLBACK = [
  { id: 'work', label: '工作', hex: '#5b9cf8', rgb: '91,156,248' },
  { id: 'study', label: '学习', hex: '#a78bfa', rgb: '167,139,250' },
  { id: 'life', label: '生活', hex: '#45ca8c', rgb: '69,202,140' },
  { id: 'health', label: '健康', hex: '#f2706f', rgb: '242,112,111' },
  { id: 'social', label: '社交', hex: '#f072a8', rgb: '240,114,168' },
  { id: 'money', label: '财务', hex: '#e5c454', rgb: '229,196,84' },
  { id: 'other', label: '其他', hex: '#8b95ad', rgb: '139,149,173' }
];

function catList() {
  const c = S.state && S.state.cats;
  return (Array.isArray(c) && c.length) ? c : CAT_FALLBACK;
}

/** 一条日程归哪类；认不出的按"其他"，跟后端一个口径 */
function catOf(rem) {
  const list = catList();
  const id = (rem && rem.cat) || 'other';
  return list.find(c => c.id === id) || list[list.length - 1];
}

/** 把类别颜色写成两个 CSS 变量，剩下的交给样式表 */
function catStyle(c) {
  return '--cat:' + c.hex + ';--cat-rgb:' + c.rgb;
}

function catTag(rem, cls) {
  const c = catOf(rem);
  return '<span class="cat-tag' + (cls ? ' ' + cls : '') + '" style="' + catStyle(c) + '">'
    + '<i class="cd"></i>' + esc(c.label) + '</span>';
}

/** 类别图例：有哪几类就画几个，颜色同一份来源 */
function renderCatLegend() {
  const box = $('#catLegend');
  if (!box) return;
  box.innerHTML = catList().map(c =>
    '<span style="' + catStyle(c) + '"><i class="cd"></i>' + esc(c.label) + '</span>').join('');
}

/** 本地时区的 YYYY-MM-DD：日历格子的键 */
function dayKey(d) {
  const x = d instanceof Date ? d : new Date(d);
  return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0')
    + '-' + String(x.getDate()).padStart(2, '0');
}

/** 某月的格子：周一开头，前后补空，整行对齐 */
function calCells(y, m) {
  const first = new Date(y, m, 1);
  const lead = (first.getDay() + 6) % 7;
  const days = new Date(y, m + 1, 0).getDate();
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push(null);
  for (let d = 1; d <= days; d++) cells.push({ y, m, d });
  while (cells.length % 7) cells.push(null);
  return cells;
}

/** 一条日程在日历上占哪几天：跨天的一段占整段，普通日程只占当天 */
function calRange(rem) {
  if (!rem || !rem.dueAt) return null;
  const a = new Date(rem.dueAt);
  if (isNaN(a.getTime())) return null;
  let b = new Date(a);
  // 不管是"待定"还是定好钟点的一段，只要有 untilAt 就占满这几天
  if (rem.untilAt) {
    const u = new Date(rem.untilAt);
    if (!isNaN(u.getTime())) b = u;
  }
  const from = new Date(a.getFullYear(), a.getMonth(), a.getDate());
  let to = new Date(b.getFullYear(), b.getMonth(), b.getDate());
  if (to < from) to = new Date(from);
  return { from, to };
}

/** 这一条是不是"跨天的一段"（多天的事，不是某个时刻） */
function isSpanRem(rem) {
  const rg = calRange(rem);
  return !!(rg && rg.to > rg.from);
}

/** 一段事一共几天（含头含尾） */
function spanDaysOf(rem) {
  const rg = calRange(rem);
  if (!rg) return 1;
  return Math.round((rg.to - rg.from) / 864e5) + 1;
}

/** 这一段里的第几天（从 1 开始）；不在段里返回 0 */
function spanIndexOn(rem, day) {
  const rg = calRange(rem);
  if (!rg) return 0;
  const d = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  if (d < rg.from || d > rg.to) return 0;
  return Math.round((d - rg.from) / 864e5) + 1;
}

/** 这个月每天有哪些事：{ '2026-11-25': { vague: [], timed: [], spans: [], cats: [] } } */
function calMarks(list, y, m) {
  const out = {};
  const monthStart = new Date(y, m, 1);
  const monthEnd = new Date(y, m + 1, 0, 23, 59, 59, 999);
  for (const r of (list || [])) {
    if (!r || r.done) continue;
    const rg = calRange(r);
    if (!rg || rg.to < monthStart || rg.from > monthEnd) continue;
    const start = rg.from < monthStart ? monthStart : rg.from;
    const end = rg.to > monthEnd ? monthEnd : rg.to;
    const spanned = rg.to > rg.from;
    const cur = new Date(start.getFullYear(), start.getMonth(), start.getDate());
    while (cur <= end) {
      const k = dayKey(cur);
      const cell = out[k] || (out[k] = { vague: [], timed: [], spans: [], cats: [] });
      // 占位 / 会响的一段 / 一个时刻：三种在日历上画法不同
      if (r.vague) cell.vague.push(r);
      else if (spanned) cell.spans.push(r);
      else cell.timed.push(r);
      // 这一格上出现了哪几类：格子顶上那一排小色点就照它画
      const cid = (r.cat && catList().some(c => c.id === r.cat)) ? r.cat : 'other';
      if (!cell.cats.includes(cid)) cell.cats.push(cid);
      cur.setDate(cur.getDate() + 1);
    }
  }
  return out;
}

/**
 * 当前助手的形象：性别决定用哪张图。
 * 男/女两套图由用户自己放（char-male.png / char-female.png），缺哪张就退回默认那一张，
 * 不会因为图没准备好就空一块。
 * kind：full 整身／bust 头肩（左栏与选择卡）／avatar 气泡头像
 */
function faceSrc(kind) {
  const p = (S.state && S.state.assistant && S.state.assistant.persona) || {};
  const g = p.gender === 'male' ? 'male' : 'female';
  const tail = kind === 'avatar' ? '-avatar' : kind === 'bust' ? '-bust' : '';
  return '/assets/char-' + g + tail + '.png';
}

function avatarHtml() {
  const fallback = '/assets/charlotte-avatar.png';
  const src = faceSrc('avatar');
  return '<img src="' + src + '" alt="Sherlot"'
    + (src === fallback ? '' : " onerror=\"this.onerror=null;this.src='" + fallback + "'\"") + '>';
}

function toast(msg, kind) {
  const el = document.createElement('div');
  el.className = 'toast' + (kind === 'bad' ? ' bad' : '');
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; setTimeout(() => el.remove(), 320); }, 3200);
}

/* ───────────── 渲染 ───────────── */

function renderTop() {
  const m = VIEW_META[S.view];
  // 进了模块就把标题换成这个模块的名字：不然人在「题目解答」里，标题还写着"工坊"
  const cur = (S.view === 'workshop' && S.ws && S.ws.active) ? (S.ws.cur || {}) : null;
  $('#tbEyebrow').textContent = cur ? ('WORKSHOP · ' + String(cur.tag || '')) : m.eye;
  $('#tbTitle').textContent = cur ? (cur.name || m.title) : m.title;
  $('#tbSub').textContent = cur
    ? (cur.desc || m.sub)
    : m.sub;
  const box = $('#tbActions');
  box.innerHTML = '';
  const add = (label, cls, fn) => {
    const b = document.createElement('button');
    b.className = 'btn ' + (cls || 'ghost');
    b.textContent = label;
    b.onclick = fn;
    box.appendChild(b);
  };
  // 工坊里右栏是收起来的，"推理面板"按钮点了也没东西，别摆在那儿骗人
  if (window.innerWidth <= 1320 && S.view !== 'workshop') add('推理面板', 'ghost', () => $('#rail').classList.toggle('open'));
  // 工坊开着但人在别的页面：给一条明确的回去的路
  if (S.ws && S.ws.active && S.view !== 'workshop') {
    const cur = S.ws.cur || {};
    add('回到工坊 · ' + (cur.name || ''), 'solid', () => switchView('workshop'));
  }
  if (S.view === 'workshop') {
    // 「退出工坊」在页面顶条里已经有一份，这里只补清空
    if (S.ws && S.ws.active) add('清空这一格', 'ghost', clearWs);
  }
  if (S.view === 'chat') add('清空对话', 'ghost', async () => {
    // 旁路里"清空对话"清的是旁路那段，别让人以为一句话就把档案也清了
    if (S.eph && S.eph.on) {
      if (!confirm('清掉旁路里的这段对话？（档案不受影响）')) return;
      const r = await api('/api/ephemeral', { method: 'POST', body: { on: true, clear: true } });
      syncEph(r.state || r); renderEph(); renderFeed(false);
      toast('旁路里这段清掉了，档案没动');
      return;
    }
    if (!confirm('清空这段对话？（档案里的线索会保留）')) return;
    const r = await api('/api/reset', { method: 'POST', body: { scope: 'chat' } });
    // 换一个户口：清空之后就是新的一段话，上一问不该还等着他答
    nextConv();
    S.state = r.state; renderAll();
    toast('对话已清空');
  });
  if (S.view === 'file') {
    add(S.file.batch ? '退出批量' : '批量处理', S.file.batch ? 'ghost' : 'solid', () => {
      S.file.batch = !S.file.batch;
      if (!S.file.batch) S.file.sel.clear();
      renderAll();
      if (S.file.batch) toast('勾选几条，再决定是改还是忘');
    });
    add('清空档案', 'ghost danger', async () => {
      if (!confirm('把 Sherlot 对你的全部记忆删掉？它会重新认识你。')) return;
      const r = await api('/api/reset', { method: 'POST', body: { scope: 'all' } });
      nextConv();
      S.state = r.state; S.file.batch = false; S.file.sel.clear(); renderAll();
      toast('档案已清空，它重新开始');
    });
  }
  if (S.view === 'scene') add('重新勘查', 'ghost', () => sendEnv(true));
}

function renderBadges() {
  const st = S.state;
  const openNotes = (st.reminders || []).filter(r => !r.done).length;
  $('#badgeNotes').textContent = openNotes;
  // 数"还作数的"：改口是把一条换成另一条，不是多一条
  const live = (st.clues || []).filter(c => !c.supersededAt).length;
  $('#badgeClues').textContent = live;
  $('#railCount').textContent = live;
  $('#miniClues').textContent = live;
  $('#miniDims').textContent = (st.stats && st.stats.dimsCovered) || 0;
  $('#miniNotes').textContent = openNotes;
  const cfg = st.config;
  $('#engineDot').className = cfg.engine === 'llm' ? 'on' : '';
  $('#engineName').textContent = cfg.engine === 'llm' ? '大模型引擎' : '本地推理';
  $('#engineMeta').textContent = cfg.engine === 'llm'
    ? (cfg.model + ' · ' + (cfg.keyFromEnv ? '环境变量 Key' : (cfg.apiKeyMasked || '')))
    : '未接入模型 · 演示模式';
  $('#sideState').textContent = (S.ws && S.ws.active)
    ? ('工坊中 · ' + ((S.ws.cur && S.ws.cur.name) || '干活'))
    : ((S.eph && S.eph.on)
      ? '本子合着 · 旁路中'
      : (cfg.engine === 'llm' ? '正在观察' : '本地模式 · 观察中'));
}

function clueCardHtml(c) {
  const d = dimInfo(c.dim);
  /*
   * 被改口的那条还留在档案里，但不该跟现行的那条一样显眼：
   * 它现在是"它以前是怎么以为的"，不是"它现在怎么以为"。
   */
  const old = !!c.supersededAt;
  const stamp = old ? '已改口' : (c.kind === 'fact' ? '事实' : '推断');
  const corr = Number(c.corroborated) || 0;
  return '<div class="clue' + (old ? ' is-old' : '') + '">'
    + '<span class="stamp ' + (old ? 'old' : c.kind) + '">' + stamp + '</span>'
    + '<div class="c-top"><em>' + esc(d.code) + '</em>· ' + esc(d.label)
    + (c.hits > 1 ? ' <span title="被提到 ' + c.hits + ' 次">×' + c.hits + '</span>' : '')
    // ✓N：确认之后又被推到几次——只涨可信度，不再添一条
    + (corr ? ' <span class="c-corr" title="确认之后又被推到 ' + corr + ' 次">✓' + corr + '</span>' : '')
    + '</div>'
    + '<h4>' + esc(c.title) + '</h4>'
    + (old && c.supersededValue ? '<div class="c-detail">现按「' + esc(c.supersededValue) + '」算</div>' : (c.detail ? '<div class="c-detail">' + esc(c.detail) + '</div>' : ''))
    + (c.evidence && c.evidence[0] ? '<div class="c-quote">「' + esc(c.evidence[0].quote) + '」</div>' : '')
    + '<div class="c-bar"><i style="width:' + Math.round(c.confidence * 100) + '%"></i></div>'
    + '</div>';
}

/**
 * 情绪轨迹：近 14 次读数画一条线，不画"心理曲线"这种唬人的东西。
 * 只回答一件事——他是偶尔掉一下，还是这几天一直在低位。
 */
function renderMoodTrail() {
  const box = $('#moodTrail');
  if (!box) return;
  const list = (S.state.moods || []).slice(-14);
  const cnt = $('#moodCount');
  if (cnt) cnt.textContent = String(list.length || 0);
  if (!list.length) {
    box.innerHTML = '<div class="clue-empty">还没有读数。说一句「今天有点累」试试。</div>';
    return;
  }
  const W = 238, H = 50, P = 7;
  const n = list.length;
  const x = i => P + (n === 1 ? (W - 2 * P) / 2 : i * (W - 2 * P) / (n - 1));
  const y = v => H - P - ((Math.max(-1, Math.min(1, Number(v) || 0)) + 1) / 2) * (H - 2 * P);
  const pts = list.map((m, i) => x(i).toFixed(1) + ',' + y(m.valence).toFixed(1)).join(' ');
  const dots = list.map((m, i) => {
    const v = Number(m.valence) || 0;
    const c = m.crisis ? 'var(--rose)' : (v < -0.3 ? '#c98a6a' : (v > 0.2 ? 'var(--cyan)' : '#7f8aa3'));
    return '<circle cx="' + x(i).toFixed(1) + '" cy="' + y(v).toFixed(1) + '" r="' + (m.crisis ? 3.4 : 2.3) + '" fill="' + c + '"></circle>';
  }).join('');
  const sig = n >= 4 ? (() => {
    const neg = list.filter(m => (Number(m.valence) || 0) < -0.25).length;
    const early = list.slice(0, Math.ceil(n / 2));
    const late = list.slice(Math.ceil(n / 2));
    const avg = a => a.reduce((s, m) => s + (Number(m.valence) || 0), 0) / (a.length || 1);
    if (late.length && avg(late) - avg(early) < -0.12) return '在往下走';
    if (late.length && avg(late) - avg(early) > 0.12) return '缓过来了';
    return neg >= n * 0.6 ? '多半在低位' : '起落不大';
  })() : '';
  const last = list[n - 1];
  box.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" height="' + H + '" role="img" aria-label="情绪轨迹">'
    + '<line x1="' + P + '" y1="' + y(0).toFixed(1) + '" x2="' + (W - P) + '" y2="' + y(0).toFixed(1) + '" stroke="rgba(var(--line-rgb),.16)" stroke-dasharray="3 4"></line>'
    + (n > 1 ? '<polyline points="' + pts + '" fill="none" stroke="rgba(var(--line-rgb),.5)" stroke-width="1.4" stroke-linejoin="round"></polyline>' : '')
    + dots
    + '</svg>'
    + '<div class="mtr-cap"><span>' + esc(last.crisis ? '需要帮助' : (last.label || '—')) + (sig ? ' · ' + esc(sig) : '') + '</span>'
    + '<span class="mtr-n">最近 ' + n + ' 次</span></div>';
}

function renderRail() {
  const st = S.state;
  renderRailChain();
  const clues = (st.clues || []).slice().sort((a, b) => {
    const oa = a.supersededAt ? 1 : 0, ob = b.supersededAt ? 1 : 0;
    if (oa !== ob) return oa - ob;                       // 被改口的一律排最后
    const ea = a.source === 'env' ? 1 : 0, eb = b.source === 'env' ? 1 : 0;
    if (ea !== eb) return ea - eb;
    return String(b.at).localeCompare(String(a.at));
  });

  const feed = $('#clueFeed');
  feed.innerHTML = clues.length
    ? clues.slice(0, 8).map(clueCardHtml).join('')
    : '<div class="clue-empty">还没有线索。<br>跟它说两句话，这里就会开始长出东西。</div>';

  const ins = st.insight || {};
  $('#verdict').textContent = ins.summary || '还没形成判断。多说两句。';
  $('#mood').innerHTML = ins.mood ? '<span>' + esc(ins.mood) + '</span>' + (ins.at ? '<span style="color:var(--muted)">' + fmtTime(ins.at) + '</span>' : '') : '';

  const dims = (st.dimensions || []).map(d => {
    const list = clues.filter(c => c.dim === d.key && !c.supersededAt);
    const weight = list.reduce((s, c) => s + c.confidence, 0);
    return { d, n: list.length, weight };
  }).filter(x => x.n > 0).sort((a, b) => b.weight - a.weight).slice(0, 5);
  const maxW = dims.length ? dims[0].weight : 1;
  $('#bars').innerHTML = dims.length ? dims.map(x =>
    '<div class="bar-row"><div class="bl"><span>' + esc(x.d.label) + '</span><b>' + x.n + ' 条</b></div>'
    + '<div class="bar"><i style="width:' + Math.round(x.weight / maxW * 100) + '%"></i></div></div>'
  ).join('') : '<div class="clue-empty">画像还没成形。</div>';

  renderNextNote();
  renderMoodTrail();
}

function renderNextNote() {
  const box = $('#nextNote');
  if (!box) return;
  // 占位日程没有钟点，排不进"下一件"——它归日历管
  const list = (S.state.reminders || []).filter(r => !r.done && !r.vague && r.dueAt)
    .sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));
  if (!list.length) { box.innerHTML = '空的。说一句「提醒我……」试试。'; return; }
  const r = list[0];
  // 正在进行的一段：说"第几天"，别说"已过期"——它还没结束
  const running = isSpanRem(r) && Date.now() >= new Date(r.dueAt).getTime()
    && Date.now() <= new Date(r.untilAt).getTime();
  box.innerHTML = '<div class="nt-time">' + esc(fmtTime(r.dueAt)) + '</div>'
    + '<div class="nt-title">' + esc(r.title) + '</div>'
    + '<div class="nt-cd">' + (running
      ? '进行中 · 第 ' + spanIndexOn(r, new Date()) + '/' + spanDaysOf(r) + ' 天'
      : esc(relTime(r.dueAt)) + (r.leadMinutes == null ? '' : ' · ' + esc(leadText(r.leadMinutes))))
    + (list.length > 1 ? ' · 另有 ' + (list.length - 1) + ' 件' : '') + '</div>';
}

/* -- 它能为你做的 / 推送 -- */

function renderServeBox(actions, push) {
  S.serveActions = actions || [];
  const box = $('#serveBox');
  if (!box) return;
  const cnt = $('#serveCount');
  if (cnt) cnt.textContent = S.serveActions.length + (push ? 1 : 0);
  /*
   * 主动推送排在最上面：这是这一轮真正递到他手上的东西
   * （"心情不好" → 上海几家甜的），不是"以后可以做什么"。
   */
  const card = push ? (
    '<div class="push-card">'
    + '<div class="pc-k">现在就给你</div>'
    + '<div class="pc-t">' + esc(push.title) + '</div>'
    + (push.why ? '<div class="pc-w">' + esc(push.why) + '</div>' : '')
    + (push.care ? '<p class="pc-c">' + esc(push.care) + '</p>' : '')
    + ((push.items || []).length
      ? '<div class="pc-l">' + push.items.map(it =>
        '<div class="pc-i"><b>' + esc(it.t) + '</b>' + (it.d ? '<span>' + esc(it.d) + '</span>' : '') + '</div>').join('') + '</div>'
      : '')
    + (push.prompt ? '<button class="si-go" data-prompt="' + esc(push.prompt) + '">就按这个来 →</button>' : '')
    + '</div>'
  ) : '';
  if (!S.serveActions.length && !card) {
    box.innerHTML = '<div class="serve-empty">暂时没有待办的动作。跟它说两句，这里会长出具体的东西。</div>';
    return;
  }
  box.innerHTML = card + S.serveActions.map(a =>
    '<div class="serve-item">'
    + '<div class="si-t">' + esc(a.title) + '<span class="si-d">' + esc(dimInfo(a.dim).label) + '</span></div>'
    + '<p class="si-b">' + esc(a.detail) + '</p>'
    + (a.prompt ? '<button class="si-go" data-prompt="' + esc(a.prompt) + '">就这么办 →</button>' : '')
    + '</div>'
  ).join('');
  box.querySelectorAll('[data-prompt]').forEach(b => {
    b.onclick = () => send(b.dataset.prompt, 'chat');
  });
}

function pushEl(p) {
  const el = document.createElement('div');
  el.className = 'push lv' + (p.level || 0);
  el.dataset.pushId = p.id;
  el.innerHTML = '<div class="p-top"><span class="p-k">' + esc(p.kind === 'due' ? '快到点了' : p.kind === 'night' ? '夜里了' : p.kind === 'morning' ? '今天' : 'Sherlot') + '</span>'
    + '<button class="p-x" title="收起">×</button></div>'
    + '<div class="p-t">' + esc(p.title) + '</div>'
    + '<div class="p-b">' + esc(p.body) + '</div>'
    + '<div class="p-acts">' + (p.actions || []).map((a, i) =>
      '<button data-act="' + i + '">' + esc(a.label) + '</button>').join('') + '</div>';
  const close = () => { el.classList.add('out'); setTimeout(() => el.remove(), 260); };
  $('.p-x', el).onclick = close;
  el.querySelectorAll('[data-act]').forEach(b => {
    b.onclick = () => {
      const act = (p.actions || [])[Number(b.dataset.act)] || {};
      if (act.kind === 'view') switchView(act.value || 'notes');
      if (act.kind === 'focus') setTimeout(() => $('#input').focus(), 60);
      close();
    };
  });
  el.addEventListener('click', () => { api('/api/push/' + p.id + '/read', { method: 'POST' }).catch(() => { }); }, { once: true });
  return el;
}

function showPush(p) {
  if (!p || S.pushSeen.has(p.id) || $('[data-push-id="' + p.id + '"]')) return;
  S.pushSeen.add(p.id);
  const stack = $('#pushStack');
  if (!stack) return;
  stack.appendChild(pushEl(p));
  chime();
  if ('Notification' in window && Notification.permission === 'granted') {
    try { new Notification(p.title, { body: p.body }); } catch (_) { }
  }
}

async function pollPush() {
  try {
    const r = await api('/api/push/pending');
    // 刚生成的 + 还没读过的（刷新后也要补上，别让推送凭空消失）
    const all = (r.pushes || []).concat(r.unread || []);
    all.forEach(p => {
      const at = new Date(p.at).getTime();
      if (isFinite(at) && Date.now() - at > 6 * 3600e3) return;
      showPush(p);
    });
  } catch (_) { }
}

/* -- 附件 -- */

/** 附件在界面上怎么量：图片给格式与尺寸，文档给字数 */
function fileMeasure(f) {
  const meta = f.meta || {};
  const isImg = f.kind === 'image' || /^\.(png|jpe?g|gif|bmp|webp)$/i.test(String(f.ext || ''));
  if (!f.ok) return '读不出来';
  if (isImg) {
    const dim = meta.width && meta.height ? meta.width + '×' + meta.height : '';
    return [meta.format || '图片', dim].filter(Boolean).join(' · ');
  }
  return (f.chars || 0) + ' 字';
}

function renderAttachChip() {
  const box = $('#attachChip');
  if (!box) return;
  const f = S.pendingFile;
  if (!f) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = '<span class="ac-k">' + esc(f.label) + '</span>'
    + '<span class="ac-n">' + esc(f.name) + '</span>'
    + '<span class="ac-m">' + esc(fileMeasure(f)) + '</span>'
    + '<button class="ac-x" id="acX" title="移除">×</button>';
  $('#acX').onclick = () => { S.pendingFile = null; renderAttachChip(); };
}

/*
 * 回形针点开时，资源管理器里能看见哪些文件。
 *
 * 这里原来只有文档和代码，**没有图片**：于是在资源管理器里根本看不到 png/jpg，
 * 只能先切到"所有文件"才选得到——看着就像"不让我传图"。
 * 拖拽不受这个列表限制，于是会出现"拖进去行、点按钮不行"的怪事。
 */
const IMAGE_ACCEPT = '.png,.jpg,.jpeg,.gif,.bmp,.webp';
const MAIN_ACCEPT = IMAGE_ACCEPT
  + ',.docx,.xlsx,.xlsm,.pptx,.pdf,.txt,.md,.csv,.json,.log'
  + ',.py,.js,.ts,.java,.cpp,.c,.h,.go,.rs,.html,.css,.xml,.yml,.yaml';

function bindAttach() {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.hidden = true;
  inp.accept = MAIN_ACCEPT;
  document.body.appendChild(inp);
  $('#attach').onclick = () => inp.click();
  inp.onchange = async () => {
    const f = inp.files && inp.files[0];
    inp.value = '';
    await uploadFile(f);
  };
}

/**
 * 把一份文件读进"待发送"，点按钮挑的和拖进来的走同一条路。
 * 拆出来是为了拖拽用：两处各写一遍，限额、提示、失败说法迟早会走岔。
 */
async function uploadFile(f) {
  if (!f) return;
  if (!f.size && !f.name) return toast('这个不像是个文件', 'bad');
  if (f.size > 20 * 1024 * 1024) return toast('文件超过 20MB，先挑关键部分', 'bad');
  if (S.sending) return toast('等这一句说完再传', 'bad');
  toast('正在读这份文件…');
  const b64 = await new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = reject;
    r.readAsDataURL(f);
  }).catch(() => '');
  if (!b64) return toast('读不到这个文件', 'bad');
  try {
    const r = await api('/api/upload', { method: 'POST', body: { name: f.name, data: b64 } });
    S.state = r.state;
    S.pendingFile = r.file;
    renderAttachChip();
    /*
     * 图片和文档要说不一样的话。
     * 文档说"读到多少字"；图片没有字可读，说了反而像失败。
     * 而当前模型看不看得见图，也得在这时候就说——别等他发出去，
     * 拿到一段像模像样、其实没看见图的回答。
     */
    const file = r.file;
    if (!file.ok) {
      toast(file.note || '这个文件读不出来', 'bad');
    } else if (file.kind === 'image') {
      const meta = file.meta || {};
      const dim = meta.width && meta.height ? ' · ' + meta.width + '×' + meta.height : '';
      const fact = '图拿在手上：' + (meta.format || '图片') + dim;
      const vs = r.vision || {};
      if (vs.level === 'see') toast(fact + '，发出去它就能看');
      else if (vs.level === 'proxy') toast(fact + '，发出去会先由看图模型转成文字');
      else if (vs.level === 'ocr') {
        const n = (r.ocr && r.ocr.chars) || file.chars || 0;
        toast(fact + '，本机认出了 ' + n + ' 字，发出去它照着文字答');
      } else {
        toast(fact + '。这张图本机也没认出字来——换成能看图的模型，或在设置里填「看图模型」', 'bad');
      }
    } else {
      toast('读到了《' + file.name + '》' + (file.chars || 0) + ' 字');
    }
  } catch (e) {
    toast('上传失败：' + e.message, 'bad');
  }
}

/*
 * 拖文件进来这套监听逻辑在 js/drop.js 里（主对话和工坊共用一份，那边能单测）。
 * 这里只负责：哪个视图、哪块蒙层、收下的文件交给谁。
 */
function bindDropFile() {
  SherlotDrop.bindDropTarget({
    view: '.view[data-view="chat"]',
    zone: '#dropZone',
    onFile: f => uploadFile(f),
    onMany: files => toast('一次读一份，先来「' + files[0].name + '」'),
    onReject: msg => toast(msg, 'bad')
  });
  SherlotDrop.bindDropGuard({
    views: ['.view[data-view="chat"]', '.view[data-view="workshop"]'],
    toast
  });
}

/**
 * 工坊里也能直接拖进来。
 *
 * 以前只有主对话绑了 drop，工坊这块压根没接：拖到工坊的输入框上，
 * 浏览器默认拿文件去开新页面（或者什么都不发生），手上那张图进不来。
 * 工坊收下的文件不能走 uploadFile——那是主对话的附件位（S.pendingFile），
 * 得走 uploadWsFile，落到这个模块自己的 S.wsFile 上。
 */
function bindWsDropFile() {
  SherlotDrop.bindDropTarget({
    view: '.view[data-view="workshop"]',
    zone: '#wsDropZone',
    ready: () => !!(S.ws && S.ws.active),
    reject: '先进一个模块，再把文件拖进来',
    onReject: msg => toast(msg, 'bad'),
    onMany: files => toast('一次读一份，先来「' + files[0].name + '」'),
    onFile: f => {
      if (S.wsUploading) return toast('上一份还在读，等它读完再拖', 'bad');
      return uploadWsFile(f);
    }
  });
}

/* -- 工坊里的附件：输入框最右侧的回形针 -- */

const WS_ACCEPT = '.png,.jpg,.jpeg,.gif,.bmp,.webp,.docx,.xlsx,.xlsm,.pptx,.pdf,'
  + '.txt,.md,.csv,.json,.log';

function renderWsChip() {
  const box = $('#wsChip');
  if (!box) return;
  const f = S.wsFile;
  if (!f) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = '<span class="ac-k">' + esc(f.label || '文件') + '</span>'
    + '<span class="ac-n">' + esc(f.name) + '</span>'
    + '<span class="ac-m">' + esc(fileMeasure(f)) + '</span>'
    + '<button class="ac-x" id="wcX" type="button" title="移除">×</button>';
  const x = $('#wcX');
  if (x) x.onclick = () => { S.wsFile = null; renderWsChip(); };
}

/**
 * 工坊里的附件：和主对话走同一条上传接口，只是落在 S.wsFile。
 *
 * 抽出来是因为**粘贴**不经过 <input>，没有 onchange 可挂——
 * 截图以后 Ctrl+V 是这里最常用的一条路，以前那条路压根没接线。
 */
async function uploadWsFile(f) {
  if (!f) return;
  if (f.size > 20 * 1024 * 1024) return toast('文件超过 20MB，先挑关键部分', 'bad');
  if (S.sending) return toast('等这一句说完再传', 'bad');
  if (!(S.ws && S.ws.active)) return toast('先进一个模块，再传文件', 'bad');

  const btn = $('#wsAttach');
  S.wsUploading = true;
  if (btn) btn.classList.add('busy');
  toast('正在读这份文件…');
  try {
    const b64 = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
      r.onerror = reject;
      r.readAsDataURL(f);
    }).catch(() => '');
    if (!b64) throw new Error('读不到这个文件');
    const r = await api('/api/upload', { method: 'POST', body: { name: f.name, data: b64 } });
    S.state = r.state || S.state;
    syncWs(S.state);
    S.wsFile = r.file;
    renderWsChip();
    if (!r.file.ok) {
      toast(r.file.note || '这个文件读不出正文', 'bad');
    } else if (r.file.kind === 'image') {
      const meta = r.file.meta || {};
      const dim = meta.width && meta.height ? ' · ' + meta.width + '×' + meta.height : '';
      const fact = '图拿在手上：' + (meta.format || '图片') + dim;
      const vs = r.vision || {};
      if (vs.level === 'see') toast(fact + '，发出去它就能看');
      else if (vs.level === 'proxy') toast(fact + '，发出去会先由看图模型转成文字');
      else if (vs.level === 'ocr') {
        const n = (r.ocr && r.ocr.chars) || r.file.chars || 0;
        toast(fact + '，本机认出了 ' + n + ' 字，发出去它照着文字答');
      } else {
        toast(fact + '。这张图本机也没认出字来——换成能看图的模型，或在设置里填「看图模型」', 'bad');
      }
    } else {
      toast('读到了《' + r.file.name + '》' + (r.file.chars || 0) + ' 字');
    }
  } catch (e) {
    toast('上传失败：' + e.message, 'bad');
  } finally {
    S.wsUploading = false;
    if (btn) btn.classList.remove('busy');
  }
}

function bindWsAttach() {
  const btn = $('#wsAttach');
  if (!btn) return;
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.hidden = true;
  inp.accept = WS_ACCEPT;
  document.body.appendChild(inp);

  btn.onclick = () => { if (!S.wsUploading) inp.click(); };
  inp.onchange = async () => {
    const f = inp.files && inp.files[0];
    inp.value = '';
    await uploadWsFile(f);
  };
}

/**
 * 截图以后 Ctrl+V。
 *
 * 以前这条路根本没接：paste 事件没人听，图就停在剪贴板里，
 * 界面上什么也不会发生——他以为传了，其实什么也没发生。
 * 只有剪贴板里真有图片时才接管，粘文字照常往输入框里落。
 */
function bindPasteImage() {
  const pickImage = e => {
    const dt = e.clipboardData;
    if (!dt) return null;
    const items = dt.items || [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it && it.kind === 'file' && /^image\//i.test(it.type || '')) {
        const f = it.getAsFile();
        if (f) return f;
      }
    }
    // 少数浏览器 items 里拿不到文件，只在 files 里给
    const files = dt.files || [];
    for (let i = 0; i < files.length; i++) {
      if (files[i] && /^image\//i.test(files[i].type || '')) return files[i];
    }
    return null;
  };
  ['#input', '#wsInput'].forEach(sel => {
    const el = $(sel);
    if (!el) return;
    el.addEventListener('paste', async e => {
      const f = pickImage(e);
      if (!f) return;
      e.preventDefault();
      const inWs = S.view === 'workshop' && !!(S.ws && S.ws.active);
      if (inWs) await uploadWsFile(f);
      else await uploadFile(f);
    });
  });
}

/* -- 对话 -- */

/* -- 情绪：气泡下的一条小注 + 助手侧的求助卡 -- */

/**
 * 那条小注只写"读到了什么"，不写"为什么"。
 * 它进的是这一轮的语气判断，不进性格档案——所以措辞要轻，不能像诊断书。
 */
function moodTagEl(m) {
  if (!m || !m.label) return null;
  const box = document.createElement('div');
  box.className = 'mtag ' + (m.level || 'light') + (m.crisis ? ' crisis' : '');
  const about = (m.about || []).slice(0, 2).join(' · ');
  // 危机那条不写"危险"——贴在人家自己说的话旁边，像是在给他下判断。
  // 写"需要帮助"，说的是这条消息，不是这个人。
  const label = m.crisis ? '需要帮助' : m.label;
  box.innerHTML = '<i></i><span class="mt-l">' + esc(label) + '</span>'
    + (about ? '<span class="mt-a">' + esc(about) + '</span>' : '');
  box.title = m.crisis
    ? '它听见了危险信号——下面给了能立刻用的求助渠道'
    : '它从这句话里读到的状态，只影响这一次怎么说话；不写进性格，也不贴标签';
  return box;
}

/** 危机卡：不管模型说没说，这条渠道都在 */
function safetyCardEl(info) {
  const box = document.createElement('div');
  box.className = 'safety';
  box.innerHTML = '<div class="sf-h">如果你现在很难，这条线是通的</div>'
    + '<div class="sf-row"><b>' + esc((info && info.hotline) || '12356') + '</b><span>全国心理援助热线 · 24 小时</span></div>'
    + '<div class="sf-row"><b>120</b><span>有立刻的危险，或叫身边的人先过来陪你</span></div>'
    + '<div class="sf-n">它不会替你判断"是不是抑郁"，这件事该由医生做。</div>';
  return box;
}

/**
 * 作废的旧稿默认折起来。
 * 一份解答两个答案，最难受的不是"答错了"，是"屏幕上同时摆着两个数，不知道信哪个"。
 * 折成一条，点开还能看——错的那份留着是证据，不是门面。
 */
function foldVoided(wrap, reason) {
  if (!wrap) return;
  const stack = wrap.querySelector('.stack');
  if (!stack) return;
  const bubble = stack.querySelector('.bubble');
  if (!bubble) return;
  wrap.classList.add('folded');
  if (stack.querySelector('.voided-fold')) return;
  const bar = document.createElement('button');
  bar.type = 'button';
  bar.className = 'voided-fold';
  bar.innerHTML = '<b>旧稿已作废</b><span>' + esc(reason || '复核发现错误') + '</span><em>展开</em>';
  stack.insertBefore(bar, bubble);
  bar.onclick = () => {
    const on = wrap.classList.toggle('unfolded');
    bar.querySelector('em').textContent = on ? '收起' : '展开';
  };
}

function msgEl(m) {
  const wrap = document.createElement('div');
  wrap.className = 'msg ' + (m.role === 'user' ? 'user' : 'sherlot')
    + (m.eph ? ' eph' : '')
    // 旁路关掉时选择留下的那几条：留在对话里，但一眼看得出它没进档案
    + (m.kept ? ' kept' : '')
    // 复核翻了案的那条留在原地，但标成作废——不能让它看着像没出过事
    + (m.superseded ? ' voided' : '');
  wrap.dataset.msgId = m.id;
  const stack = document.createElement('div');
  stack.className = 'stack';
  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  bubble.innerHTML = md(m.content);
  // 留下的那几条：先在气泡上方注明来处，别让人以为它是档案里的旧话
  if (m.kept) {
    const tag = document.createElement('div');
    tag.className = 'kept-tag';
    tag.textContent = '旁路留下 · 不进档案';
    stack.appendChild(tag);
  }
  stack.appendChild(bubble);
  if (m.role === 'user') {
    if (m.fileId) {
      const f = fileById(m.fileId);
      if (f) stack.insertBefore(fileChipEl(f), bubble);
    }
    if (m.mood) {
      const tag = moodTagEl(m.mood);
      if (tag) stack.appendChild(tag);
    }
    const r = rsnOf(m.id);
    if (r && (r.keywords || []).length) stack.appendChild(kwRowEl(r.keywords));
    const cs = (m.clues || []).map(id => S.clueMap.get(id)).filter(Boolean);
    if (cs.length) {
      const box = document.createElement('div');
      box.className = 'chips';
      box.innerHTML = cs.map(c => '<span class="chip ' + c.kind + '"><i></i>' + esc(c.title) + ' ' + Math.round(c.confidence * 100) + '%</span>').join('');
      stack.appendChild(box);
    }
  } else {
    const av = document.createElement('div');
    av.className = 'avatar';
    av.innerHTML = avatarHtml();
    wrap.appendChild(av);
    // 想了几秒是这一轮的一部分：刷新回来也看得见，不用重新问一遍
    if (typeof m.thinkMs === 'number' && m.thinkMs >= 0) {
      const th = document.createElement('div');
      th.className = 'think done';
      th.innerHTML = '<span class="tk">思考 ' + secText(m.thinkMs) + '</span>';
      stack.appendChild(th);
    }
    if (m.tools && m.tools.length) stack.appendChild(toolTraceEl(m.tools));
    for (const d of (m.docs || [])) stack.appendChild(docCardEl(d));
    if (m.feedback && m.feedback.line) stack.appendChild(feedbackEl(m.feedback));
    if (m.payload) stack.appendChild(payloadCardEl(m.payload, m.id));
    // 危机提示卡跟着消息走：模型漏了求助渠道，这里也一定在
    if (m.safety) stack.appendChild(safetyCardEl(m.safetyInfo || null));
    // 复核结论跟着消息走：刷新回来还看得见"这条验过/被推翻过"
    if (m.verify) stack.appendChild(verifyCardEl(m.verify));
  }
  wrap.appendChild(stack);
  if (m.superseded) foldVoided(wrap, m.supersededReason);
  return wrap;
}

function greetEl() {
  const rep = (S.state.env && S.state.env.reports && S.state.env.reports[0]) || {};
  const devClue = (S.state.clues || []).find(c => c.dim === 'environment' && c.title.indexOf('·') > 0);
  const tzClue = (S.state.clues || []).find(c => c.title && c.title.indexOf('时区') === 0);
  const n = (S.state.clues || []).length;
  const lines = [];
  if (devClue) lines.push('你用的是 <b>' + esc(devClue.title) + '</b>' + (rep.screen ? '，屏幕 <b>' + esc(rep.screen) + '</b>' : ''));
  if (tzClue) lines.push('时钟停在 <b>' + esc(tzClue.title.replace('时区 ', '')) + '</b>');
  if (rep.ip) {
    const local = /^(::1|127\.|localhost)/.test(rep.ip);
    lines.push('连接来自 <b>' + esc(local ? '本机回环地址' : rep.ip) + '</b>');
  }
  const body = '<p>我在。先交代几件你不必开口的事：</p>'
    + '<div class="glines">' + lines.map(l => '<div class="gl">— ' + l + '</div>').join('') + '</div>'
    + '<p style="margin-top:10px">其余的，说出来我才好记。要提醒的事、随口一句偏好、或者只是抱怨两句，都算。</p>'
    + (n ? '<p style="color:var(--muted);font-size:12px;margin-top:8px">档案里已经有 ' + n + ' 条线索了。右边看得见。</p>' : '');
  const wrap = document.createElement('div');
  wrap.className = 'msg sherlot greet';
  wrap.innerHTML = '<div class="avatar">' + avatarHtml() + '</div>'
    + '<div class="stack"><div class="bubble">' + body + '</div></div>';
  return wrap;
}

/**
 * 旁路模式的消息：单独存一份，和档案里的消息分开。
 * 合成一列只是为了在界面上按时间顺序显示——它们永远不会被当成档案内容发回去。
 */
function syncEph(j) {
  // 两种形状都认：整份 state（带 ephemeral）或 /api/ephemeral 直接回的那份
  const e = (j && j.ephemeral) || (j && typeof j.on === 'boolean' ? j : {});
  S.eph.on = !!e.on;
  S.eph.since = e.since || null;
  S.eph.msgs = (e.messages || []).map(m => Object.assign({}, m, { eph: true }));
  S.eph.files = e.files || [];
}

function renderEph() {
  const on = !!(S.eph && S.eph.on);
  const btn = $('#ephToggle'), bar = $('#ephBar'), hint = $('#ephHint'), state = $('#ephState');
  if (btn) {
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  if (state) state.textContent = on ? '开' : '关';
  if (bar) bar.hidden = !on;
  if (hint) {
    hint.classList.toggle('on', on);
    hint.textContent = on ? '开着：说的不进档案，关之前可以挑几段留下' : '开着：只聊天、只动手，说的不进档案';
  }
  const input = $('#input');
  if (input) {
    // 主输入框永远只往主对话里说：工坊开着也不改道（这正是之前"跳回工坊"的来源）
    input.placeholder = on ? '旁路中——说了就散，不记账……' : '说点什么，或者让我提醒你……';
  }
  const side = $('#sideState');
  if (side) {
    // 工坊优先：它开着的时候，"正在观察"是句假话
    side.textContent = (S.ws && S.ws.active)
      ? ('工坊中 · ' + ((S.ws.cur && S.ws.cur.name) || '干活'))
      : (on ? '本子合着 · 旁路中'
        : ((S.state && S.state.config && S.state.config.engine === 'llm') ? '正在观察' : '本地模式 · 观察中'));
  }
  document.body.classList.toggle('is-eph', on);
}

async function toggleEph() {
  if (S.sending) return toast('等这一句说完再切', 'bad');
  const want = !(S.eph && S.eph.on);
  // 关之前先问一句：这一段留不留。一句没说过的就不打扰，直接关
  if (!want) {
    if (!((S.eph && S.eph.msgs) || []).length) return closeEphNow([]);
    return openEphLeave();
  }
  try {
    const j = await api('/api/ephemeral', { method: 'POST', body: { on: true } });
    // 这份接口同时回了 options 和整份 state，取 state 那份（里面才有 messages）
    syncEph(j.state || j);
    // 开旁路会退出工坊（服务端已经这么做），界面跟着收
    syncWs(j.state || j);
    S.wsFile = null; renderWsChip();
    renderEph();
    renderWorkshop();
    // 旁路一开，工坊就退了；人还站在工坊页上会看不懂，直接带回对话
    if (S.view === 'workshop') switchView('chat');
    renderFeed(false);
    toast('旁路开了：这一轮只聊不记账');
  } catch (e) {
    toast('切不过去：' + e.message, 'bad');
  }
}

/* ───────────── 退出旁路：这一段留不留 ───────────── */

/**
 * 旁路不是「说过就忘」，它只是「先不记账」。
 * 所以要关的时候得问一句：这一段里有没有想留在眼前的。
 * 三道口子：
 *   · 全部销毁 → keep 空，服务端整段作废，档案一个字节都不动；
 *   · 挑几条留下 → 进选择界面，只把点中的那几条搬进主对话；
 *   · 先不关 → 什么都不发生，人还站在旁路里。
 * 不管走哪条，留下的都不进 messages：不拆词、不提线索、不画像，下一轮也读不到。
 */
const EPH_LEAVE = { view: 'ask', pick: new Set(), rounds: [] };

/** 一问一答算一段；连着两条回答（复核重写）也归在同一段里 */
function ephRounds() {
  const list = (S.eph && S.eph.msgs) || [];
  const rounds = [];
  list.forEach(m => {
    const last = rounds[rounds.length - 1];
    if (m.role === 'user' || !last) rounds.push({ msgs: [m] });
    else last.msgs.push(m);
  });
  return rounds;
}

function openEphLeave() {
  EPH_LEAVE.rounds = ephRounds();
  // 默认全选：点「留」的人本来就想留；要少留，取消全选再挑
  EPH_LEAVE.pick = new Set(EPH_LEAVE.rounds.map((_, i) => i));
  EPH_LEAVE.view = 'ask';
  renderEphLeave();
  const layer = $('#ephLayer');
  if (!layer) return;
  layer.hidden = false;
  layer.onclick = e => { if (e.target === layer) closeEphLeave(); };
}

function closeEphLeave() {
  const layer = $('#ephLayer');
  if (layer) { layer.hidden = true; layer.innerHTML = ''; }
  EPH_LEAVE.view = 'ask';
  EPH_LEAVE.pick = new Set();
  EPH_LEAVE.rounds = [];
}

function renderEphLeave() {
  const layer = $('#ephLayer');
  if (!layer) return;
  if (EPH_LEAVE.view === 'pick') { layer.innerHTML = ephPickHtml(); bindEphPick(); }
  else { layer.innerHTML = ephAskHtml(); bindEphAsk(); }
}

function ephAskHtml() {
  const n = (S.eph && S.eph.msgs || []).length;
  const r = EPH_LEAVE.rounds.length;
  return '<div class="modal eph-leave" role="dialog" aria-modal="true" aria-labelledby="ephLeaveTitle">'
    + '<div class="eph-leave-top"><i></i>旁路时刻 · 本子合着</div>'
    + '<h2 id="ephLeaveTitle">这一段，留不留？</h2>'
    + '<p class="m-sub">关掉旁路，这段对话就该散在门外了。走之前先问一句：'
    + '里面有没有想留在眼前的？</p>'
    + '<div class="eph-facts">'
    + '<span><b>' + r + '</b>段对话</span>'
    + '<span><b>' + n + '</b>句来回</span>'
    + '<span><b>0</b>条进档案</span>'
    + '</div>'
    + '<div class="eph-leave-note">'
    + '<b>留下 ≠ 记进档案。</b>留下的只是显示在对话里，方便你回头看；'
    + '它不拆词、不提线索、不画像，下一轮也不会拿它当旧事来套你。'
    + '</div>'
    + '<div class="m-acts">'
    + '<button class="btn ghost" id="ephStay" type="button">先不关</button>'
    + '<button class="btn ghost" id="ephDrop" type="button">全部销毁</button>'
    + '<button class="btn solid" id="ephPickGo" type="button">挑几条留下</button>'
    + '</div></div>';
}

function ephPickHtml() {
  const total = EPH_LEAVE.rounds.length;
  const sel = EPH_LEAVE.pick.size;
  return '<div class="modal eph-leave is-pick" role="dialog" aria-modal="true" aria-labelledby="ephPickTitle">'
    + '<button class="eph-x" id="ephPickX" type="button" aria-label="先不关">×</button>'
    + '<div class="eph-pick-head">'
    + '<div><h2 id="ephPickTitle">留下哪几段</h2>'
    + '<p class="m-sub">一问一答算一段。没勾的，关掉就没了。</p></div>'
    + '</div>'
    + '<div class="eph-tools">'
    + '<button type="button" class="btn ghost sm" id="ephAllSel">全选</button>'
    + '<button type="button" class="btn ghost sm" id="ephNoSel">取消全选</button>'
    + '<span class="eph-count"><b id="ephSelN">' + sel + '</b> / ' + total + ' 段</span>'
    + '</div>'
    + '<div class="eph-list" id="ephList">' + EPH_LEAVE.rounds.map(ephRoundHtml).join('') + '</div>'
    + '<div class="m-acts">'
    + '<span class="eph-foot-tip">留下的只显示在对话里，不进档案</span>'
    + '<button class="btn ghost" id="ephBack" type="button">返回</button>'
    + '<button class="btn solid" id="ephKeepGo" type="button"' + (sel ? '' : ' disabled') + '>'
    + (sel ? '留下这 ' + sel + ' 段' : '一段都没选') + '</button>'
    + '</div></div>';
}

function ephRoundHtml(r, i) {
  const on = EPH_LEAVE.pick.has(i);
  const body = r.msgs.map(m => {
    const q = m.role === 'user';
    const txt = String(m.content || '').replace(/\s+/g, ' ').trim();
    const cut = txt.length > 170 ? txt.slice(0, 170) + '…' : txt;
    return '<div class="eph-line ' + (q ? 'q' : 'a') + '">'
      + '<span>' + (q ? '你' : '它') + '</span>'
      + '<p>' + esc(cut || '（空）') + '</p></div>';
  }).join('');
  return '<label class="eph-round' + (on ? ' on' : '') + '">'
    + '<input type="checkbox" data-i="' + i + '"' + (on ? ' checked' : '') + '>'
    + '<span class="eph-round-n">' + String(i + 1).padStart(2, '0') + '</span>'
    + '<span class="eph-round-b">' + body + '</span>'
    + '</label>';
}

function bindEphAsk() {
  const stay = $('#ephStay');
  if (stay) stay.onclick = () => closeEphLeave();
  const drop = $('#ephDrop');
  if (drop) drop.onclick = () => closeEphNow([]);
  const go = $('#ephPickGo');
  if (go) go.onclick = () => { EPH_LEAVE.view = 'pick'; renderEphLeave(); };
}

function bindEphPick() {
  // 单条勾选：只改这一张卡和计数，不整块重画——重画会把滚动位置弹回顶部
  $$('#ephLayer .eph-round input').forEach(inp => {
    inp.onchange = () => {
      const i = Number(inp.dataset.i);
      if (inp.checked) EPH_LEAVE.pick.add(i); else EPH_LEAVE.pick.delete(i);
      const card = inp.closest('.eph-round');
      if (card) card.classList.toggle('on', inp.checked);
      refreshEphPick();
    };
  });
  const all = $('#ephAllSel');
  if (all) all.onclick = () => setAllEphPicks(true);
  const none = $('#ephNoSel');
  if (none) none.onclick = () => setAllEphPicks(false);
  const back = $('#ephBack');
  if (back) back.onclick = () => { EPH_LEAVE.view = 'ask'; renderEphLeave(); };
  // 右上角那个 ×：和「先不关」一个意思，旁路照开着
  const x = $('#ephPickX');
  if (x) x.onclick = () => closeEphLeave();
  const keep = $('#ephKeepGo');
  if (keep) keep.onclick = () => {
    const ids = [];
    EPH_LEAVE.rounds.forEach((r, i) => {
      if (EPH_LEAVE.pick.has(i)) r.msgs.forEach(m => { if (m.id) ids.push(m.id); });
    });
    if (!ids.length) return;
    closeEphNow(ids, EPH_LEAVE.pick.size);
  };
}

function setAllEphPicks(v) {
  const total = EPH_LEAVE.rounds.length;
  EPH_LEAVE.pick = new Set();
  if (v) for (let i = 0; i < total; i++) EPH_LEAVE.pick.add(i);
  $$('#ephLayer .eph-round input').forEach(inp => {
    inp.checked = v;
    const card = inp.closest('.eph-round');
    if (card) card.classList.toggle('on', v);
  });
  refreshEphPick();
  const list = $('#ephList');
  if (list) list.scrollTop = 0;
}

function refreshEphPick() {
  const sel = EPH_LEAVE.pick.size;
  const n = $('#ephSelN');
  if (n) n.textContent = String(sel);
  const go = $('#ephKeepGo');
  if (go) {
    go.disabled = !sel;
    go.textContent = sel ? ('留下这 ' + sel + ' 段') : '一段都没选';
  }
}

/** 真的关：keepIds 为空＝全部销毁；有几个＝只留这几句 */
async function closeEphNow(keepIds, rounds) {
  const ids = Array.isArray(keepIds) ? keepIds : [];
  try {
    const j = await api('/api/ephemeral', { method: 'POST', body: { on: false, keep: ids } });
    S.state = j.state || S.state;
    syncEph(S.state);
    syncWs(S.state);
    renderEph();
    renderWorkshop();
    renderFeed(false);
    closeEphLeave();
    if (ids.length) {
      toast('旁路关了，留下 ' + (rounds || ids.length) + ' 段（不进档案）');
    } else {
      toast('旁路关了：刚才那段没进档案');
    }
  } catch (e) {
    toast('关不掉：' + e.message, 'bad');
  }
}

/* ───────────── 工坊 ───────────── */

/**
 * 工坊是"只干活"的地方：进了模块就不再拆词、不画像。
 * 和旁路不同的是——这里的对话是落盘的，切出去再回来还看得见，
 * 所以每次进出都以服务端返回的那份为准，前端不自己攒。
 */
function syncWs(j) {
  const w = (j && j.workshop)
    || (j && Array.isArray(j.modules) && typeof j.active !== 'undefined' ? j : null);
  if (!w) return;
  S.ws.active = w.active || null;
  S.ws.modules = w.modules || [];
  S.ws.msgs = (w.messages || []).map(m => Object.assign({}, m, { ws: true }));
  // 本模块传过的附件：消息里的附件条要按它还原
  S.ws.files = w.files || [];
  S.ws.cur = S.ws.modules.find(m => m.id === S.ws.active) || null;
}

/** 附件可能在三处：主对话、工坊本模块、旁路这一屏 */
function fileById(id) {
  if (!id) return null;
  return (S.ws && S.ws.files || []).find(f => f.id === id)
    || ((S.state && S.state.files) || []).find(f => f.id === id)
    || ((S.eph && S.eph.files) || []).find(f => f.id === id)
    || null;
}

/**
 * 这一句话算谁的：主对话，还是工坊某一格。
 *
 * 不能只看 S.ws.active——它是"工坊那一屏上开着哪个模块"，会跨刷新活着；
 * 人已经回到主对话了，它还开着，下一句就会被它接走。所以按"当前屏幕 + 这一轮
 * 发送时定下的去向"来判：发送期间用 S.chatInWs（这一轮钉死），平时看屏幕。
 */
function inWsNow() {
  if (typeof S.chatInWs === 'boolean') return S.chatInWs;
  return S.view === 'workshop' && !!(S.ws && S.ws.active);
}

/** 消息往哪个容器里放：这一轮算工坊就进工坊那一屏 */
function feedHost() {
  return inWsNow() ? $('#wsFeed') : $('#feed');
}

function wsOpenEl() {
  const m = S.ws.cur || {};
  const wrap = document.createElement('div');
  wrap.className = 'msg sherlot';
  wrap.innerHTML = '<div class="avatar">' + avatarHtml() + '</div>'
    + '<div class="stack"><div class="bubble">'
    + '<p>' + esc(m.openLine || '说吧，卡在哪一步。') + '</p>'
    + '<p style="color:var(--muted);font-size:12px;margin-top:10px">这里只干活：不拆词、不画像、不记日程。'
    + '对话会留在这个模块里，下次点进来接着上次说。</p>'
    + '</div></div>';
  return wrap;
}

function renderWsCards() {
  const host = $('#wsCards');
  if (!host) return;
  host.innerHTML = (S.ws.modules || []).map(m => {
    const n = m.count || 0;
    const tail = n
      ? '已有 ' + n + ' 句 · 上次 ' + fmtTime(m.updatedAt)
      : '还没开始';
    return '<button class="ws-card" type="button" data-m="' + esc(m.id) + '">'
      + '<span class="wc-ico">' + esc(m.icon) + '</span>'
      + '<span class="wc-body"><b>' + esc(m.name) + '</b><em>' + esc(m.tag) + '</em>'
      + '<span class="wc-desc">' + esc(m.desc) + '</span>'
      + '<span class="wc-tail' + (n ? ' has' : '') + '">' + esc(tail) + '</span></span>'
      + '<span class="wc-go">进入 →</span></button>';
  }).join('');
  $$('#wsCards .ws-card').forEach(b => { b.onclick = () => enterWs(b.dataset.m); });
}

function renderWsFeed() {
  const host = $('#wsFeed');
  if (!host) return;
  host.innerHTML = '';
  const msgs = S.ws.msgs || [];
  if (!msgs.length) host.appendChild(wsOpenEl());
  msgs.forEach(m => host.appendChild(msgEl(m)));
  host.scrollTop = host.scrollHeight;
}

function renderWorkshop() {
  const on = !!(S.ws && S.ws.active);
  document.body.classList.toggle('is-ws', on);
  const hall = $('#wsHall'), room = $('#wsRoom');
  if (hall) hall.hidden = on;
  if (room) room.hidden = !on;
  const badge = $('#badgeWs');
  if (badge) badge.hidden = !on;
  renderWsCards();
  if (!on) {
    const mainIn = $('#input');
    if (mainIn) mainIn.placeholder = (S.eph && S.eph.on) ? '旁路中——说了就散，不记账……' : '说点什么，或者让我提醒你……';
    return;
  }
  const m = S.ws.cur || {};
  const name = $('#wsName'), tag = $('#wsTag');
  if (name) name.textContent = m.name || '工坊';
  if (tag) tag.textContent = m.tag ? '· ' + m.tag : '';
  const input = $('#wsInput');
  if (input) input.placeholder = m.placeholder || '说说现在卡在哪…';
  const q = $('#wsQuick');
  if (q) {
    q.innerHTML = (m.chips || []).map(c => '<button type="button" data-say="' + esc(c) + '">' + esc(c) + '</button>').join('');
    $$('#wsQuick button').forEach(b => { b.onclick = () => send(b.dataset.say || b.textContent, 'workshop'); });
  }
  // 主输入框不再跟着工坊走：那一屏上它根本看不见，写"这句会进工坊"只会吓人
  renderWsFeed();
  // 房间这会儿才现身（盖着的时候量不出高度），有半句话留着就按内容长回去
  growTextarea($('#wsInput'));
}

async function enterWs(id) {
  if (S.sending) return toast('等这一句说完再切', 'bad');
  // 进工坊会先把旁路关掉（两套"不记账"不能叠着）；这里有话就明说，别让那段悄悄没了
  const hadEph = !!(S.eph && S.eph.on && (S.eph.msgs || []).length);
  try {
    const j = await api('/api/workshop', { method: 'POST', body: { mod: id } });
    syncWs(j.state || j);
    syncEph(j.state || j);
    // 换模块就把上一格没发出去的附件作废：别让 solve 的图跑进 paper
    S.wsFile = null;
    renderWsChip();
    switchView('workshop');
    renderWorkshop();
    renderBadges();
    renderEph();
    toast('进了「' + ((S.ws.cur && S.ws.cur.name) || '工坊') + '」：只干活，不画像'
      + (hadEph ? '。旁路那段已经关上，没留' : ''));
    setTimeout(() => { const i = $('#wsInput'); if (i) i.focus(); }, 60);
  } catch (e) {
    toast('进不去：' + e.message, 'bad');
  }
}

/**
 * 退出工坊。
 * stayInHall=true 只退出当前模块，人还留在工坊的模块列表上（"← 工坊"）；
 * 否则连工坊一起退，回到对话。
 * 两种都不删对话——模块里的话下次进来还在。
 */
async function exitWs(stayInHall) {
  if (S.sending) return toast('等这一句说完再' + (stayInHall ? '换' : '退'), 'bad');
  try {
    const j = await api('/api/workshop', { method: 'POST', body: { action: 'exit' } });
    S.state = j.state || S.state;
    syncWs(S.state);
    // 没发出去的附件跟着这一格一起放下
    S.wsFile = null;
    renderWsChip();
    if (!stayInHall) switchView('chat');
    renderAll();
    renderEph();
    if (!stayInHall) toast('出工坊了。刚才那些话留在模块里，档案没多一个字');
  } catch (e) {
    toast('退不出来：' + e.message, 'bad');
  }
}

/** 只清这个模块。主对话和别的模块都不动 */
async function clearWs() {
  const m = S.ws.cur || {};
  if (!confirm('清掉「' + (m.name || '这个模块') + '」里的对话？（只清这一格，档案和别的模块不受影响）')) return;
  try {
    const j = await api('/api/workshop', { method: 'POST', body: { action: 'clear', mod: S.ws.active } });
    S.state = j.state || S.state;
    syncWs(S.state);
    renderWsFeed();
    toast('这一格清干净了');
  } catch (e) {
    toast('清不掉：' + e.message, 'bad');
  }
}

/**
 * 这一屏要显示的话：档案里的 + 旁路留下的 + 旁路里的。
 * 后两样都不在 messages 里，所以排进来只是「看得见」，不会被当成档案发回去。
 * 要按时间合一次：旁路留下的那段夹在前后的两句话中间，直接接在末尾会看着像刚说的。
 */
function feedMsgs() {
  const base = (S.state && S.state.messages) || [];
  const kept = (S.state && S.state.kept) || [];
  const eph = (S.eph && S.eph.msgs) || [];
  if (!kept.length && !eph.length) return base;
  const t = m => { const v = Date.parse(m && m.at); return Number.isFinite(v) ? v : 0; };
  // 同一毫秒的按原来的先后（Array.prototype.sort 在 V8 里是稳定的，这里再钉一次索引）
  return base.concat(kept, eph)
    .map((m, i) => ({ m, i }))
    .sort((a, b) => (t(a.m) - t(b.m)) || (a.i - b.i))
    .map(x => x.m);
}

/**
 * 一屏画多少条旧话。
 *
 * 档案不再有 200 条的上限了（能一直往后接），但几千条一起塞进 DOM、
 * 每条还要跑一遍 Markdown，首屏会明显发木。所以"存多少"和"一次画多少"分开：
 * 只画最近的一页，往前的点一下再加一页——加的是已经在本地的旧话，不重新请求。
 *
 * 一页从 200 收到 60：真的会往回翻的人，点一下"更早"就是了；而每次刷新页面，
 * 200 条要跑 200 遍 Markdown，这一下才是"打开要等半天"里最实的那部分。
 */
const FEED_PAGE = 60;

// 这次重画是"往上翻"：记住视口离底部多远，画完还回去（别先跳到底再弹回来）
let feedHold = 0;

/** 顶上那条"更早的 N 条"：点一下把上一页接进来，视线停在原来那段 */
function earlierBarEl(n) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'feed-earlier';
  b.innerHTML = '<span>更早的 ' + n + ' 条</span><i>点一下往前翻，都在本地</i>';
  b.onclick = () => {
    const feed = $('#feed');
    feedHold = feed.scrollHeight - feed.scrollTop;
    S.feedShown += FEED_PAGE;
    renderFeed(false);
  };
  return b;
}

function renderFeed(animate) {
  const feed = $('#feed');
  feed.classList.toggle('settle', animate === false);
  feed.innerHTML = '';
  // 档案里的 + 旁路留下的 + 旁路里的，接着往后排；后两样样式不同
  const msgs = feedMsgs();
  if (!msgs.length) feed.appendChild(greetEl());
  const from = Math.max(0, msgs.length - (S.feedShown || FEED_PAGE));
  if (from > 0) feed.appendChild(earlierBarEl(from));
  msgs.slice(from).forEach(m => feed.appendChild(msgEl(m)));
  // 旁路里不摆追问卡、不问"提前多久"：这两样都是把话往档案里引的钩子
  if (!(S.eph && S.eph.on)) {
    // 还没回答的追问，挂在对话末尾
    (S.state.probes || []).filter(p => p.status === 'open').slice(-2).forEach(p => feed.appendChild(probeCardEl(p)));
  }
  // 本轮刚登记的日程，在对话流末尾留一张卡片，刷新后也还在
  const fresh = (S.state.reminders || []).filter(r =>
    r.source === 'chat' && !r.done && r.createdAt &&
    Date.now() - new Date(r.createdAt).getTime() < 864e5
  ).slice(-3);
  fresh.forEach(r => {
    feed.appendChild(reminderCard(r));
    // 还没回答「提前多久」的，卡片跟着留在流里；三小时没答就当它默认准时，不再烦人。
    // 占位日程问不了提前量（连几点都还没定），不给它递选项卡。
    if (!(S.eph && S.eph.on) && !r.vague && r.leadMinutes == null && r.leadAsked
      && Date.now() - new Date(r.createdAt).getTime() < 3 * 3600 * 1000) {
      feed.appendChild(leadAskEl(r));
    }
  });
  if (feedHold) {
    // 往早翻的那一次：不跳到底，把刚才记下的距离还回去（关掉平滑，免得当着人面滑一段）
    const hold = feedHold;
    feedHold = 0;
    feed.style.scrollBehavior = 'auto';
    feed.scrollTop = Math.max(0, feed.scrollHeight - hold);
    feed.style.scrollBehavior = '';
  } else {
    scrollBottom(true, feed);
  }
}

function scrollBottom(force, host) {
  const feed = host || feedHost();
  if (!feed) return;
  const near = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 220;
  if (force) {
    feed.scrollTo({ top: feed.scrollHeight, behavior: 'instant' });
    feed.scrollTop = feed.scrollHeight;
  } else if (near) {
    feed.scrollTo({ top: feed.scrollHeight, behavior: 'smooth' });
  }
}

/**
 * 把某一块内容带进视野。
 * 用在弹层里展开「其他」之后：面板长在正文下面，屏幕小的时候正好被切在边上，
 * 点了按钮却只看见半截。等这一帧画完再滚，免得量到的是展开前的尺寸。
 */
function reveal(el) {
  if (!el || el.hidden) return;
  requestAnimationFrame(() => {
    if (!el.isConnected) return;
    try { el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
    catch (_) { try { el.scrollIntoView(false); } catch (__) { } }
  });
}

/**
 * 工具在跑的时候，思考条上该写什么。
 * 联网要把搜的词说出来，别让人对着「正在读你这句话」干等——
 * 这一步花的时间最长，也是最该被看见的一步。
 */
function toolStageText(d) {
  if (!d) return '';
  const q = String((d.args && (d.args.query || d.args.url)) || '').trim();
  const cut = q.length > 32 ? q.slice(0, 32) + '…' : q;
  if (d.name === 'web_search') return cut ? '正在联网搜索 ' + cut : '正在联网搜索';
  if (d.name === 'web_fetch') return '正在读这个网页';
  if (d.name === 'file_extract') return '正在读这份文件';
  if (d.name === 'disk_space' || d.name === 'sys_info' || d.name === 'battery' || d.name === 'processes') return '正在看这台机器';
  if (d.name === 'open_app' || d.name === 'open_path') return '正在打开';
  if (d.name === 'clipboard_write') return '正在放进剪贴板';
  if (d.name === 'office_make') return '正在做文件';
  return '正在' + (d.label || '动手');
}

/* 秒数统一一位小数：1.8 秒、12.4 秒——够了，再多一位反而像在报性能指标 */
function secText(ms) {
  const n = Math.max(0, ms || 0) / 1000;
  return (n < 10 ? n.toFixed(1) : String(Math.round(n))) + ' 秒';
}

/**
 * 一个正在生成的回答，连同它底下那条"已思考 N 秒 · 正在干什么"。
 *
 * 为什么要这条：按下发送到看见第一个字，中间是判要不要动手、可能还要联网、
 * 再等模型开口——几秒钟里屏幕上只有一只闪的光标，人只会觉得卡死了。
 * 这条每 100ms 报一次秒数，服务端再用 stage 事件把"这一步在干什么"换上去。
 * 说完之后不撤掉，留成一句「思考 2.4 秒」——他下次想知道刚才等了多久，还看得见。
 */
function streamBubble(host, label) {
  const feed = host || feedHost();
  const wrap = document.createElement('div');
  wrap.className = 'msg sherlot';
  wrap.innerHTML = '<div class="avatar">' + avatarHtml() + '</div>'
    + '<div class="stack"><div class="bubble is-typing"><p></p></div>'
    + '<div class="think"><i class="think-dot"></i><span class="tk">' + esc(label || '正在读你这句话…') + '</span><span class="tm">0.0s</span></div>'
    + '</div>';
  feed.appendChild(wrap);
  const bubble = wrap.querySelector('.bubble');
  const think = wrap.querySelector('.think');
  const tk = think.querySelector('.tk');
  const tm = think.querySelector('.tm');
  let raw = '', raf = null, wrote = false, stopped = null;
  const clock = (window.performance && performance.now) ? () => performance.now() : () => Date.now();
  const t0 = clock();
  const timer = setInterval(() => {
    if (stopped != null) return;
    tm.textContent = ((clock() - t0) / 1000).toFixed(1) + 's';
  }, 100);
  const stop = () => {
    if (stopped == null) { clearInterval(timer); stopped = Math.round(clock() - t0); }
    return stopped;
  };
  return {
    el: wrap,
    get text() { return raw; },
    /** 服务端说这一步在干什么：只换文案，不动计时 */
    stage(text) {
      if (stopped != null || !text || tk.textContent === text) return;
      tk.textContent = text;
    },
    push(d) {
      // 出字了就别再报"正在想"——这时候该说"正在写"
      if (!wrote) { wrote = true; if (stopped == null) tk.textContent = '正在写'; }
      raw += d;
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = null; bubble.innerHTML = md(raw); scrollBottom(false, feed); });
    },
    /** 收工：正文定型，计时停下，这条从"闪着的进行中"变成一行静态的"思考 N 秒" */
    finalize(t, ms) {
      bubble.classList.remove('is-typing');
      bubble.innerHTML = md(t || raw);
      const took = (typeof ms === 'number' && ms > 0) ? ms : stop();
      clearInterval(timer);
      stopped = took;
      think.className = 'think done';
      think.innerHTML = '<span class="tk">思考 ' + secText(took) + '</span>';
    },
    /** 没出正文（断线/报错）：把计时停掉，别让一个计时器一直挂着 */
    abort(text) {
      stop();
      clearInterval(timer);
      think.className = 'think bad';
      think.innerHTML = '<span class="tk">' + (text || '没接上') + '</span>';
    }
  };
}

/* -- 工具轨迹 / 反馈 / 附件 -- */

/* -- 复核卡 -- */

/** 答案可能是 TeX，排一下；纯中文/短词就不折腾 */
function answerHtml(s) {
  const t = String(s || '').trim();
  if (!t) return '';
  const tex = /\\[A-Za-z]+|\^|_|\{|\}/.test(t);
  return tex ? md('\\(' + t + '\\)') : esc(t);
}

const V_STATE = {
  ok: { ico: '✓', cls: 'ok', t: '复核通过' },
  fixed: { ico: '↻', cls: 'fixed', t: '已重写' },
  bad: { ico: '!', cls: 'bad', t: '复核发现问题' },
  unsure: { ico: '?', cls: 'unsure', t: '未能复核' },
  none: { ico: '·', cls: 'unsure', t: '未复核' }
};

function verifyCardEl(v) {
  const st = V_STATE[v && v.status] || V_STATE.unsure;
  const el = document.createElement('div');
  el.className = 'vcard ' + st.cls;
  el.dataset.status = (v && v.status) || 'unsure';

  let html = '<div class="vc-head"><span class="vc-ico">' + st.ico + '</span>'
    + '<span class="vc-t">' + esc((v && v.headline) || st.t) + '</span>'
    + (v && v.confidence ? '<span class="vc-c">把握 ' + Math.round(v.confidence * 100) + '%</span>' : '')
    + '</div>';

  if (v && v.answer) {
    // 作废的那张卡上，这个数不是"它的答案"，是"应该的答案"——不换个词就成了自相矛盾
    const bad = st.cls === 'bad';
    html += '<div class="vc-ans"><span class="vk">' + (bad ? '应为' : '答案') + '</span>'
      + '<span class="vv">' + answerHtml(v.answer) + '</span></div>';
    if (bad && v.draftAnswer && String(v.draftAnswer).trim() && String(v.draftAnswer).trim() !== String(v.answer).trim()) {
      html += '<div class="vc-line">原稿写的是 <s>' + esc(v.draftAnswer) + '</s></div>';
    }
  }

  // 答案行是复核前收拢过的：这件事得留个痕，别让人以为它一开始就长这样
  // （作废那张卡上不写：那一份已经不算数了，写"归位"只会让人以为它还挺好）
  if (v && v.unified && st.cls !== 'bad' && (v.unified.corrected || v.unified.from)) {
    html += '<div class="vc-line">答案行已归位'
      + (v.unified.corrected ? '：<s>' + esc(v.unified.from) + '</s> → ' + esc(v.unified.to) : '')
      + '</div>';
  }

  const L = v && v.local;
  if (L && L.total) {
    const bits = [];
    if (L.pass) bits.push(L.pass + ' 条算式对上');
    if (L.hardFail) bits.push(L.hardFail + ' 条算错');
    if (L.softFail) bits.push(L.softFail + ' 条代入对不上');
    if (!L.hardFail && !L.softFail && L.fail) bits.push(L.fail + ' 条不成立');
    if (L.skip) bits.push(L.skip + ' 条算不了');
    html += '<div class="vc-line">机器核算 ' + L.total + ' 条：' + esc(bits.join(' · ')) + '</div>';
    const hard = (L.failures || []).filter(f => f.hard !== false);
    if (hard.length) {
      html += '<ul class="vc-fails">' + hard.slice(0, 3).map(f =>
        '<li><code>' + esc(f.eq) + '</code><span>' + esc(f.detail) + '</span></li>').join('') + '</ul>';
    }
  }

  // 已重写的卡不再摆"原稿哪里算错"的失败项——issues 已经说清了，重复会让人以为新版还有问题
  const checks = (v && v.checks) ? (st.cls === 'fixed' ? v.checks.filter(c => c.pass) : v.checks) : [];
  if (checks.length) {
    html += '<ul class="vc-checks">' + checks.slice(0, 4).map(c =>
      '<li class="' + (c.pass ? 'p' : 'f') + '"><i></i>' + esc(c.name)
      + (c.detail ? '<span>' + esc(c.detail) + '</span>' : '') + '</li>').join('') + '</ul>';
  }

  if (v && v.issues && v.issues.length) {
    // 重写后的卡上，这些是"旧稿错在哪"——不写清楚，读起来像新这份还有毛病
    if (st.cls === 'fixed') html += '<div class="vc-line dim">旧稿错在哪（这份已经改掉）</div>';
    html += '<ul class="vc-issues">' + v.issues.slice(0, 4).map(x =>
      '<li>' + (x.where ? '<b>' + esc(x.where) + '</b> ' : '') + esc(x.what || '')
      + (x.fix ? '<span class="fix">→ ' + esc(x.fix) + '</span>' : '') + '</li>').join('') + '</ul>';
  }

  if (st.cls === 'unsure') {
    html += '<div class="vc-line dim">没有可靠依据判对错，关键步骤请你自己再核一遍。</div>';
  }
  el.innerHTML = html;
  return el;
}

/** 把复核卡挂到某条回答下面（同一条只挂一张） */
function attachVerifyCard(wrap, v) {
  if (!wrap || !v) return null;
  const stack = wrap.querySelector('.stack');
  if (!stack) return null;
  const old = stack.querySelector('.vcard');
  if (old) old.remove();
  const card = verifyCardEl(v);
  stack.appendChild(card);
  return card;
}

function toolTraceEl(tools) {
  const box = document.createElement('div');
  box.className = 'trace';
  box.innerHTML = tools.map(t => '<div class="tr ' + (t.ok ? 'ok' : 'bad') + '"><i></i>'
    + esc(t.label || t.tool || '') + (t.summary ? ' · ' + esc(t.summary) : '') + '</div>').join('');
  return box;
}

function feedbackEl(fb) {
  const box = document.createElement('div');
  box.className = 'fb';
  box.innerHTML = '<span class="fb-t">反馈</span>' + esc(fb.line || '');
  return box;
}

function fileChipEl(f) {
  const box = document.createElement('div');
  box.className = 'fchip' + (f.ok ? '' : ' bad');
  box.innerHTML = '<span class="fc-k">' + esc(f.label || '文件') + '</span>'
    + '<span class="fc-n">' + esc(f.name) + '</span>'
    + '<span class="fc-m">' + esc(fileMeasure(f)) + '</span>';
  if (f.note) box.title = f.note;
  return box;
}

function userBubble(text) {
  const feed = feedHost();
  const wrap = document.createElement('div');
  wrap.className = 'msg user';
  wrap.innerHTML = '<div class="stack"><div class="bubble">' + md(text) + '</div></div>';
  feed.appendChild(wrap);
  scrollBottom(true, feed);
  return wrap;
}

function reminderCard(rem) {
  const c = catOf(rem);
  const el = document.createElement('div');
  el.className = 'rmd-card' + (rem.vague ? ' is-vague' : '');
  el.dataset.rmdId = rem.id;
  el.dataset.cat = c.id;
  el.setAttribute('style', catStyle(c));
  // 卡片上先报类别，再报时间：扫一眼就知道这是公事还是私事
  el.innerHTML = '<span class="pill cat"><i class="cd"></i>' + esc(c.label) + '</span>'
    + '<span class="t">' + esc(remWhenText(rem)) + '</span>'
    + '<span class="n">' + esc(rem.title) + '</span>'
    + (rem.vague
      ? '<span class="lead">待定 · 先占着不响铃</span>'
      : (rem.leadMinutes == null ? '' : '<span class="lead">' + esc(leadText(rem.leadMinutes)) + '</span>'))
    + '<span class="go">' + (rem.vague ? '看日历 →' : '看交付物 →') + '</span>';
  /*
   * 点开只是看，不响、不算已提醒。
   * 占位那条没有交付物，点它就去日历上找到那一格，看看当天还有什么。
   */
  el.onclick = () => {
    if (!rem.vague) return previewReminder(rem);
    const d = new Date(rem.dueAt);
    if (!isNaN(d.getTime())) {
      S.cal.y = d.getFullYear();
      S.cal.m = d.getMonth();
      S.cal.pick = dayKey(d);
    }
    switchView('notes');
  };
  return el;
}

/** 「这件事，要提前多久提醒你？」——点一下就行，不用打字 */
function leadAskEl(rem, options) {
  const el = document.createElement('div');
  el.className = 'lead-ask';
  el.dataset.leadRem = rem.id;
  const opts = Array.isArray(options) && options.length
    ? options
    : leadOptionsOf(rem.dueAt).map(m => ({ minutes: m, label: leadText(m) }));
  el.innerHTML = '<div class="la-head"><span class="la-dot"></span>这件事，要提前多久提醒你？</div>'
    + '<div class="la-sub">' + esc(rem.title) + ' · ' + esc(fmtTime(rem.dueAt)) + '</div>'
    + '<div class="la-opts">' + opts.map(o =>
      '<button class="la-opt" data-m="' + o.minutes + '">' + esc(o.label) + '</button>').join('') + '</div>';
  $$('.la-opt', el).forEach(b => {
    b.onclick = async () => {
      $$('.la-opt', el).forEach(x => { x.disabled = true; });
      el.classList.add('is-waiting');
      try {
        const r = await api('/api/reminders/' + rem.id, {
          method: 'POST',
          body: { leadMinutes: Number(b.dataset.m) }
        });
        const rem2 = (r && r.reminder) || rem;
        toast('好，' + leadText(rem2.leadMinutes) + '提醒你');
        S.state = await api('/api/state');
        renderAll();
      } catch (e) {
        el.classList.remove('is-waiting');
        $$('.la-opt', el).forEach(x => { x.disabled = false; });
        toast('没设上：' + e.message, 'bad');
      }
    };
  });
  return el;
}

/** 把某条日程的提前量改掉（预览里的快捷选项也走这里） */
async function setLead(rem, mins) {
  const r = await api('/api/reminders/' + rem.id, { method: 'POST', body: { leadMinutes: mins } });
  S.state = await api('/api/state');
  return (r && r.reminder) || rem;
}

function appendReminderCard(rem) {
  const feed = $('#feed');
  // 插到最后一条消息之后（也就是 feed 末尾，输入框之前）
  feed.appendChild(reminderCard(rem));
  if (!rem.vague && rem.leadMinutes == null && rem.leadAsked) feed.appendChild(leadAskEl(rem));
  scrollBottom(true, feed);
}

/** 同一条日程改期 / 补上交付物：把旧卡换掉，不新增 */
function replaceReminderCard(rem) {
  const old = document.querySelector('.rmd-card[data-rmd-id="' + rem.id + '"]');
  if (old) old.replaceWith(reminderCard(rem));
  // 提前量定了，那张选项卡就该收起来了
  const ask = document.querySelector('.lead-ask[data-lead-rem="' + rem.id + '"]');
  if (ask && rem.leadMinutes != null) ask.remove();
}

/* -- 推理可视化 -- */

const KW_LABEL = {
  place: '地点', institution: '学校', domain: '领域', artifact: '产出物', topic: '议题', role: '角色',
  edu: '学段', body: '身体', habit: '作息', taste: '口味', tool: '工具', money: '消费',
  relation: '关系', mood: '情绪', job: '职业', pursuit: '目标', time: '时点'
};

function rsnOf(msgId) {
  return (S.state.reasonings || []).find(r => r.messageId === msgId) || null;
}

function kwChip(k) {
  return '<span class="kw" data-t="' + esc(k.type || 'domain') + '">' + esc(k.word)
    + '<i>' + esc(KW_LABEL[k.type] || '词') + '</i></span>';
}

/** 用户气泡下方的"拆词"行 */
function kwRowEl(keywords) {
  const el = document.createElement('div');
  el.className = 'kwrow';
  el.innerHTML = '<span class="kwtag">拆</span>' + (keywords || []).map(kwChip).join('');
  return el;
}

/** 追问卡：只放依据和可点的答案，不重复正文里已经问过的话 */
function probeCardEl(p) {
  const el = document.createElement('div');
  const open = p.status === 'open';
  el.className = 'probe-card' + (open ? '' : ' is-answered');
  el.dataset.probeId = p.id;
  el.innerHTML = '<div class="p-head"><span class="p-dot"></span>'
    + (open ? '它在等你一句' : '已答复 · ' + esc(p.answer || '')) + '</div>'
    + (p.reason ? '<div class="p-reason">推测依据：' + esc(p.reason) + '</div>' : '')
    + (open ? '<div class="p-opts">' + (p.options || []).map(o => '<button class="p-opt">' + esc(o) + '</button>').join('') + '</div>' : '');
  if (open) {
    $$('.p-opt', el).forEach(b => {
      b.onclick = () => {
        const text = b.textContent;
        $$('.p-opt', el).forEach(x => { x.disabled = true; });
        el.classList.add('is-waiting');
        send(text, 'chat');
      };
    });
  }
  return el;
}

/** 交付物内联卡片（追问答上来之后递的专属模板） */
function payloadCardEl(p, messageId) {
  const el = document.createElement('div');
  el.className = 'payload-card';
  el.innerHTML = '<div class="pl-head"><span class="pl-tag">交付</span><b>' + esc(p.title || '交付物') + '</b></div>'
    + (p.intro ? '<p class="pl-intro">' + esc(p.intro) + '</p>' : '')
    + (p.sections || []).map(s => '<div class="pl-sec"><h5>' + esc(s.heading)
      + '</h5><ul>' + (s.items || []).map(i => '<li>' + esc(i) + '</li>').join('') + '</ul></div>').join('')
    + (p.closing ? '<p class="pl-close">' + esc(p.closing) + '</p>' : '')
    + (p.sources && p.sources.length ? '<div class="pl-src">依据：' + p.sources.map(esc).join(' · ') + '</div>' : '')
    + '<div class="pl-acts">'
    + '<button class="pl-mk" data-kind="word"><i>W</i>做成 Word</button>'
    + '<button class="pl-mk" data-kind="ppt"><i>P</i>做成 PPT</button>'
    + '<button class="pl-mk" data-kind="excel"><i>X</i>做成表格</button>'
    + '</div>';

  const box = el.querySelector('.pl-acts');
  $$('.pl-mk', el).forEach(b => {
    b.onclick = async () => {
      if (box.dataset.busy) return;
      box.dataset.busy = '1';
      const old = b.innerHTML;
      b.innerHTML = '<i class="spin"></i>正在做…';
      try {
        const r = await api('/api/office/make', {
          method: 'POST',
          body: { payload: p, kind: b.dataset.kind, messageId: messageId || undefined, title: p.title }
        });
        box.innerHTML = '';
        box.appendChild(docCardEl(r.doc));
        toast('做好了：' + r.doc.name);
      } catch (e) {
        b.innerHTML = old;
        toast('没做成：' + e.message, 'bad');
      } finally {
        delete box.dataset.busy;
      }
    };
  });
  return el;
}

/** 成果文件卡：它做出来的 docx/xlsx/pptx，带三个真实动作 */
function pdfReady() {
  // 老服务端没有平台信息时按"有"处理，免得升级途中按钮突然消失
  const p = S.state && S.state.platform;
  return !p || !!p.pdf;
}

function docCardEl(d) {
  const el = document.createElement('div');
  el.className = 'doc-card k-' + (d.kind || 'word');
  const st = d.stats || {};
  const bits = [];
  if (d.kind === 'word') {
    if (st.pages) bits.push(st.pages + ' 页');
    if (st.words) bits.push(st.words + ' 字');
  } else if (d.kind === 'excel') {
    if (st.rows) bits.push(st.rows + ' 行');
    if (st.sheets) bits.push(st.sheets + ' 张表');
  } else if (d.kind === 'ppt') {
    if (st.slides) bits.push(st.slides + ' 页');
  }
  if (!bits.length && d.bytes) bits.push(Math.max(1, Math.round(d.bytes / 1024)) + ' KB');
  const state = d.opened
    ? '<span class="dc-ok">已用 ' + esc(d.app || d.label) + ' 打开</span>'
    : (d.note ? '<span class="dc-bad">' + esc(d.note) + '</span>' : '');

  el.innerHTML = '<div class="dc-icon">' + esc(d.icon || 'W') + '</div>'
    + '<div class="dc-main">'
    + '<div class="dc-name" title="' + esc(d.path || '') + '">' + esc(d.name || '文件') + '</div>'
    + '<div class="dc-meta">' + esc(d.label || '文件')
    + (bits.length ? ' · ' + bits.join(' · ') : '') + ' ' + state + '</div>'
    + '</div>'
    + '<div class="dc-acts">'
    + '<button data-act="open" title="再打开一次">打开</button>'
    + (pdfReady() ? '<button data-act="pdf" title="导出 PDF（Office 或 LibreOffice）">PDF</button>' : '')
    + '<button data-act="folder" title="在文件管理器里定位">定位</button>'
    + '</div>';

  const acts = el.querySelector('.dc-acts');
  acts.onclick = async ev => {
    const b = ev.target.closest('button');
    if (!b || acts.dataset.busy) return;
    const act = b.dataset.act;
    const label = b.textContent;
    b.disabled = true;
    b.textContent = '…';
    try {
      if (act === 'open') {
        await api('/api/office/open', { method: 'POST', body: { id: d.id, path: d.path } });
        el.querySelector('.dc-meta').insertAdjacentHTML('beforeend', ' <span class="dc-ok">已打开</span>');
      } else if (act === 'pdf') {
        const r = await api('/api/office/pdf', { method: 'POST', body: { id: d.id, path: d.path } });
        toast('PDF 好了：' + r.pdf.name);
        window.open(r.url, '_blank');
      } else {
        const dir = String(d.path || '').replace(/[\\/][^\\/]+$/, '');
        await api('/api/tools/run', { method: 'POST', body: { name: 'open_path', args: { path: dir } } });
      }
    } catch (e) {
      toast('没成功：' + e.message, 'bad');
    } finally {
      b.disabled = false;
      b.textContent = label;
    }
  };
  return el;
}

/** 右栏的迷你推理链 */
function chainHtml(r) {
  if (!r) return '';
  const kws = (r.keywords || []).map(k => '<span class="kw sm" data-t="' + esc(k.type) + '">' + esc(k.word) + '</span>').join('');
  const brs = (r.branches || []).slice(0, 3).map(b =>
    '<div class="cbr"><span>' + esc(b.title) + '</span><b>' + Math.round((b.confidence || 0) * 100) + '</b></div>').join('');
  // 深层结论优先占那一行：它是这一轮最值钱的东西，别拿两词合流顶掉
  const d = (r.deep || [])[0];
  const top = d
    ? { words: d.words || [], title: d.title, confidence: d.confidence, deep: true }
    : (r.cross || [])[0];
  const cr = top
    ? '<div class="ccr' + (top.deep ? ' is-deep' : '') + '"><i>' + (top.deep ? '★★' : '★') + '</i><span>'
    + esc((top.words || []).join(' × ')) + ' → ' + esc(top.title) + '</span><b>'
    + Math.round((top.confidence || 0) * 100) + '</b></div>'
    : '';
  return '<div class="ckw">' + kws + '</div>' + brs + cr;
}

function renderRailChain() {
  const box = $('#chain');
  if (!box) return;
  const r = (S.state.reasonings || [])[0] || S.liveRsn;
  const n = r ? (r.branches || []).length : 0;
  const cnt = $('#chainCount');
  if (cnt) cnt.textContent = n;
  box.innerHTML = r && (r.keywords || []).length
    ? chainHtml(r)
    : '<div class="clue-empty">还没拆过句子。<br>说一句话，它就开始拆。</div>';
}

/** 推理台：一整轮的拆词 → 分路 → 合流 → 追问 */
function turnHtml(r, idx) {
  const kws = r.keywords || [];
  const brs = r.branches || [];
  const crs = r.cross || [];

  const known = new Set(kws.map(k => k.word));
  const groups = kws.map(k => ({ k, list: brs.filter(b => b.keyword === k.word) }));
  const orphan = brs.filter(b => !known.has(b.keyword));
  if (orphan.length) groups.push({ k: { word: '其他', type: 'domain' }, list: orphan });

  const kwLine = kws.map(kwChip).join('');
  const brsHtml = groups.filter(g => g.list.length).map(g =>
    '<div class="bgrp"><div class="bg-key">' + kwChip(g.k) + '</div><div class="bg-list">'
    + g.list.map(b =>
      '<div class="brow' + (b.kind === 'fact' ? ' is-fact' : '') + '">'
      + '<div class="bmain"><span class="bt">' + esc(b.title) + '</span>'
      + '<span class="bb"><i style="width:' + Math.round((b.confidence || 0) * 100) + '%"></i></span>'
      + '<b>' + Math.round((b.confidence || 0) * 100) + '</b></div>'
      + (b.logic ? '<div class="bl">' + esc(b.logic) + '</div>' : '')
      + '</div>').join('')
    + '</div></div>').join('');

  const crsHtml = crs.map(c =>
    '<div class="crow"><div class="cw">' + c.words.map(w => '<span>' + esc(w) + '</span>').join('<i>×</i>') + '</div>'
    + '<div class="ct">' + esc(c.title) + '</div>'
    + (c.logic ? '<div class="cl">' + esc(c.logic) + '</div>' : '')
    + '<div class="cb"><span class="bb"><i style="width:' + Math.round((c.confidence || 0) * 100) + '%"></i></span>'
    + '<b>' + Math.round((c.confidence || 0) * 100) + '</b></div></div>').join('');

  // 深层推断：几个词并起来才成立的结论，带"几跳"和"下一步"
  const dps = r.deep || [];
  const dpsHtml = dps.map(c => {
    const past = new Set(c.past || []);
    const words = (c.words || []).map(w =>
      '<span class="dpw' + (past.has(w) ? ' is-past' : '') + '"'
      + (past.has(w) ? ' title="来自之前的档案"' : '') + '>' + esc(w) + '</span>').join('<i>×</i>');
    const flag = [(c.words || []).length + ' 词'];
    if ((c.depth || 1) >= 2) flag.push(c.depth + ' 跳');
    if (past.size) flag.push('旧档');
    return '<div class="drow">'
      + '<div class="dw">' + words + '</div>'
      + '<div class="dt">' + esc(c.title) + '</div>'
      + ((c.parents || []).length ? '<div class="dp"><b>上一跳</b> ' + esc(c.parents[0]) + '</div>' : '')
      + (c.logic ? '<div class="dl">' + esc(c.logic) + '</div>' : '')
      + (c.next ? '<div class="dn"><b>下一步</b> ' + esc(c.next) + '</div>' : '')
      + '<div class="db"><span class="dflag">' + esc(flag.join(' · ')) + '</span>'
      + '<span class="bb"><i style="width:' + Math.round((c.confidence || 0) * 100) + '%"></i></span>'
      + '<b>' + Math.round((c.confidence || 0) * 100) + '</b></div>'
      + '</div>';
  }).join('');

  const p = r.probe;
  const probeHtml = p ? '<div class="rprobe' + (p.status === 'answered' ? ' is-answered' : '') + '">'
    + '<div class="rp-top"><span class="p-dot"></span>'
    + (p.status === 'answered' ? '已答复' + (p.answer ? ' · ' + esc(p.answer) : '') : '开口追问') + '</div>'
    + '<div class="rp-q">' + esc(p.question) + '</div>'
    + (p.status === 'answered' ? '' : '<div class="rp-meta">问题换来的是具体交付物，不是寒暄。</div>')
    + '</div>' : '';

  return '<article class="rsn-turn">'
    + '<div class="rt-head"><span class="rt-idx">#' + String(idx + 1).padStart(2, '0') + '</span>'
    + '<span class="rt-time">' + esc(fmtTime(r.at)) + '</span>'
    + '<span class="rt-engine">' + (r.engine === 'llm' ? '大模型推理' : '本地推理') + '</span></div>'
    + '<p class="rt-quote">「' + esc(r.text || '') + '」</p>'
    + (kws.length ? '<div class="rt-sec"><div class="rt-label">拆词 <b>' + kws.length + '</b></div><div class="kwline">' + kwLine + '</div></div>' : '')
    + (brsHtml ? '<div class="rt-sec"><div class="rt-label">并行支路 <b>' + brs.length + '</b> 条 · 各走各的，互不干扰</div>' + brsHtml + '</div>' : '')
    + (crsHtml ? '<div class="rt-sec"><div class="rt-label">交叉印证 <b>' + crs.length + '</b> 处 · 多路指向同一处才抬高置信度</div>' + crsHtml + '</div>' : '')
    + (dpsHtml ? '<div class="rt-sec"><div class="rt-label">深层推断 <b>' + dps.length + '</b> 处 · 几个词并起来才成立，结论带下一步</div>' + dpsHtml + '</div>' : '')
    + (probeHtml ? '<div class="rt-sec"><div class="rt-label">追问</div>' + probeHtml + '</div>' : '')
    + '</article>';
}

function renderReason() {
  const box = $('#reasonPage');
  if (!box) return;
  const list = (S.state.reasonings || []).slice(0, 5);
  if (!list.length) {
    box.innerHTML = '<div class="empty">还没有推理记录。<br>去对话里说一句——比如「提醒我今天下午三点开始写上海市国际经济中心建设调研报告」。</div>';
    return;
  }
  box.innerHTML = list.map(turnHtml).join('');
}


/* -- 记事簿 -- */

const CAL_WEEK = ['一', '二', '三', '四', '五', '六', '日'];

/**
 * 日历
 *
 * 定好时间的日程是那一刻；他答"还没定"的那些只到"整天/整段"，
 * 就把这一格/这一片涂上——但绝不写成 09:00，也不参与提醒。
 */
function renderCalendar() {
  const grid = $('#calGrid');
  if (!grid) return;
  if (!S.cal || typeof S.cal.y !== 'number') {
    S.cal = { y: new Date().getFullYear(), m: new Date().getMonth(), pick: null };
  }
  const y = S.cal.y;
  const m = S.cal.m;
  const title = $('#calTitle');
  if (title) title.textContent = y + ' 年 ' + (m + 1) + ' 月';

  const cells = calCells(y, m);
  const marks = calMarks(S.state.reminders || [], y, m);
  const today = dayKey(new Date());
  renderCatLegend();

  grid.innerHTML = cells.map(c => {
    if (!c) return '<div class="cal-cell is-void"></div>';
    const date = new Date(c.y, c.m, c.d);
    const k = dayKey(date);
    const mk = marks[k] || { vague: [], timed: [], spans: [], cats: [] };
    const cls = ['cal-cell'];
    if (k === today) cls.push('is-today');
    if (mk.vague.length) cls.push('is-vague');
    if (mk.timed.length) cls.push('has-timed');
    if (mk.spans.length) cls.push('has-span');
    if (S.cal.pick === k) cls.push('is-pick');
    // 一整段（下周/下个月/写三天）要高亮成一条，不能断成一格一格
    const prev = marks[dayKey(new Date(c.y, c.m, c.d - 1))];
    const next = marks[dayKey(new Date(c.y, c.m, c.d + 1))];
    const ids = mk.vague.map(r => r.id);
    const startsVague = mk.vague.filter(r => !(prev && prev.vague.some(x => x.id === r.id)));
    if (ids.length && !(prev && prev.vague.some(r => ids.includes(r.id)))) cls.push('span-start');
    if (ids.length && !(next && next.vague.some(r => ids.includes(r.id)))) cls.push('span-end');
    // 会响的一段（"写三天""25号到30号出差"）也连着涂上，段首段尾才收边
    const sids = mk.spans.map(r => r.id);
    if (sids.length) {
      if (!(prev && prev.spans.some(r => sids.includes(r.id)))) cls.push('span-start');
      if (!(next && next.spans.some(r => sids.includes(r.id)))) cls.push('span-end');
    }

    /*
     * 占一整段的事项只在段首写一次名字。
     * 每格都写一遍，"下个月交房租"会在 31 个格子里重复 31 次，
     * 把同一行里那条定好时间的日程彻底淹掉。
     */
    const timedSorted = mk.timed.slice().sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));
    const startsSpan = mk.spans.filter(r => dayKey(new Date(r.dueAt)) === k);
    // "几天"的小标只挂在**看得见的段首**：从月初就一直在的那一段，第一天在别的月份，这里也算段首
    const bandHead = mk.spans.filter(r => !(prev && prev.spans.some(x => x.id === r.id)));
    const chips = timedSorted.slice(0, 2).map(r => {
      const t = new Date(r.dueAt);
      const hm = r.allDay ? '全天' : String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0');
      return '<i class="cc is-t" style="' + catStyle(catOf(r)) + '">' + hm + ' ' + esc(r.title) + '</i>';
    }).concat(startsSpan.map(r => {
      const t = new Date(r.dueAt);
      const hm = String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0');
      return '<i class="cc is-s" style="' + catStyle(catOf(r)) + '">' + hm + ' ' + esc(r.title) + '</i>';
    })).concat(startsVague.map(r => '<i class="cc is-v" style="' + catStyle(catOf(r)) + '">全天 ' + esc(r.title) + '</i>')).join('');
    const more = timedSorted.length > 2 ? '<i class="cc is-more">+' + (timedSorted.length - 2) + '</i>' : '';
    // 格子顶上一排小色点：一眼看出这天有哪几类事，最多画三个，多的用 +N 收着
    const dotList = mk.cats.map(id => catList().find(c0 => c0.id === id)).filter(Boolean);
    const dots = dotList.slice(0, 3).map(c0 => '<i class="cdot" style="' + catStyle(c0) + '"></i>').join('')
      + (dotList.length > 3 ? '<i class="cdot is-more">+' + (dotList.length - 3) + '</i>' : '');
    const total = timedSorted.length + mk.spans.length + mk.vague.length;
    const tip = k + (total
      ? ' · ' + timedSorted.map(r => fmtTime(r.dueAt, false) + ' ' + r.title + '（' + catOf(r).label + '）')
        .concat(mk.spans.map(r => '一段 ' + spanDaysOf(r) + ' 天 ' + r.title + '（' + catOf(r).label + '）'))
        .concat(mk.vague.map(r => '全天 ' + r.title + '（' + catOf(r).label + '）')).join('；')
      : '');
    // 会响的一段：格子上挂一层浅底色，颜色跟着它的类别走
    const style = mk.spans.length ? catStyle(catOf(mk.spans[0])) : '';

    return '<button type="button" class="' + cls.join(' ') + '" data-day="' + k + '"'
      + (style ? ' style="' + style + '"' : '') + ' title="' + esc(tip) + '">'
      + '<span class="cal-d">' + c.d
      + (bandHead.length ? '<b class="cal-span">' + spanDaysOf(bandHead[0]) + '天</b>' : '')
      + (dots ? '<span class="cal-cats">' + dots + '</span>' : '') + '</span>'
      + '<span class="cal-events">' + chips + more + '</span>'
      + '</button>';
  }).join('');

  $$('#calGrid .cal-cell[data-day]').forEach(el => {
    el.onclick = () => {
      S.cal.pick = (S.cal.pick === el.dataset.day) ? null : el.dataset.day;
      renderCalendar();
    };
  });

  renderCalDay();
}

/** 点某一天：把这一天"可能有的行程"摊开——占位的那条也列出来，并说明它不会响 */
function renderCalDay() {
  const box = $('#calDay');
  if (!box) return;
  const key = S.cal && S.cal.pick;
  if (!key) { box.hidden = true; box.innerHTML = ''; return; }
  const d = new Date(key + 'T00:00:00');
  if (isNaN(d.getTime())) { box.hidden = true; box.innerHTML = ''; return; }
  const marks = calMarks(S.state.reminders || [], d.getFullYear(), d.getMonth())[key] || { vague: [], timed: [], spans: [], cats: [] };
  const items = marks.timed.slice()
    .sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt))
    .concat(marks.spans)
    .concat(marks.vague);
  const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const head = '<div class="cd-head"><b>' + (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日 · ' + WD[d.getDay()] + '</b>'
    + '<span>' + (items.length ? items.length + ' 件' : '空着') + '</span>'
    + '<button type="button" class="cd-x" data-cd-close="1" title="收起">×</button></div>';

  if (!items.length) {
    box.hidden = false;
    box.innerHTML = head + '<p class="cd-empty">这一天还没有安排。</p>';
    $$('[data-cd-close]', box).forEach(b => { b.onclick = () => { S.cal.pick = null; renderCalendar(); }; });
    return;
  }

  box.hidden = false;
  box.innerHTML = head
    + '<div class="cd-list">' + items.map(r => {
      const span = !r.vague && isSpanRem(r);
      const idx = span ? spanIndexOn(r, d) : 0;
      const t = r.vague
        ? '<span class="cd-time is-v">全天</span>'
        : (r.allDay
          ? '<span class="cd-time is-v">全天</span>'
          : '<span class="cd-time">' + String(new Date(r.dueAt).getHours()).padStart(2, '0')
            + ':' + String(new Date(r.dueAt).getMinutes()).padStart(2, '0') + '</span>');
      return '<div class="cd-row" style="' + catStyle(catOf(r)) + '">'
        + '<button type="button" class="cd-item" data-rmd="' + r.id + '">'
        + t + '<span class="cd-t">' + esc(r.title) + '</span>'
        + catTag(r, 'cd-cat')
        + (r.vague ? '<span class="cd-tag">待定 · 不响</span>' : '')
        + (r.allDay ? '<span class="cd-tag">截止 · ' + esc(r.deadline || '期限') + '</span>' : '')
        + (span ? '<span class="cd-tag is-span">第 ' + idx + '/' + spanDaysOf(r) + ' 天</span>' : '')
        + '</button>'
        // 日历上直接改：点这一下就摊开改名 / 提前延后，不用绕到记事簿
        + '<button type="button" class="cd-edit" data-edit="' + r.id + '" title="改期 / 改名">✎</button>'
        + '</div>';
    }).join('') + '</div>'
    + (marks.spans.length
      ? '<p class="cd-hint">带「第 N 天」的那条是一段连着的事：'
        + esc(marks.spans[0].title) + ' 从 ' + esc(remWhenText(marks.spans[0])) + '，这几天都算在内。</p>'
      : '')
    + (marks.vague.length
      ? '<p class="cd-hint">带「待定」的那条还没定几点，只在日历上占着，不会响。说个具体时间（比如「' + esc(marks.vague[0].title) + ' 周三下午三点」），它就挪到那个点上。</p>'
      : '');

  $$('[data-cd-close]', box).forEach(b => { b.onclick = () => { S.cal.pick = null; renderCalendar(); }; });
  $$('.cd-item', box).forEach(el => {
    el.onclick = () => {
      const r = (S.state.reminders || []).find(x => x.id === el.dataset.rmd);
      if (r) previewReminder(r);
    };
  });
  $$('.cd-edit', box).forEach(el => {
    el.onclick = e => {
      e.stopPropagation();
      const r = (S.state.reminders || []).find(x => x.id === el.dataset.edit);
      if (r) editReminder(r);
    };
  });
}

function renderNotes() {
  renderCalendar();
  const list = (S.state.reminders || []).slice().sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    return new Date(a.dueAt || 0) - new Date(b.dueAt || 0);
  });
  const box = $('#noteList');
  if (!list.length) {
    box.innerHTML = '<div class="empty">记事簿是空的。<br>在上面写一句，或者在对话里说「提醒我明早八点交表」。</div>';
    return;
  }
  box.innerHTML = list.map(r => {
    const d = new Date(r.dueAt || 0);
    const valid = !!r.dueAt && !isNaN(d.getTime());
    const day = valid ? (d.getMonth() + 1) + '月' + d.getDate() + '日' : '待定';
    const hm = !valid ? '--:--'
      : ((r.vague || r.allDay) ? '全天' : String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
    const rep = { none: '不重复', daily: '每天', weekly: '每周' }[r.repeat] || '不重复';
    const px = r.payload ? 'ready' : (r.payloadStatus || 'idle');
    // 跨天的一段：记事簿上要说清"到哪天、一共几天"，只写开始那天等于又把它压成一个点
    const span = valid && !r.vague && isSpanRem(r);
    const spanEnd = span ? new Date(r.untilAt) : null;
    const running = span && Date.now() >= new Date(r.dueAt).getTime() && Date.now() <= spanEnd.getTime();
    const runIdx = running ? spanIndexOn(r, new Date()) : 0;
    const leadTxt = r.allDay
      ? '截止那天 ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ' 提醒你（整天都算这件事）'
      : (r.vague ? '还没定具体时间 · 不响铃'
        : (r.leadMinutes == null ? '准时（没设提前量）'
          : (span ? leadText(r.leadMinutes).replace('提前', '开始前') : leadText(r.leadMinutes))));
    const meta = r.vague
      ? '<span>只在日历上占位</span>'
      : (valid
        // 进行中的一段：说"第几天"，别说"已过期"——它明明还在进行
        ? '<span>' + esc(running ? '进行中 · 第 ' + runIdx + '/' + spanDaysOf(r) + ' 天' : relTime(r.dueAt)) + '</span>'
          + (span ? '<span>到 ' + (spanEnd.getMonth() + 1) + '月' + spanEnd.getDate() + '日 · 共 ' + spanDaysOf(r) + ' 天</span>' : '')
        : '');
    const c0 = catOf(r);
    // 改类别的那排按钮：只在他点了类别标签时才展开，平时不占地方
    const menu = S.catPick === r.id
      ? '<div class="cat-menu">' + catList().map(c =>
        '<button type="button" data-cat-pick="' + c.id + '" style="' + catStyle(c) + '"'
        + (c.id === c0.id ? ' class="on"' : '') + '><i class="cd"></i>' + esc(c.label) + '</button>').join('')
      + '<span class="cat-menu-hint">选了就记住，以后改名也不变</span></div>'
      : '';
    return '<div class="note' + (r.done ? ' is-done' : '') + (r.vague ? ' is-vague' : '') + '"'
      + ' data-id="' + r.id + '" data-cat="' + c0.id + '" style="' + catStyle(c0) + '">'
      + '<div class="note-time">' + hm + '<span class="d">' + day + '</span></div>'
      + '<div class="note-body"><div class="note-title">' + esc(r.title) + '</div>'
      + '<div class="note-meta"><button type="button" class="tag cat-tag" data-act="cat" style="' + catStyle(c0) + '" title="点一下换类别">'
      + '<i class="cd"></i>' + esc(c0.label) + '</button>'
      + '<span class="tag' + (r.vague ? ' v' : '') + '">' + (r.vague ? '待定' : (running ? '进行中' : rep)) + '</span>'
      + '<span>' + (r.source === 'manual' ? '手动登记' : '对话登记') + '</span>'
      + meta
      + '<span>' + esc(leadTxt) + '</span>'
      + (px === 'ready' ? '<span style="color:var(--cyan)">交付物已备好</span>' : (px === 'generating' ? '<span style="color:var(--amber)">正在准备交付物…</span>' : ''))
      + '</div></div>'
      + '<div class="note-acts">'
      + (r.vague ? '<button data-act="when">定时间</button>' : (r.payload ? '<button data-act="view">看交付物</button>' : ''))
      // 改名 / 改期：日历上点一下就改，不用再去聊天里说一句
      + '<button data-act="edit">改期 / 改名</button>'
      + '<button data-act="done">' + (r.done ? '恢复' : '完成') + '</button>'
      + '<button data-act="del" class="del">删除</button>'
      + '</div>' + menu + '</div>';
  }).join('');

  $$('#noteList .note').forEach(el => {
    const id = el.dataset.id;
    const r = (S.state.reminders || []).find(x => x.id === id);
    $$('button', el).forEach(b => {
      b.onclick = async () => {
        const act = b.dataset.act;
        if (act === 'view') return previewReminder(r);
        if (act === 'edit') return editReminder(r);
        // 换类别：点标签先摊开一排颜色，再点其中一色落定
        if (act === 'cat') {
          S.catPick = (S.catPick === id) ? null : id;
          renderNotes();
          return;
        }
        if (b.dataset.catPick) {
          const pick = b.dataset.catPick;
          b.disabled = true;
          try {
            await api('/api/reminders/' + id, { method: 'POST', body: { cat: pick } });
            S.state = await api('/api/state');
            S.catPick = null;
            toast('改成「' + catOf({ cat: pick }).label + '」了');
            renderAll();
          } catch (e) {
            b.disabled = false;
            toast('没改上：' + e.message, 'bad');
          }
          return;
        }
        if (act === 'when') {
          // 直接去对话里补一句：说了具体时间，这条就从"全天"挪到那个点上
          switchView('chat');
          const inp = $('#input');
          if (inp) {
            inp.value = r.title + ' ';
            growTextarea(inp);
            inp.focus();
            inp.setSelectionRange(inp.value.length, inp.value.length);
          }
          toast('补个时间就行，比如「' + r.title + ' 周三下午三点」');
          return;
        }
        if (act === 'del') {
          if (!confirm('删掉这条日程？')) return;
          await api('/api/reminders/' + id, { method: 'DELETE' });
        } else {
          await api('/api/reminders/' + id, { method: 'POST', body: { done: !r.done } });
        }
        S.state = await api('/api/state');
        renderAll();
      };
    });
  });
}

/* -- 侦探档案 -- */

const CONF_OPTIONS = [
  ['+0.10', '置信度 +10%'],
  ['-0.10', '置信度 −10%'],
  ['0.5', '设为 50%'],
  ['0.7', '设为 70%'],
  ['0.9', '设为 90%']
];

/** 批量工具栏：只在批量模式下出现 */
function renderBatchBar(total) {
  const bar = $('#batchBar');
  if (!bar) return;
  if (!S.file.batch) { bar.hidden = true; bar.innerHTML = ''; return; }
  bar.hidden = false;
  const dims = (S.state.dimensions || []).map(d =>
    '<option value="' + esc(d.key) + '">改到：' + esc(d.label) + '</option>').join('');
  const confs = CONF_OPTIONS.map(o => '<option value="' + o[0] + '">' + o[1] + '</option>').join('');
  bar.innerHTML = ''
    + '<div class="bb-row">'
    + '<span class="bb-count"><b>' + S.file.sel.size + '</b> / ' + total + ' 条已选</span>'
    + '<button class="bb-mini" data-bb="all">全选</button>'
    + '<button class="bb-mini" data-bb="none">清空选择</button>'
    + '<button class="bb-mini" data-bb="fact">只选事实</button>'
    + '<button class="bb-mini" data-bb="infer">只选推断</button>'
    + '<span class="bb-sp"></span>'
    + '<button class="bb-mini" data-bb="exit">退出批量</button>'
    + '</div>'
    + '<div class="bb-row bb-ops">'
    + '<button class="bb-op" data-op="kind" data-val="fact">标为事实</button>'
    + '<button class="bb-op" data-op="kind" data-val="inference">标为推断</button>'
    + '<select class="bb-sel" data-bb="dim"><option value="">改维度…</option>' + dims + '</select>'
    + '<select class="bb-sel" data-bb="conf"><option value="">调置信度…</option>' + confs + '</select>'
    + '<button class="bb-op" data-op="rename">改名</button>'
    + '<button class="bb-op" data-op="merge">合并成一条</button>'
    + '<button class="bb-op danger" data-op="forget">遗忘选中</button>'
    + '</div>';

  bar.querySelectorAll('[data-bb]').forEach(el => {
    const k = el.dataset.bb;
    if (k === 'dim' || k === 'conf') {
      el.onchange = async () => {
        const v = el.value;
        el.value = '';
        if (!v) return;
        if (k === 'dim') await batchOp('patch', { patch: { dim: v } });
        else if (/^[+-]/.test(v)) await batchOp('patch', { patch: { confidenceDelta: Number(v) } });
        else await batchOp('patch', { patch: { confidence: Number(v) } });
      };
      return;
    }
    el.onclick = () => {
      if (k === 'exit') { S.file.batch = false; S.file.sel.clear(); renderAll(); return; }
      if (k === 'all') selectAllClues(() => true);
      if (k === 'none') { S.file.sel.clear(); syncFileSel(); }
      if (k === 'fact') selectAllClues(c => c.kind === 'fact');
      if (k === 'infer') selectAllClues(c => c.kind !== 'fact');
    };
  });
  bar.querySelectorAll('[data-op]').forEach(el => {
    el.onclick = () => {
      const op = el.dataset.op;
      if (op === 'rename') return renameSelected();
      batchOp(op === 'kind' ? 'patch' : op, op === 'kind' ? { patch: { kind: el.dataset.val } } : undefined);
    };
  });
  const n = S.file.sel.size;
  bar.querySelectorAll('[data-op]').forEach(el => {
    el.disabled = n === 0 || (el.dataset.op === 'merge' && n < 2) || (el.dataset.op === 'rename' && n !== 1);
  });
}

function selectAllClues(pred) {
  const clues = S.state.clues || [];
  S.file.sel = new Set(clues.filter(pred).map(c => c.id));
  syncFileSel();
  if (!S.file.sel.size) toast('这一组没有可选的', 'bad');
}

/** 勾选变化只动 DOM，不重建整页，保持滚动位置 */
function syncFileSel() {
  $$('#fileGrid .fclue').forEach(el => {
    const on = S.file.sel.has(el.dataset.id);
    el.classList.toggle('sel', on);
    const box = el.querySelector('input[data-pick]');
    if (box) box.checked = on;
  });
  const n = S.file.sel.size;
  const cnt = $('#batchBar .bb-count b');
  if (cnt) cnt.textContent = n;
  $$('#batchBar [data-op]').forEach(el => {
    el.disabled = n === 0 || (el.dataset.op === 'merge' && n < 2) || (el.dataset.op === 'rename' && n !== 1);
  });
  $$('#batchBar select').forEach(el => { el.disabled = n === 0; });
}

function toggleClue(id) {
  if (S.file.sel.has(id)) S.file.sel.delete(id);
  else S.file.sel.add(id);
  syncFileSel();
}

/** 改名只对单条开放——批量改成同一个标题没有意义 */
function renameSelected() {
  const ids = Array.from(S.file.sel);
  if (ids.length !== 1) return toast('改名一次只能选一条', 'bad');
  const c = (S.state.clues || []).find(x => x.id === ids[0]);
  if (!c) return;
  const v = prompt('这条线索该怎么写？（它记错的地方，你说了算）', c.title);
  if (v === null) return;
  const t = v.trim();
  if (!t || t === c.title) return;
  batchOp('patch', { patch: { title: t } });
}

async function batchOp(op, extra) {
  const ids = Array.from(S.file.sel);
  if (!ids.length) return toast('先勾几条线索', 'bad');
  if (op === 'merge' && ids.length < 2) return toast('合并至少要两条', 'bad');
  if (op === 'forget' && !confirm('让 Sherlot 忘掉这 ' + ids.length + ' 条？\n删掉之后还能撤销。')) return;
  let r;
  try {
    r = await api('/api/clues/batch', {
      method: 'POST',
      body: Object.assign({ ids, op }, extra || {})
    });
  } catch (e) {
    return toast('没改成：' + e.message, 'bad');
  }
  S.state = r.state;
  S.file.sel.clear();
  renderAll();
  const n = (r.affected || []).length;
  const dup = r.merged ? '，顺手合并了 ' + r.merged + ' 条重复' : '';
  const msg = op === 'forget' ? '已遗忘 ' + n + ' 条'
    : op === 'merge' ? '已合并 ' + (r.merged || n) + ' 条为 1 条'
      : '已修改 ' + n + ' 条' + dup;
  showUndo(msg);
}

let undoTimer = null;
function showUndo(msg) {
  const el = $('#undoBar');
  if (!el) return;
  el.hidden = false;
  el.innerHTML = '<span class="ub-msg">' + esc(msg) + '</span>'
    + '<button class="ub-btn" id="undoBtn">撤销</button>'
    + '<button class="ub-x" id="undoClose" title="关掉">×</button>';
  $('#undoBtn').onclick = async () => {
    try {
      const r = await api('/api/clues/undo', { method: 'POST' });
      S.state = r.state;
      S.file.sel.clear();
      renderAll();
      hideUndo();
      toast('已撤销：' + (r.label || ''));
    } catch (e) { toast('撤销失败：' + e.message, 'bad'); }
  };
  $('#undoClose').onclick = hideUndo;
  clearTimeout(undoTimer);
  undoTimer = setTimeout(hideUndo, 15000);
}

function hideUndo() {
  clearTimeout(undoTimer);
  const el = $('#undoBar');
  if (el) { el.hidden = true; el.innerHTML = ''; }
}

function renderFile() {
  const st = S.state;
  const s = st.stats || {};
  // 「线索总数」数的是还作数的那些；被改口的另起一句说明，不混进总数里
  const oldN = (st.clues || []).filter(c => c.supersededAt).length;
  const liveN = (st.clues || []).length - oldN;
  $('#stats').innerHTML = ''
    + '<div class="stat"><b>' + liveN + '</b><span>线索总数' + (oldN ? ' · 已改口 ' + oldN : '') + '</span></div>'
    + '<div class="stat"><b>' + (s.dimsCovered || 0) + '</b><span>覆盖维度</span></div>'
    + '<div class="stat"><b>' + Math.round((s.avgConfidence || 0) * 100) + '%</b><span>平均置信度</span></div>'
    + '<div class="stat"><b>' + (s.facts || 0) + '<span style="font-size:13px;color:var(--muted)"> / ' + (s.inferences || 0) + '</span></b><span>事实 / 推断</span></div>';

  const clues = st.clues || [];
  // 档案变了，选择集里的失效 id 顺手清掉
  const alive = new Set(clues.map(c => c.id));
  Array.from(S.file.sel).forEach(id => { if (!alive.has(id)) S.file.sel.delete(id); });

  if (!clues.length) {
    $('#fileGrid').innerHTML = '<div class="empty">档案是空的。<br>跟它聊聊，或者刷新一下「现场勘查」——它立刻就能写满一页。</div>';
    renderBatchBar(0);
    return;
  }
  const order = (st.dimensions || []).map(d => d.key);
  const groups = {};
  clues.forEach(c => { (groups[c.dim] = groups[c.dim] || []).push(c); });
  const batch = S.file.batch;
  const html = order.filter(k => groups[k]).map(k => {
    const d = dimInfo(k);
    const list = groups[k].slice().sort((a, b) => b.confidence - a.confidence);
    const allOn = list.every(c => S.file.sel.has(c.id));
    return '<div class="dim-card"><div class="dim-head"><span class="code">' + esc(d.code) + '</span><h3>' + esc(d.label) + '</h3>'
      + (batch ? '<button class="dim-all" data-dimall="' + esc(k) + '">' + (allOn ? '取消本组' : '选本组') + '</button>' : '')
      + '<span class="n">' + list.length + ' 条</span></div><div class="dim-body">'
      + list.map(c =>
        '<div class="fclue' + (S.file.sel.has(c.id) ? ' sel' : '') + (c.supersededAt ? ' old' : '') + '" data-id="' + c.id + '">'
        + (batch ? '<label class="pick"><input type="checkbox" data-pick="' + c.id + '"' + (S.file.sel.has(c.id) ? ' checked' : '') + '><span></span></label>' : '')
        + '<div class="fl">'
        + '<h4>' + esc(c.title) + '<span class="st ' + c.kind + '">' + (c.kind === 'fact' ? '事实' : '推断') + '</span>'
        + (c.supersededAt ? '<span class="st old">已改口</span>' : '')
        + (c.editedAt ? '<span class="st edited">改过</span>' : '') + '</h4>'
        + (c.supersededAt ? '<p style="color:var(--muted)">他后来又说了一句不一样的，这条不再算数' + (c.supersededValue ? '——现按「' + esc(c.supersededValue) + '」' : '') + '</p>' : '')
        + (c.detail ? '<p>' + esc(c.detail) + '</p>' : '')
        + (c.reasoning ? '<div class="ev"><b>推理链</b> ' + esc(c.reasoning) + '</div>' : '')
        + (c.evidence && c.evidence[0] ? '<div class="ev"><b>原话</b> 「' + esc(c.evidence[0].quote) + '」</div>' : '')
        + '</div>'
        + '<div class="conf">' + Math.round(c.confidence * 100) + '%'
        + '<div class="bar"><i style="width:' + Math.round(c.confidence * 100) + '%"></i></div>'
        + (batch ? '' : '<button class="btn ghost" style="margin-top:6px;padding:2px 7px;font-size:10px" data-forget="' + c.id + '">遗忘</button>')
        + '</div></div>'
      ).join('')
      + '</div></div>';
  }).join('');
  $('#fileGrid').innerHTML = html;

  renderBatchBar(clues.length);

  $$('#fileGrid [data-forget]').forEach(b => {
    b.onclick = async (e) => {
      e.stopPropagation();
      if (!confirm('让 Sherlot 忘掉这一条？')) return;
      const r = await api('/api/clues/' + b.dataset.forget, { method: 'DELETE' });
      S.state = r.state; renderAll();
      toast('已遗忘');
    };
  });

  if (batch) {
    $$('#fileGrid [data-pick]').forEach(box => {
      box.onchange = () => toggleClue(box.dataset.pick);
    });
    // 整行都能点，但按钮/链接不抢事件
    $$('#fileGrid .fclue').forEach(row => {
      row.onclick = (e) => {
        if (e.target.closest('button, select, a, input, label')) return;
        toggleClue(row.dataset.id);
      };
    });
    $$('#fileGrid [data-dimall]').forEach(b => {
      b.onclick = (e) => {
        e.stopPropagation();
        const key = b.dataset.dimall;
        const list = (S.state.clues || []).filter(c => c.dim === key);
        const allOn = list.every(c => S.file.sel.has(c.id));
        list.forEach(c => { if (allOn) S.file.sel.delete(c.id); else S.file.sel.add(c.id); });
        renderFile();
      };
    });
  }
}

/* -- 现场勘查 -- */

function renderScene() {
  const rep = (S.state.env && S.state.env.reports && S.state.env.reports[0]) || null;
  const box = $('#sceneGrid');
  if (!rep) {
    box.innerHTML = '<div class="empty">还没有勘查记录。<br>点右上角「重新勘查」。</div>';
    return;
  }
  const cells = [
    ['操作系统 / 浏览器', (S.state.clues.find(c => c.dim === 'environment' && c.title.indexOf('·') > 0) || {}).title || '未知'],
    ['屏幕分辨率', rep.screen || '未知'],
    ['窗口尺寸', rep.viewport || '未知'],
    ['浏览器语言', rep.lang || '未知'],
    ['时区', rep.tz || '未知'],
    ['CPU 核心', rep.cores ? rep.cores + ' 核' : '未知'],
    ['触控点数', rep.touch ? rep.touch + ' 点（可能是触屏）' : '0（桌面设备）'],
    ['来访 IP', rep.ip ? (/^(::1|127\.|localhost)/.test(rep.ip) ? rep.ip + '（本机回环）' : rep.ip) : '未知'],
    ['本地时间', rep.localTime || '未知'],
    ['勘查时刻', fmtTime(rep.at)]
  ];
  box.innerHTML = cells.map(c =>
    '<div class="scene-cell"><div class="k">' + esc(c[0]) + '</div><div class="v">' + esc(c[1]) + '</div></div>'
  ).join('');

  const envClues = (S.state.clues || []).filter(c => c.dim === 'environment' || c.source === 'env');
  if (envClues.length) {
    box.insertAdjacentHTML('beforeend',
      '<div class="scene-cell" style="grid-column:1/-1"><div class="k">由此得到的线索</div><div class="v" style="font-size:12px;line-height:2">'
      + envClues.map(c => '<span class="chip ' + c.kind + '" style="margin:3px 4px 3px 0"><i></i>' + esc(c.title) + ' ' + Math.round(c.confidence * 100) + '%</span>').join('')
      + '</div></div>');
  }
}

function renderView() {
  if (S.view === 'chat') renderFeed(true);
  if (S.view === 'workshop') renderWorkshop();
  if (S.view === 'notes') renderNotes();
  if (S.view === 'file') renderFile();
  if (S.view === 'reason') renderReason();
  if (S.view === 'scene') renderScene();
  if (S.view === 'appearance') renderAppearance();
}

function renderAll() {
  S.clueMap = new Map((S.state.clues || []).map(c => [c.id, c]));
  renderTop();
  renderBadges();
  renderRail();
  renderWorkshop();
  renderView();
}

/* ───────────── 对话流程 ───────────── */

function patchChips() {
  const users = $$('#feed .msg.user');
  const last = users[users.length - 1];
  if (last) {
    const target = (S.state.messages || []).filter(m => m.role === 'user').slice(-1)[0];
    if (target && !last.dataset.msgId) last.dataset.msgId = target.id;
  }
  users.forEach(el => {
    const m = (S.state.messages || []).find(x => x.id === el.dataset.msgId);
    if (!m || !m.clues || !m.clues.length) return;
    const stack = el.querySelector('.stack');
    let box = stack.querySelector('.chips');
    if (!box) { box = document.createElement('div'); box.className = 'chips'; stack.appendChild(box); }
    box.innerHTML = m.clues.map(id => S.clueMap.get(id)).filter(Boolean)
      .map(c => '<span class="chip ' + c.kind + '"><i></i>' + esc(c.title) + ' ' + Math.round(c.confidence * 100) + '%</span>').join('');
  });
}

function attachKeywordRow(keywords) {
  const users = $$('#feed .msg.user');
  const last = users[users.length - 1];
  if (!last || !keywords || !keywords.length) return;
  const stack = last.querySelector('.stack');
  if (!stack || stack.querySelector('.kwrow')) return;
  const row = kwRowEl(keywords);
  const chips = stack.querySelector('.chips');
  if (chips) stack.insertBefore(row, chips); else stack.appendChild(row);
}

function appendProbe(p) {
  const feed = $('#feed');
  if (!p || !feed) return;
  if ($('.probe-card[data-probe-id="' + p.id + '"]', feed)) return;
  feed.appendChild(probeCardEl(p));
  scrollBottom(true, feed);
}

function markProbeAnswered(probe) {
  if (!probe) return;
  const el = $('.probe-card[data-probe-id="' + probe.id + '"]');
  if (el) el.replaceWith(probeCardEl(probe));
  if (S.view === 'reason') renderReason();
}

/** 这一屏的消息存在哪儿：和 feedHost 同一把尺，别一处进工坊一处进档案 */
function msgsNow() {
  return inWsNow() ? (S.ws.msgs || []) : ((S.state && S.state.messages) || []);
}

function handleEvent(ev, s) {
  const d = ev.data || {};
  switch (ev.event) {
    case 'start':
      // 这一轮是不是在旁路里，服务端说了算（多开标签页时以服务端为准）
      if (typeof d.eph === 'boolean' && d.eph !== S.eph.on) { S.eph.on = d.eph; renderEph(); }
      // 记下用户气泡的 id：情绪条、线索章都要靠它对上
      if (s.userEl && d.messageId) s.userEl.dataset.msgId = d.messageId;
      // 同理，工坊开没开也以服务端为准——两个标签页同时开会话时不至于各说各的
      if (d.ws && d.ws !== S.ws.active) {
        const mod = (S.ws.modules || []).find(m => m.id === d.ws);
        S.ws.active = d.ws;
        S.ws.cur = mod || S.ws.cur;
        renderBadges();
      }
      break;
    case 'delta':
      s.push(d.text || '');
      break;
    /* 服务端说这一步在干什么（判要不要动手 / 联网 / 组织说法 / 归档） */
    case 'stage':
      s.stage(d.text || '');
      break;
    case 'message':
      s.finalize((d.message && d.message.content) || '', d.message && d.message.thinkMs);
      if (d.message) {
        s.el.dataset.msgId = d.message.id;
        if (d.message.fileId) { /* 附件已经在发送时显示过 */ }
        // 重写后的那份自带结论，先挂上；后面那条 verify 事件不会重复挂
        if (d.message.verify) attachVerifyCard(s.el, d.message.verify);
      }
      if (d.message && d.message.payload) {
        const stack = s.el.querySelector('.stack');
        if (stack) stack.appendChild(payloadCardEl(d.message.payload, d.message.id));
        scrollBottom(true);
      }
      break;
    /* 答案归位：开头那个已经不成立的数被改掉了，屏幕上得跟着改 */
    case 'answer_fix': {
      const wrap = (s.el && s.el.dataset.msgId === d.messageId)
        ? s.el
        : document.querySelector('.msg[data-msg-id="' + d.messageId + '"]');
      if (!wrap) break;
      const bubble = wrap.querySelector('.bubble');
      if (bubble && d.content) bubble.innerHTML = md(d.content);
      const stack = wrap.querySelector('.stack');
      if (stack && !stack.querySelector('.ansfix')) {
        const note = document.createElement('div');
        note.className = 'ansfix';
        note.innerHTML = d.corrected
          ? '<b>答案已统一</b>开头那句 <s>' + esc(d.from || '') + '</s> 不作数，'
            + '正文最后算出来的是 <b>' + esc(d.to || '') + '</b>，已挪到末尾那一行。'
          : '<b>答案行已归位</b>原来散在正文里的答案，已收成末尾唯一一行。';
        stack.insertBefore(note, bubble ? bubble.nextSibling : null);
      }
      scrollBottom();
      break;
    }
    /* 复核：这一轮是解题才有 */
    case 'verify': {
      if (d.phase === 'reviewing') {
        const stack = s.el && s.el.querySelector('.stack');
        if (stack && !stack.querySelector('.vc-wait')) {
          const w = document.createElement('div');
          w.className = 'vc-wait';
          w.innerHTML = '<i></i>复核中：先自己重算一遍，再逐条验算…';
          stack.appendChild(w);
          scrollBottom();
        }
        break;
      }
      const v = d.verify;
      if (!v) break;
      if (s.el) { const w = s.el.querySelector('.vc-wait'); if (w) w.remove(); }
      if (d.supersede) {
        // 原答案作废：折起来 + 一条明确的注记，别让它和重写后的答案并排站着
        if (s.el) {
          s.el.classList.add('voided');
          // 刚才那句"答案行已归位"是给活着的稿子看的；这一份已经作废，留着只会添乱
          const fx = s.el.querySelector('.ansfix');
          if (fx) fx.remove();
          foldVoided(s.el, d.note || (v.conflict ? '同一份解答里有两个答案' : '复核发现错误，下面重写了一份'));
          // 顺便把"错在哪"挂在作废档上：刷新后也是这个结论
          attachVerifyCard(s.el, v);
        }
      } else if (s.el) {
        attachVerifyCard(s.el, v);
        scrollBottom(true);
      }
      break;
    }
    case 'rewrite_start':
      // 复核没过：另起一条回答，原来的留作废档
      if (typeof s.next === 'function') s.next();
      scrollBottom(true);
      break;
    case 'tool': {
      // 它去动手了：先把动作亮出来，结果回来再补上
      const stack = s.el && s.el.querySelector('.stack');
      if (!stack) break;
      let box = $('.trace', stack);
      if (!box) { box = document.createElement('div'); box.className = 'trace'; stack.appendChild(box); }
      if (d.phase === 'run') {
        // 思考条跟着换成"正在联网搜索 xx"：这一步的秒数也算给他看
        s.stage(toolStageText(d));
        const line = document.createElement('div');
        line.className = 'tr live';
        line.dataset.tool = d.name;
        line.innerHTML = '<i></i>' + esc(d.label || d.name) + '…';
        box.appendChild(line);
        scrollBottom();
      } else {
        const line = $('.tr.live[data-tool="' + d.name + '"]', box) || $('.tr.live', box);
        if (line) {
          line.classList.remove('live');
          line.classList.add(d.ok ? 'ok' : 'bad');
          line.innerHTML = '<i></i>' + esc(d.label || d.name) + (d.summary ? ' · ' + esc(d.summary) : '');
        }
        scrollBottom();
      }
      break;
    }
    case 'doc': {
      if (!d.name) break;
      const stack = s.el && s.el.querySelector('.stack');
      if (stack) {
        stack.appendChild(docCardEl(d));
        const m = msgsNow().find(x => x.id === s.el.dataset.msgId);
        if (m) m.docs = (m.docs || []).concat([d]);
        scrollBottom(true);
      }
      break;
    }
    case 'feedback': {
      const fb = d.feedback;
      if (!fb) break;
      const m = msgsNow().find(x => x.id === d.messageId);
      if (m) m.feedback = fb;
      const stack = $('.msg[data-msg-id="' + d.messageId + '"] .stack');
      if (stack && !$('.fb', stack)) {
        stack.appendChild(feedbackEl(fb));
        scrollBottom();
      }
      break;
    }
    case 'serve':
      renderServeBox(d.actions || [], d.push || null);
      break;
    case 'notice':
      toast(d.text);
      break;
    case 'reasoning':
      S.liveRsn = {
        text: d.text, keywords: d.keywords || [], branches: d.branches || [],
        cross: d.cross || [], deep: d.deep || []
      };
      attachKeywordRow(d.keywords);
      renderRailChain();
      if (S.view === 'reason') renderReason();
      break;
    case 'reasoning_done':
      if (d.reasoning) {
        S.state.reasonings = [d.reasoning].concat((S.state.reasonings || []).filter(r => r.id !== d.reasoning.id));
        renderRailChain();
        if (S.view === 'reason') renderReason();
      }
      break;
    case 'probe':
      if (d.probe) {
        S.state.probes = (S.state.probes || []).filter(p => p.id !== d.probe.id).concat([d.probe]);
        appendProbe(d.probe);
      }
      break;
    case 'probe_answered':
      if (d.probe) {
        S.state.probes = (S.state.probes || []).map(p => p.id === d.probe.id ? d.probe : p);
        markProbeAnswered(d.probe);
      }
      break;
    case 'probe_skipped':
      /*
       * 这一问他不接（连着两次都在说别的事）：卡片当场收起来。
       * 状态在服务端已经改成 skipped，这里只把屏上那一张拿走——
       * 不然它还挂在对话末尾，像一句永远等不到的回答。
       */
      if (d.probeId) {
        S.state.probes = (S.state.probes || []).filter(p => p.id !== d.probeId);
        $$('.probe-card[data-probe-id="' + d.probeId + '"]').forEach(el => el.remove());
      }
      break;
    case 'clue':
      if (d.clue) {
        S.clueMap.set(d.clue.id, d.clue);
        const arr = (S.state.clues || []).filter(c => c.id !== d.clue.id);
        arr.unshift(d.clue);
        S.state.clues = arr;
        renderRail();
        renderBadges();
      }
      break;
    case 'clue_remove':
      // 他当场纠正了一条推断：右上角那栏和档案里都不能再留着
      if (d.id) {
        S.state.clues = (S.state.clues || []).filter(c => c.id !== d.id);
        S.clueMap.delete(d.id);
        renderRail();
        renderBadges();
        if (S.view === 'notes') renderNotes();
      }
      break;
    case 'user_clues': {
      const m = (S.state.messages || []).find(x => x.id === d.messageId);
      if (m) m.clues = d.clues;
      patchChips();
      break;
    }
    case 'mood': {
      const m = (S.state.messages || []).find(x => x.id === d.messageId);
      if (m) m.mood = d.mood;
      if (d.moods) S.state.moods = d.moods;
      // 气泡是发送时先画出来的，服务端读完情绪再补这条注
      const el = document.querySelector('.msg.user[data-msg-id="' + d.messageId + '"]');
      if (el && d.mood) {
        const stack = el.querySelector('.stack');
        if (stack && !stack.querySelector('.mtag')) {
          const tag = moodTagEl(d.mood);
          const bub = stack.querySelector('.bubble');
          if (tag) stack.insertBefore(tag, bub ? bub.nextSibling : null);
        }
      }
      renderMoodTrail();
      break;
    }
    case 'safety': {
      const m = (S.state.messages || []).find(x => x.id === d.messageId);
      if (m) m.safety = true;
      const stack = document.querySelector('.msg.sherlot[data-msg-id="' + d.messageId + '"] .stack');
      if (stack && !stack.querySelector('.safety')) stack.appendChild(safetyCardEl(d));
      scrollBottom(true);
      break;
    }
    case 'insight':
      S.state.insight = d;
      $('#verdict').textContent = d.summary || $('#verdict').textContent;
      $('#mood').innerHTML = d.mood ? '<span>' + esc(d.mood) + '</span>' : '';
      break;
    case 'reminder':
    case 'reminder_update': {
      const rem = d.reminder;
      if (!rem?.id) break;
      const list = S.state.reminders || [];
      const exists = list.some(r => r.id === rem.id);
      const registered = d.registered === true;
      // 只有正式提交事件能新增日程；交付物刷新只更新已经存在的记录。
      if (!registered && (ev.event !== 'reminder_update' || !exists)) break;
      S.state.reminders = exists
        ? list.map(r => (r.id === rem.id ? rem : r))
        : list.concat([rem]);
      if (exists) replaceReminderCard(rem);
      else appendReminderCard(rem);
      renderNextNote();
      renderBadges();
      if (S.view === 'notes') renderNotes();
      if (registered && !exists) {
        toast(rem.vague
          ? '已记进日历：' + remWhenText(rem) + ' · ' + rem.title + '（还没定几点，不响铃）'
          : '已登记：' + remWhenText(rem) + ' · ' + rem.title);
      }
      break;
    }
    case 'reminder_remove': {
      // 定下时间后，之前占着这天的"待定"被收走了：卡片和日历一起撤掉
      const id = d.id;
      if (!id) break;
      S.state.reminders = (S.state.reminders || []).filter(r => r.id !== id);
      const card = document.querySelector('.rmd-card[data-rmd-id="' + id + '"]');
      if (card) card.remove();
      const ask = document.querySelector('.lead-ask[data-lead-rem="' + id + '"]');
      if (ask) ask.remove();
      renderNextNote();
      renderBadges();
      if (S.view === 'notes') renderNotes();
      break;
    }
    case 'ask_lead': {
      const rem = d.reminder;
      if (!rem) break;
      // 还没定提前量：在日程卡下面递一张选项卡。已经有了就不叠第二张。
      S.state.reminders = (S.state.reminders || []).map(r =>
        r.id === rem.id ? Object.assign({}, r, { leadAsked: true }) : r);
      if (!$('.lead-ask[data-lead-rem="' + rem.id + '"]')) {
        $('#feed').appendChild(leadAskEl(rem, d.options));
        scrollBottom(true);
      }
      break;
    }
    case 'error':
      toast(d.message || '出错了', 'bad');
      break;
    case 'done':
      S.state = d.state;
      syncEph(S.state);
      syncWs(S.state);
      renderEph();
      S.clueMap = new Map((S.state.clues || []).map(c => [c.id, c]));
      renderBadges();
      renderRail();
      // 完成快照是服务端的最终状态；日历已打开时也同步，不等下次切页。
      if (S.view === 'notes') renderNotes();
      // 工坊里这一轮的话已经落进模块，卡片上的"已有几句"要跟着变
      if (S.ws && S.ws.active) renderWsCards();
      // 人在主对话：工坊不该还"开着"。上一轮残留的模块顺手收掉（服务端一起清）
      if (S.view === 'chat' && S.ws && S.ws.active) leaveWs();
      patchChips();
      break;
  }
}

/* ────────────────────────────────────────────────────────────────
 * 收工之后的回传
 *
 * 这一轮的 HTTP 一收，输入框就放开——他不用等"推理台"把词拆完才能说下一句。
 * 拆词、落线索、推理台这些收尾的活从这条常驻连接慢慢回来，页面自己长出来。
 *
 * 只收"这一轮结束之后才会产生"的那几种。正文那条流已经发过的不在这儿重发，
 * 所以两边不会打架，也不会把同一张卡画两遍。
 * ──────────────────────────────────────────────────────────────── */
let liveFeed = null;
const LIVE_EVENTS = ['reasoning', 'reasoning_done', 'clue', 'clue_remove', 'probe', 'probe_answered', 'probe_skipped', 'user_clues', 'insight', 'feedback', 'mood'];

/** 后台事件没有"当前气泡"：给它一个空壳，别让 handleEvent 因为 s.el 崩掉 */
function liveShell(d) {
  const el = () => (d && d.messageId
    ? document.querySelector('.msg[data-msg-id="' + d.messageId + '"] .bubble')
    : null);
  return {
    get el() { return el(); },
    push() { }, stage() { }, abort() { }, finalize() { }, next() { },
    get cur() { return { el: el(), push() { }, stage() { }, abort() { }, finalize() { } }; }
  };
}

function openLive() {
  if (liveFeed || typeof EventSource === 'undefined') return;
  try { liveFeed = new EventSource('/api/live'); } catch (_) { liveFeed = null; return; }
  for (const name of LIVE_EVENTS) {
    liveFeed.addEventListener(name, e => {
      let d;
      try { d = JSON.parse(e.data); } catch (_) { return; }
      try { handleEvent({ event: name, data: d }, liveShell(d)); } catch (_) { }
    });
  }
  // 断了由浏览器自己重连（默认就有）；这里不弹提示，也不打断他说话
  liveFeed.onerror = () => { };
}

async function pump(body, onEvent) {
  const reader = body.getReader();
  const dec = new TextDecoder('utf-8');
  let buf = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      let name = 'message', data = '';
      chunk.split('\n').forEach(line => {
        if (line.startsWith('event:')) name = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      });
      if (!data) continue;
      try { onEvent({ event: name, data: JSON.parse(data) }); } catch (_) { }
    }
  }
}

/**
 * 发一句话。
 * where 由输入框自己报：'chat' 主对话、'workshop' 工坊。
 * 不报就按当前屏幕算——绝不因为"工坊还开着"就把主对话这句话改道过去。
 */
async function send(text, where) {
  text = String(text || '').trim();
  const inWs = (where === 'workshop' ? true : (where === 'chat' ? false : S.view === 'workshop'))
    && !!(S.ws && S.ws.active);
  // 这一轮的去向钉死：中途退出工坊、或者在别的屏幕点了什么，都不许把话挪到另一处
  S.chatInWs = inWs;
  // 工坊里的附件和主对话分开：在哪个模块，就只认那个模块手上这一份
  const vc = inWs ? voiceCtl.ws : voiceCtl.main;
  if (vc && vc.isBusy()) vc.abort();
  const file = inWs ? S.wsFile : S.pendingFile;
  if ((!text && !file) || S.sending) { S.chatInWs = null; return; }
  if (inWs && S.wsUploading) { S.chatInWs = null; return toast('文件还在读，等半秒再发', 'bad'); }
  S.sending = true;
  S.liveRsn = null;
  $('#send').disabled = true;
  if ($('#wsSend')) $('#wsSend').disabled = true;
  $('#input').value = '';
  if ($('#wsInput')) $('#wsInput').value = '';
  // 两个框都清空了，都缩回一行（别让上一段多行文字把空框撑在那儿）
  autoGrow();
  growTextarea($('#wsInput'));

  if ('Notification' in window && Notification.permission === 'default') {
    try { Notification.requestPermission(); } catch (_) { }
  }

  const feed = feedHost();
  feed.classList.remove('settle');
  if ($('.greet', feed)) feed.innerHTML = '';
  const ub = userBubble(text || '看看这份文件');
  if (file) {
    const stack = ub.querySelector('.stack');
    if (stack) stack.insertBefore(fileChipEl(file), ub.querySelector('.bubble'));
  }
  const s0 = streamBubble(feed);
  /*
   * 发完先落到底：他的气泡和下面那条"正在想"的占位一出现，视线就该跟过去。
   * 以前只在"离底部不到 220px"时才自动滚，可他发消息时常常正停在中间翻旧话，
   * 于是新气泡落在屏幕外，必须自己拨一下滚轮才看得见回答。
   * 这里是他自己按的发送，强制跟到底不算打扰。
   */
  scrollBottom(true, feed);
  // 复核没过会另起一条回答：用一个"当前气泡"的壳，让 delta 自然换到新气泡上
  const s = {
    cur: s0,
    // 服务端会给这一轮的用户消息一个 id；情绪条回来时要靠它找到气泡
    userEl: ub,
    // 收没收工：断线时靠它决定要不要把计时停掉（不然那个 setInterval 一直挂着）
    done: false,
    get el() { return this.cur.el; },
    push(t) { this.cur.push(t); },
    stage(t) { if (this.cur.stage) this.cur.stage(t); },
    abort(t) { if (this.cur.abort) this.cur.abort(t); this.done = true; },
    finalize(t, ms) { this.cur.finalize(t, ms); this.done = true; },
    next() {
      // 换到新气泡：计时重新算，断线时也要能把这一条的表停掉
      this.done = false;
      this.cur = streamBubble(feed, '再核一遍，马上就好');
      if (S.eph && S.eph.on) this.cur.el.classList.add('eph');
      return this.cur;
    }
  };
  // 旁路里这一轮的两个气泡当场就带上"未归档"的虚线样式，不用等下次重画
  if (S.eph && S.eph.on) {
    ub.classList.add('eph');
    if (s.el) s.el.classList.add('eph');
  }

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: S.asstId
        ? { 'Content-Type': 'application/json', 'X-Assistant': S.asstId }
        : { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: text || ((file.kind === 'image' ? '看看这张图：' : '帮我看看这份文件：') + (file ? file.name : '')),
        fileId: file ? file.id : null,
        // 去哪个格子，由发这句话的输入框说了算；服务端照这个办，不看它自己记着的工坊状态
        mode: inWs ? 'workshop' : 'chat',
        ws: inWs ? (S.ws.active || null) : null
      })
    });
    if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
    await pump(res.body, ev => handleEvent(ev, s));
  } catch (e) {
    s.finalize('（信号断了。再说一次？）');
    toast('连接失败：' + e.message, 'bad');
  } finally {
    // 一条消息都没收到（比如直接 500）：计时条停在"没接上"，别一直往前跑
    if (!s.done) s.abort('没接上');
    S.sending = false;
    S.chatInWs = null;
    // 只清这一轮用过的那一份，别把另一处的附件顺手抹掉
    if (inWs) {
      S.wsFile = null;
      renderWsChip();
    } else {
      S.pendingFile = null;
      renderAttachChip();
    }
    $('#send').disabled = false;
    if ($('#wsSend')) $('#wsSend').disabled = false;
    // 只把焦点还给"现在还看得见"的那个输入框：这一轮说完前可能已经换屏了
    if (inWs && S.view === 'workshop') { const i = $('#wsInput'); if (i) i.focus(); }
    else if (S.view === 'chat') $('#input').focus();
  }
}

/* ───────────── 到点提醒 ───────────── */

let audioCtx = null;
function chime() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const t = audioCtx.currentTime;
    [880, 1320].forEach((f, i) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + i * 0.22);
      g.gain.exponentialRampToValueAtTime(0.08, t + i * 0.22 + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.22 + 0.5);
      o.connect(g); g.connect(audioCtx.destination);
      o.start(t + i * 0.22); o.stop(t + i * 0.22 + 0.55);
    });
  } catch (_) { }
}

/* 交付物的正文，到点弹窗和预览窗共用 */
function deliverBody(p) {
  const secs = (p && p.sections) || [];
  return (p && p.title ? '<p class="f-kicker">' + esc(p.title) + '</p>' : '')
    + (p ? '<p class="intro">' + esc(p.intro || '') + '</p>'
      : '<p class="intro">它正在翻笔记本，给你找点能直接用的东西……</p>')
    + secs.map(sec => '<div class="sec"><h4>' + esc(sec.heading) + '</h4><ul>'
      + (sec.items || []).map(it => '<li>' + esc(it) + '</li>').join('') + '</ul></div>').join('')
    + (p && p.closing ? '<p class="closing">' + esc(p.closing) + '</p>' : '')
    + (p && p.sources && p.sources.length ? '<div class="src">依据：' + p.sources.map(esc).join(' · ') + '</div>' : '');
}

/**
 * 铺开弹层，返回一个 close()
 * 关掉的方式有三种：点右上角 ×、按 Esc、点空白处。都不带副作用。
 */
let fireCleanup = null;
function openLayer(html) {
  const layer = $('#fireLayer');
  if (fireCleanup) { fireCleanup(); fireCleanup = null; }
  layer.innerHTML = html;
  layer.hidden = false;
  const close = () => {
    layer.hidden = true;
    layer.innerHTML = '';
    layer.onclick = null;
    document.removeEventListener('keydown', onKey);
    fireCleanup = null;
  };
  const onKey = e => { if (e.key === 'Escape') close(); };
  layer.onclick = e => { if (e.target === layer) close(); };
  document.addEventListener('keydown', onKey);
  fireCleanup = close;
  return close;
}

/* ───────────── 弹窗里的「其他」：延后 / 删除 ───────────── */

/**
 * 「其他」面板的 HTML。到点弹窗和预览窗共用这一份，所以两处的时间读法、
 * 删除的说法永远一致，不会一个改了、另一个还是老样子。
 * k 是这一层的 id 前缀（到点弹窗用 fire，预览窗用 pv）。
 */
function otherPanelHtml(k, note) {
  // 往后挪多少：按这条日程自己的时间算，不是按"现在"。见服务端 /shift。
  const steps = [[15, '15 分钟'], [30, '30 分钟'], [60, '1 小时'], [180, '3 小时'], [1440, '1 天']];
  const quick = ['明天上午九点', '明天下午三点', '下周一上午十点'];
  return '<div class="f-more" id="' + k + 'More" hidden>'
    + '<div class="fo-opts">'
    + '<button type="button" class="fo-opt" data-more="later"><b>延后</b><span>换个时间，这条日程本身跟着改</span></button>'
    + '<button type="button" class="fo-opt" data-more="drop"><b>删除</b><span>记事簿和日历上一起拿掉</span></button>'
    + '</div>'
    + '<div class="fo-form" id="' + k + 'LaterBox" hidden>'
    + '<label class="fo-label">往后挪多少（按这条原来的时间算）</label>'
    + '<div class="fo-quick fo-shift">'
    + steps.map(([m, label]) => '<button type="button" data-shift="' + m + '">延后 ' + label + '</button>').join('')
    + '</div>'
    + '<label class="fo-label" style="margin-top:13px" for="' + k + 'Time">或者直接说个时间</label>'
    + '<input class="fo-input" id="' + k + 'Time" type="text" maxlength="40" autocomplete="off" placeholder="明天上午十点 / 12月6号 9:00">'
    + '<div class="fo-quick">'
    + quick.map(t => '<button type="button" data-q="' + t + '" title="点一下就直接改到这儿">' + t + '</button>').join('')
    + '</div>'
    + '<p class="fo-tip">上面那一排按这条自己的时间往后推（明晚八点 → 延后一小时就是九点）；下面这一排是直接改到某个时刻。</p>'
    + '<p class="fo-err" id="' + k + 'Err" role="alert"></p>'
    + '<div class="fo-foot"><button type="button" class="btn solid" id="' + k + 'Go">改到这儿</button></div>'
    + '</div>'
    + '<div class="fo-form" id="' + k + 'DropBox" hidden>'
    + '<p class="fo-warn">删掉之后这条就没了，日历上那一格也会一起消失，没有回收站。</p>'
    + '<div class="fo-foot"><button type="button" class="btn solid danger" id="' + k + 'Del">确认删除</button></div>'
    + '</div>'
    + (note ? '<p class="fo-note">' + note + '</p>' : '')
    + '</div>';
}

/**
 * 把「其他」接上。
 *
 * 三条纪律：
 *   1. 时间由他说，别替他猜一个；
 *   2. 快捷片点一下就直接改，不再要求他再去按一次按钮——
 *      以前那版只把字填进输入框，看着像改好了，一关弹窗日程一动没动；
 *   3. 删除要再点一次确认，删完不进回收站。
 */
function mountOther(k, rem, close) {
  const layer = $('#fireLayer');
  const box = $('#' + k + 'More', layer);
  const btn = $('#' + k + 'Other', layer);
  if (!box || !btn) return;
  const q = s => $('#' + k + s, layer);
  const say = t => { const e = q('Err'); if (e) e.textContent = t || ''; };
  let busy = false;

  btn.onclick = () => {
    const open = !!box.hidden;
    box.hidden = !open;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.classList.toggle('on', open);
    if (!open) return;
    q('LaterBox').hidden = true;
    q('DropBox').hidden = true;
    $$('.fo-opt', box).forEach(x => x.classList.remove('on'));
    const i = q('Time');
    if (i) i.value = '';
    say('');
    /*
     * 展开之后把这一块带进视野：它长在正文和"提前多久"下面，
     * 小窗口里就落在屏幕外——他点了「其他」却什么也看不见，还得自己拨下去。
     * 滚到"两个选项刚好看全"的位置。
     */
    reveal(box);
  };

  $$('.fo-opt', box).forEach(b => {
    b.onclick = () => {
      const mode = b.dataset.more;
      $$('.fo-opt', box).forEach(x => x.classList.toggle('on', x === b));
      q('LaterBox').hidden = mode !== 'later';
      q('DropBox').hidden = mode !== 'drop';
      say('');
      // 选了延后/删除，具体那一格跟着滚进来（它在选项下面）
      reveal(mode === 'later' ? q('LaterBox') : q('DropBox'));
      if (mode === 'later') setTimeout(() => { const i = q('Time'); if (i) i.focus(); }, 30);
    };
  });

  const submit = async text => {
    if (busy) return;
    const i = q('Time');
    const t = String(text == null ? (i ? i.value : '') : text).trim();
    if (!t) { say('先说个时间，比如「半小时后」'); if (i) i.focus(); return; }
    busy = true;
    const go = q('Go');
    const was = go.textContent;
    go.disabled = true;
    go.textContent = '正在改…';
    say('');
    try {
      const r = await api('/api/reminders/' + rem.id + '/postpone', { method: 'POST', body: { text: t } });
      S.state = await api('/api/state');
      // 这条已经不再"提醒过了"，改到的新时刻还得能再响一次
      S.fired.delete(rem.id);
      close();
      renderAll();
      toast('改到 ' + ((r && r.when) || fmtTime((r && r.reminder && r.reminder.dueAt) || '')) + '，到点会响');
    } catch (e) {
      say((e && e.message) || '没改成，换个说法试试');
    } finally {
      busy = false;
      go.disabled = false;
      go.textContent = was || '改到这儿';
    }
  };

  // 快捷片：点一下就等于"改到这儿"，不用再去够鼠标找按钮
  $$('.fo-quick [data-q]', box).forEach(b => {
    b.onclick = () => {
      const i = q('Time');
      if (i) i.value = b.dataset.q;
      submit(b.dataset.q);
    };
  });

  /*
   * 「延后 30 分钟」这一排：按这条日程自己的时间往后推。
   * 以前这里的片子写的是"半小时后"，读起来像"延后半小时"，落到哪儿却取决于现在——
   * 明晚八点的事点一下"半小时后"，就变成了今天此刻加半小时。现在走 /shift，
   * 加减的是 dueAt 本身。
   */
  $$('.fo-shift [data-shift]', box).forEach(b => {
    b.onclick = async () => {
      if (busy) return;
      busy = true;
      $$('.fo-shift button', box).forEach(x => { x.disabled = true; });
      say('');
      try {
        const r = await api('/api/reminders/' + rem.id + '/shift', {
          method: 'POST', body: { minutes: Number(b.dataset.shift) }
        });
        S.state = await api('/api/state');
        S.fired.delete(rem.id);
        close();
        renderAll();
        toast('改到 ' + ((r && r.when) || remWhenText((r && r.reminder) || {})) + '，到点会响');
      } catch (e) {
        say((e && e.message) || '没改成，换个时间试试');
        $$('.fo-shift button', box).forEach(x => { x.disabled = false; });
      } finally {
        busy = false;
      }
    };
  });

  q('Go').onclick = () => submit(null);
  q('Time').onkeydown = e => {
    if (e.key === 'Enter') { e.preventDefault(); submit(null); }
  };

  q('Del').onclick = async () => {
    const del = q('Del');
    if (busy) return;
    busy = true;
    del.disabled = true;
    del.textContent = '正在删…';
    try {
      await api('/api/reminders/' + rem.id, { method: 'DELETE' });
      S.state = await api('/api/state');
      S.fired.delete(rem.id);
      close();
      renderAll();
      toast('删掉了：' + rem.title);
    } catch (e) {
      say((e && e.message) || '没删掉');
      del.disabled = false;
      del.textContent = '确认删除';
    } finally {
      busy = false;
    }
  };
}

/**
 * 点开日程只是"看看"：不响铃、不发系统通知、不标记已提醒。
 * 看完 × / 知道了 / Esc / 点空白，随便哪种都能直接退出。
 */
function previewReminder(rem) {
  const fresh = (S.state.reminders || []).find(r => r.id === rem.id) || rem;
  if (fresh.vague) {
    // 占位日程：没有交付物、没有提醒时间，能看的只有"它占在哪"
    const close = openLayer(
      '<div class="fire preview">'
      + '<button class="fire-x" data-x="1" title="关闭">×</button>'
      + '<div class="fire-body">'
      + '<div class="f-top"><i class="hollow"></i>' + catTag(fresh) + '<span>待定 · 还没定几点</span></div>'
      + '<h1>' + esc(fresh.title) + '</h1>'
      + '<div class="f-when">占位 <b>' + esc(remWhenText(fresh)) + '</b> · 只在日历上标着，不会响</div>'
      + '<p class="f-note">想好具体几点，跟我说一句（比如「' + esc(fresh.title) + ' 周三下午三点」），'
      + '我就把这一格收掉，换成带提醒的那条——在那之前它不打扰你。</p>'
      + '</div>'
      + '<div class="f-acts"><span class="f-hint">这只是看看，不会响，也不算你用掉了什么。</span>'
      + '<button class="btn ghost" id="pvEdit" type="button">改期 / 改名</button>'
      + '<button class="btn solid" data-x="1">知道了</button></div>'
      + '</div>'
    );
    $$('[data-x]', $('#fireLayer')).forEach(b => { b.onclick = close; });
    const pvEdit = $('#pvEdit');
    if (pvEdit) pvEdit.onclick = () => { close(); editReminder(fresh); };
    return;
  }
  const at = notifyAt(fresh);
  const inSpanNow = isSpanRem(fresh) && Date.now() >= new Date(fresh.dueAt).getTime()
    && Date.now() <= new Date(fresh.untilAt).getTime();
  const close = openLayer(
    '<div class="fire preview">'
    + '<button class="fire-x" data-x="1" title="关闭">×</button>'
    + '<div class="fire-body">'
    + '<div class="f-top"><i class="hollow"></i>' + catTag(fresh)
    + '<span>' + (inSpanNow ? '进行中 · 这一段还没结束' : '预览 · 还没到提醒时间') + '</span></div>'
    + '<h1>' + esc(fresh.title) + '</h1>'
    + '<div class="f-when">' + (isSpanRem(fresh) ? '一段 <b>' + esc(remWhenText(fresh)) + '</b>'
      : '事项 <b>' + esc(fmtTime(fresh.dueAt)) + '</b>')
    + (fresh.leadMinutes == null
      ? ' · 什么时候提醒你还没定，下面选一个'
      : ' · ' + esc(leadText(fresh.leadMinutes)) + '（' + esc(fmtTime(new Date(at).toISOString())) + '）')
    + '</div>'
    + deliverBody(fresh.payload)
    + '<div class="f-lead"><span class="fl-k">提前多久提醒你</span><span class="fl-opts">'
    + leadOptionsOf(fresh.dueAt).map(m => '<button class="fl-opt' + (Number(fresh.leadMinutes) === m ? ' on' : '') + '" data-m="' + m + '">' + esc(leadText(m)) + '</button>').join('')
    + '</span></div>'
    + otherPanelHtml('pv')
    + '</div>'
    + '<div class="f-acts">'
    + '<button class="btn ghost" id="pvOther" type="button" aria-expanded="false">其他</button>'
    + '<button class="btn ghost" id="pvEdit" type="button">改期 / 改名</button>'
    + '<span class="f-hint">只是看看，不会响，也不算你用掉了这次提醒。</span>'
    + '<button class="btn solid" data-x="1" id="pvOk">知道了</button></div>'
    + '</div>'
  );
  mountOther('pv', fresh, close);
  $$('[data-x]', $('#fireLayer')).forEach(b => { b.onclick = close; });
  const pvEdit2 = $('#pvEdit');
  if (pvEdit2) pvEdit2.onclick = () => { close(); editReminder(fresh); };
  $$('.fl-opt', $('#fireLayer')).forEach(b => {
    b.onclick = async () => {
      $$('.fl-opt', $('#fireLayer')).forEach(x => { x.disabled = true; });
      try {
        const next = await setLead(fresh, Number(b.dataset.m));
        toast('好，' + leadText(next.leadMinutes) + '提醒你');
        close();
        renderAll();
      } catch (e) {
        toast('没设上：' + e.message, 'bad');
        $$('.fl-opt', $('#fireLayer')).forEach(x => { x.disabled = false; });
      }
    };
  });
}

/* ───────────── 日历 / 记事簿上的「改这条」：改名 + 提前/延后 ───────────── */

/**
 * 一条日程的编辑卡：名字随便改，时间按"这条自己的时间"挪。
 *
 * 为什么要单独做个口子，而不是让人去聊天里说一句：
 *   说一句"延后一小时"落到哪儿，得靠语言解析；日历上点一下"延后 1 小时"
 *   是确定的——20:00 + 1 小时 = 21:00，不经过"现在"，也就不会再出现
 *   "改完之后跑到当前时间点"这种事（服务端 /shift 就是这个语义）。
 *
 * 名字是"在他的原文上改"：输入框里就是现在这个名字，删几个字、添几个字都行，
 * 不用整条重打一遍。
 */
function editReminder(rem) {
  const pick = () => (S.state.reminders || []).find(r => r.id === rem.id);
  let cur = pick() || rem;
  let dir = 1;
  let busy = false;

  const head = () => remWhenText(cur)
    + (cur.leadMinutes == null ? '' : ' · ' + leadText(cur.leadMinutes));
  // 只占着整天 / 只到某个期限的，按天挪才说得通；定死了钟点的才有小时、分钟
  const chipsOf = c => (c.vague || c.allDay
    ? [[1440, '1 天'], [2 * 1440, '2 天'], [3 * 1440, '3 天'], [7 * 1440, '7 天']]
    : [[15, '15 分钟'], [30, '30 分钟'], [60, '1 小时'], [180, '3 小时'], [1440, '1 天']]);

  const close = openLayer(
    '<div class="fire edit-rem">'
    + '<button class="fire-x" data-x="1" title="关闭">×</button>'
    + '<div class="fire-body">'
    + '<div class="f-top"><i class="hollow"></i>' + catTag(cur) + '<span id="edHead">' + esc(head()) + '</span></div>'
    + '<h1>改这条日程</h1>'
    + '<div class="ed-block">'
    + '<label class="fo-label" for="edTitle">名称（在原名上改就行）</label>'
    + '<input class="fo-input" id="edTitle" type="text" maxlength="40" autocomplete="off" value="' + esc(cur.title) + '">'
    + '</div>'
    + '<div class="ed-block">'
    + '<label class="fo-label">改期（按这条自己的时间挪）</label>'
    + '<div class="ed-dir">'
    + '<button type="button" data-dir="1" class="on">延后</button>'
    + '<button type="button" data-dir="-1">提前</button>'
    + '</div>'
    + '<div class="fo-quick ed-chips" id="edChips">'
    + chipsOf(cur).map(([m, label]) => '<button type="button" data-shift="' + m + '">' + label + '</button>').join('')
    + '</div>'
    + '<p class="fo-tip">点一下就直接挪这么多；挪完这里的时间会跟着变，日历上也一起变。</p>'
    + '</div>'
    + '<div class="ed-block">'
    + '<label class="fo-label" for="edWhen">或者直接说个时间</label>'
    + '<input class="fo-input" id="edWhen" type="text" maxlength="40" autocomplete="off" placeholder="明天上午十点 / 12月8号 9:00">'
    + '</div>'
    + '<p class="fo-err" id="edErr" role="alert"></p>'
    + '</div>'
    + '<div class="f-acts">'
    + '<span class="f-hint">改完立刻生效，不用再点保存那一步才落库。</span>'
    + '<button class="btn ghost" data-x="1">取消</button>'
    + '<button class="btn solid" id="edSave">保存</button>'
    + '</div>'
    + '</div>'
  );
  $$('[data-x]', $('#fireLayer')).forEach(b => { b.onclick = close; });

  const layer = $('#fireLayer');
  const q = s => $('#' + s, layer);
  const say = t => { const e = q('edErr'); if (e) e.textContent = t || ''; };
  const saveBtn = q('edSave');

  const paint = () => {
    const h = q('edHead');
    if (h) h.textContent = head();
    const box = q('edChips');
    if (box) {
      // 占位的（没定几点）只能按天挪；定死了的才有小时、分钟
      const want = chipsOf(cur).map(x => x[0]).join(',');
      if (box.dataset.v !== want) {
        box.dataset.v = want;
        box.innerHTML = chipsOf(cur).map(([m, label]) =>
          '<button type="button" data-shift="' + m + '">' + label + '</button>').join('');
        bindChips();
      }
    }
  };

  const after = async () => {
    S.state = await api('/api/state');
    S.fired.delete(rem.id);
    cur = pick() || cur;
    renderAll();
    paint();
  };

  const guard = async (fn, failText) => {
    if (busy) return;
    busy = true;
    if (saveBtn) saveBtn.disabled = true;
    say('');
    try {
      await fn();
    } catch (e) {
      say((e && e.message) || failText);
    } finally {
      busy = false;
      if (saveBtn) saveBtn.disabled = false;
    }
  };

  function bindChips() {
    $$('[data-shift]', layer).forEach(b => {
      b.onclick = () => guard(async () => {
        const mins = Number(b.dataset.shift) * dir;
        await api('/api/reminders/' + rem.id + '/shift', { method: 'POST', body: { minutes: mins } });
        await after();
        toast('改到 ' + remWhenText(cur) + ' 了');
      }, '没改成');
    });
  }

  $$('[data-dir]', layer).forEach(b => {
    b.onclick = () => {
      dir = Number(b.dataset.dir) || 1;
      $$('[data-dir]', layer).forEach(x => x.classList.toggle('on', x === b));
    };
  });
  bindChips();

  saveBtn.onclick = () => guard(async () => {
    const title = String(q('edTitle').value || '').trim();
    const when = String(q('edWhen').value || '').trim();
    if (!title) { say('名字不能空着'); return; }
    if (title === cur.title && !when) { close(); return; }
    if (title !== cur.title) {
      await api('/api/reminders/' + rem.id, { method: 'POST', body: { title } });
    }
    if (when) {
      await api('/api/reminders/' + rem.id + '/postpone', { method: 'POST', body: { text: when } });
    }
    await after();
    close();
    toast('改好了：' + (cur.title || title));
  }, '没改成');

  q('edTitle').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); saveBtn.click(); } };
  q('edWhen').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); saveBtn.click(); } };
}

function showFire(rem, attempt) {
  const p = rem.payload;
  const at = notifyAt(rem);
  const close = openLayer('<div class="fire">'
    + '<button class="fire-x" data-x="1" title="关闭">×</button>'
    + '<div class="fire-body">'
    + '<div class="f-top"><i></i>' + catTag(rem) + '<span>' + (Number(rem.leadMinutes) > 0
      ? esc(leadText(rem.leadMinutes)) + ' · 事项 ' + esc(fmtTime(rem.dueAt))
      : '到点了 · ' + esc(fmtTime(rem.dueAt))) + '</span></div>'
    + '<h1>' + esc(rem.title) + '</h1>'
    + (isSpanRem(rem) ? '<div class="f-when">这一段 <b>' + esc(remWhenText(rem)) + '</b> · 整段都算在内，中途不逐天吵</div>' : '')
    + deliverBody(p)
    + otherPanelHtml('fire', '只想晚十分钟再听一遍、又不想动日程的，用下面那个「十分钟后再提」。')
    + '</div>'
    + '<div class="f-acts">'
    + '<button class="btn ghost" id="fireOther" type="button" aria-expanded="false">其他</button>'
    + '<button class="btn solid" id="fireOk">收到，这就去</button>'
    + '<button class="btn ghost" id="fireLater">十分钟后再提我</button></div>'
    + '</div>');
  $$('[data-x]', $('#fireLayer')).forEach(b => { b.onclick = close; });
  mountOther('fire', rem, close);

  $('#fireOk').onclick = async () => {
    close();
    await api('/api/reminders/' + rem.id, { method: 'POST', body: { done: true } }).catch(() => { });
    S.state = await api('/api/state').catch(() => S.state);
    renderAll();
  };
  $('#fireLater').onclick = async () => {
    close();
    const d = new Date(Date.now() + 10 * 60000);
    // 顺延十分钟就该十分钟后响，别再按原来的提前量往前推
    await api('/api/reminders/' + rem.id, {
      method: 'POST',
      body: { dueAt: d.toISOString(), leadMinutes: 0, done: false, firedAt: null }
    }).catch(() => { });
    S.fired.delete(rem.id);
    S.state = await api('/api/state').catch(() => S.state);
    renderAll();
    toast('好，十分钟后再说一次');
  };

  if (!p && (attempt || 0) < 4) {
    setTimeout(async () => {
      try {
        // 用户已经把这层关掉了，就别再自己弹回来
        if ($('#fireLayer').hidden) return;
        // 他正展开「其他」在说时间：这一轮不重画，别把输入吃掉一半
        const more = $('#fireMore');
        if (more && !more.hidden) return;
        const st = await api('/api/state');
        const fresh = (st.reminders || []).find(x => x.id === rem.id);
        if (fresh && fresh.payload) { S.state = st; showFire(fresh, 4); }
        else showFire(rem, (attempt || 0) + 1);
      } catch (_) { }
    }, 3000);
  }
  if (!attempt) chime();
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification('Sherlot · ' + rem.title, {
        body: (Number(rem.leadMinutes) > 0 ? leadText(rem.leadMinutes) + '，事项在 ' + fmtTime(rem.dueAt) : '到点了。'),
        icon: '/assets/charlotte-avatar.png'
      });
    } catch (_) { }
  }
}

async function checkDue() {
  try {
    const r = await api('/api/reminders/due');
    const due = (r && r.due) || [];
    for (const rem of due) {
      if (S.fired.has(rem.id)) continue;
      S.fired.add(rem.id);
      // 提醒时刻已经过去太久（超过 12 小时），不弹窗，悄悄标记
      const at = notifyAt(rem);
      if (at != null && Date.now() - at > 12 * 3600 * 1000) {
        api('/api/reminders/' + rem.id + '/fired', { method: 'POST', body: {} }).catch(() => { });
        continue;
      }
      chime();
      let item = rem;
      if (!item.payload) {
        // 交付物还在生成，等一两秒再取
        for (let i = 0; i < 6 && !item.payload; i++) {
          await sleep(1200);
          const st = await api('/api/state');
          S.state = st;
          item = (st.reminders || []).find(x => x.id === rem.id) || item;
        }
      }
      showFire(item);
      api('/api/reminders/' + rem.id + '/fired', { method: 'POST', body: {} }).catch(() => { });
      S.state = await api('/api/state').catch(() => S.state);
      renderAll();
    }
  } catch (_) { }
}

/* ───────────── 现场勘查 ───────────── */

function collectEnv() {
  const n = navigator;
  return {
    ua: n.userAgent,
    platform: n.platform || '',
    lang: n.language || '',
    langs: (n.languages || []).join(', '),
    tz: (Intl.DateTimeFormat().resolvedOptions() || {}).timeZone || '',
    tzOffset: -new Date().getTimezoneOffset() / 60,
    screen: screen.width + '×' + screen.height + (devicePixelRatio > 1 ? ' @' + Math.round(devicePixelRatio * 100) / 100 + 'x' : ''),
    viewport: innerWidth + '×' + innerHeight,
    cores: n.hardwareConcurrency || null,
    touch: n.maxTouchPoints || 0,
    localTime: new Date().toString()
  };
}

async function sendEnv(manual) {
  try {
    const r = await api('/api/env', { method: 'POST', body: collectEnv() });
    S.state = r.state;
    syncEph(S.state);
    renderEph();
    S.clueMap = new Map((S.state.clues || []).map(c => [c.id, c]));
    renderAll();
    if (manual) toast(r.eph ? '旁路中：这一轮不采集现场' : '重新勘查完毕：' + (r.clues || []).length + ' 条线索');
  } catch (e) {
    if (manual) toast('勘查失败：' + e.message, 'bad');
  }
}

/* ───────────── 设置 ───────────── */

const PRESETS = [
  { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { name: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  { name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  { name: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { name: '本地 Ollama', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b' }
];

function openSettings() {
  const cfg = S.state.config;
  const layer = $('#settingsLayer');
  layer.innerHTML = '<div class="modal">'
    + '<h2>接入大模型</h2>'
    + '<p class="m-sub">填一个 OpenAI 兼容的接口，Sherlot 就会换成真正的推理引擎——对话、线索抽取、到点交付物全部由模型现场生成。<br>不填也能用：本地引擎会把该做的都做完，只是话说得没那么活。</p>'
    + '<div class="presets">' + PRESETS.map((p, i) => '<button data-preset="' + i + '">' + p.name + '</button>').join('') + '</div>'
    + '<div class="field"><label>Base URL</label><input id="cfgBase" value="' + esc(cfg.baseUrl || '') + '" placeholder="https://api.deepseek.com/v1"></div>'
    + '<div class="field"><label>模型名</label><input id="cfgModel" value="' + esc(cfg.model || '') + '" placeholder="deepseek-chat"></div>'
    + '<div class="field"><label>API Key</label><input id="cfgKey" type="password" placeholder="' + (cfg.apiKeySet ? '已配置（留空则不修改）' : 'sk-...') + '">'
    + '<div class="tip">Key 只写在本机 data/state.json，不会上传任何地方。也可以改用环境变量 SHERLOT_API_KEY 启动。</div></div>'
    + '<div class="field"><label>搜索后端</label><select id="cfgSearch">'
    + ['auto', 'ddg', 'tavily', 'bing'].map(v => '<option value="' + v + '"' + ((cfg.searchProvider || 'auto') === v ? ' selected' : '') + '>'
      + ({ auto: '自动（有 Key 用 Key，没有走 DuckDuckGo）', ddg: 'DuckDuckGo（免 Key）', tavily: 'Tavily（需 Key）', bing: 'Bing API（需 Key）' })[v]
      + '</option>').join('')
    + '</select></div>'
    + '<div class="field"><label>搜索 Key</label><input id="cfgSearchKey" type="password" placeholder="' + (cfg.searchKeySet ? cfg.searchKeyMasked + '（留空则不修改）' : '可留空：默认用 DuckDuckGo') + '">'
    + '<div class="tip">联网是常开的：只要这一句的答案在外面（政策、价格、分数线、天气、新闻、型号…），它自己就去查，不用你说"搜一下"。<br>点名的站（B站、微博、知乎、贴吧、小红书、抖音、GitHub）会进站里搜，不用你写 site:。<br>这里只选通用搜索走哪个引擎。查不到就说查不到，不编。</div></div>'
    + '<div class="field"><label>语音转写（可选）</label>'
    + '<div class="tip" id="cfgAsrNote" style="margin:-2px 0 7px">' + esc(cfg.asrNote || '') + '</div>'
    + '<input id="cfgAsrBase" value="' + esc(cfg.asrBaseUrl || '') + '" placeholder="https://api.openai.com/v1（留空＝借上面的地址）">'
    + '<input id="cfgAsrModel" value="' + esc(cfg.asrModel || '') + '" placeholder="whisper-1" style="margin-top:6px">'
    + '<input id="cfgAsrKey" type="password" style="margin-top:6px" placeholder="' + (cfg.asrKeySet ? cfg.asrKeyMasked + '（留空则不修改）' : 'sk-…（留空＝借上面的 Key）') + '">'
    + '<div class="tip">不填也能说话：Edge / Chrome 自带语音识别，边说边出字。'
    + '填了才有"录音转文字"这条后路——浏览器识别连不上它的语音服务时，录音会直接交给这里，不用你重说一遍。'
    + '只支持 OpenAI 形状的 <code>/audio/transcriptions</code>（whisper-1、硅基流动、Groq、通义等）。</div></div>'
    + '<div class="field"><label>看图模型（可选）</label>'
    + '<div class="tip" id="cfgVisionNote" style="margin:-2px 0 7px">' + esc((cfg.vision && cfg.vision.text) || '') + '</div>'
    + '<input id="cfgVisionBase" value="' + esc((cfg.vision && cfg.vision.baseUrl) || '') + '" placeholder="https://open.bigmodel.cn/api/paas/v4（留空＝借上面的地址）">'
    + '<input id="cfgVisionModel" value="' + esc((cfg.vision && cfg.vision.model) || '') + '" placeholder="glm-4v-flash / qwen-vl-plus / gpt-4o" style="margin-top:6px">'
    + '<input id="cfgVisionKey" type="password" style="margin-top:6px" placeholder="'
    + ((cfg.vision && cfg.vision.keySet) ? esc(cfg.vision.keyMasked) + '（留空则不修改）' : 'sk-…（留空＝借上面的 Key）') + '">'
    + '<div class="tip">主模型看不见图时（deepseek 全系都不看图），先把图交给这个模型转成文字，再交给主模型回答。'
    + '模型名必填；地址和 Key 留空就借上面那条连接。<br>'
    + '也可以干脆把上面的模型换成能看图的（glm-4v-flash、qwen-vl-plus、gpt-4o），那样图是原样发过去的，读得最准。</div></div>'
    + '<div class="field"><label>本机 Office</label><div class="office-row" id="cfgOffice">正在查…</div>'
    + '<div class="tip">文件是原生 OOXML 直接生成的，装没装 Office 都能做出来。'
    + '打开时：Windows 交给 Word / Excel / PowerPoint，macOS 与 Linux 交给系统默认程序。'
    + '文件都落在 <code>data/docs</code>，可以随时删。</div></div>'
    + '<div class="field"><label>做过的东西</label><div class="doclist" id="cfgDocs">还没有。</div></div>'
    + '<div class="field"><label>档案备份</label>'
    + '<div class="bkrow"><button class="btn ghost" id="cfgBackup">导出 data/ 备份</button>'
    + '<label class="bkchk"><input type="checkbox" id="cfgBackupAll">连附件一起</label></div>'
    + '<div class="tip" id="cfgBackupNote">正在数…</div>'
    + '<div class="tip">打包成一个 zip 存到你手里：线索、消息、日程、各助手档案、按天留底。'
    + 'Key 会被抹成空串，所以这个包能直接发给评委；解压覆盖回 <code>data/</code> 就是恢复（之后重填一次 Key）。</div></div>'
    + '<div class="field"><label>它能动手做的事</label><div class="toolchips" id="cfgTools">正在读…</div></div>'
    + '<div class="m-acts"><button class="btn solid" id="cfgSave">保存</button>'
    + '<button class="btn ghost" id="cfgTest">测试连接</button>'
    + '<button class="btn ghost" id="cfgClose">关闭</button>'
    + '<button class="btn danger" id="cfgQuit" hidden>退出程序</button>'
    + '<span class="result" id="cfgResult"></span></div>'
    + '</div>';
  layer.hidden = false;

  api('/api/office').then(r => {
    const box = $('#cfgOffice');
    if (!box) return;
    box.innerHTML = (r.kinds || []).map(k =>
      '<span class="ochip' + (k.ok ? ' ok' : '') + '"><i>' + esc(k.icon) + '</i>' + esc(k.label)
      + (k.ok ? '' : (r.mode === 'system' ? ' · 系统默认' : ' · 没找到')) + '</span>').join('')
      + (r.note ? '<div class="tip" style="margin-top:8px">' + esc(r.note) + '</div>' : '');
    const list = $('#cfgDocs');
    if (list) {
      list.innerHTML = (r.docs || []).length
        ? r.docs.slice(0, 6).map(d => '<div class="dlrow" data-id="' + esc(d.id) + '">'
          + '<b>' + esc(d.name) + '</b><span>' + esc(d.label) + '</span></div>').join('')
        : '还没有。跟它说「把这份做成 Word」试试。';
      $$('.dlrow', list).forEach(row => {
        row.onclick = async () => {
          try {
            await api('/api/office/open', { method: 'POST', body: { id: row.dataset.id } });
            toast('打开了');
          } catch (e) { toast('打不开：' + e.message, 'bad'); }
        };
      });
    }
  }).catch(() => {
    const box = $('#cfgOffice');
    if (box) box.textContent = '查不到 Office 状态';
  });

  api('/api/tools').then(r => {
    const box = $('#cfgTools');
    if (!box) return;
    box.innerHTML = (r.tools || []).map(t => '<span class="tchip" title="' + esc(t.desc) + '">' + esc(t.label) + '</span>').join('')
      + (r.system ? '<div class="tip" style="margin-top:8px">' + esc(r.system) + '</div>' : '');
  }).catch(() => {
    const box = $('#cfgTools');
    if (box) box.textContent = '读不到工具清单';
  });

  /*
   * 一键导出：先问一下服务端"这次要装几个文件、多少 KB"，
   * 让人在按下去之前就知道会得到什么；真按下去了再整包取回来。
   * 不用 window.location 直接跳：那样错了也看不见，只会静悄悄停在原地。
   */
  const bkNote = $('#cfgBackupNote');
  const bkAll = $('#cfgBackupAll');
  const bkBtn = $('#cfgBackup');
  const bkInfo = () => {
    if (!bkNote) return;
    const q = (bkAll && bkAll.checked) ? '?files=1' : '';
    api('/api/backup/info' + q).then(r => {
      const kb = Math.max(1, Math.round(r.bytes / 1024));
      bkNote.textContent = r.files + ' 个文件 · 打包前 ' + kb + ' KB · '
        + r.counts.clues + ' 条线索'
        + (r.counts.cluesAll > r.counts.clues ? '（另 ' + (r.counts.cluesAll - r.counts.clues) + ' 条已改口）' : '')
        + ' / ' + r.counts.messages + ' 条消息 / ' + r.counts.reminders + ' 条日程'
        + ((r.skipped || []).length ? '（另有 ' + r.skipped.length + ' 项没带）' : '');
    }).catch(e => { bkNote.textContent = '数不出来：' + e.message; });
  };
  bkInfo();
  if (bkAll) bkAll.onchange = bkInfo;
  if (bkBtn) bkBtn.onclick = async () => {
    const was = bkBtn.textContent;
    bkBtn.disabled = true;
    bkBtn.textContent = '正在打包…';
    try {
      const r = await fetch('/api/backup' + ((bkAll && bkAll.checked) ? '?files=1' : ''), { credentials: 'same-origin' });
      if (!r.ok) throw new Error(r.status === 401 ? '要先过口令' : 'HTTP ' + r.status);
      const blob = await r.blob();
      const m = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') || '');
      const name = (m && m[1]) || 'sherlot-data.zip';
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = href;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 5000);
      toast('已导出 ' + name + '（' + Math.max(1, Math.round(blob.size / 1024)) + ' KB）');
    } catch (e) {
      toast('导不出来：' + e.message, 'bad');
    }
    bkBtn.disabled = false;
    bkBtn.textContent = was;
  };

  $$('[data-preset]', layer).forEach(b => {
    b.onclick = () => {
      const p = PRESETS[Number(b.dataset.preset)];
      $('#cfgBase').value = p.baseUrl;
      $('#cfgModel').value = p.model;
      $('#cfgKey').focus();
    };
  });
  $('#cfgClose').onclick = () => { layer.hidden = true; };
  layer.onclick = e => { if (e.target === layer) layer.hidden = true; };

  /*
   * 退出程序：做成应用之后没有黑窗口可按 Ctrl+C，得有一个体面的出口。
   * 只在这台机器上显示——局域网里别人也能连进来，不能让他一按就把服务关了。
   */
  const quitBtn = $('#cfgQuit');
  if (quitBtn) {
    api('/api/health').then(h => { if (h && h.local) quitBtn.hidden = false; }).catch(() => { });
    quitBtn.onclick = async () => {
      if (!window.confirm('关掉 Sherlot？档案已经存好了，下次双击图标再打开。')) return;
      quitBtn.disabled = true;
      quitBtn.textContent = '正在关闭…';
      // 服务会先回一句再退，所以这个请求本身可能是"断在半路"的，不当失败处理
      await api('/api/quit', { method: 'POST', body: {} }).catch(() => { });
      layer.hidden = true;
      document.body.innerHTML = '<div class="bye"><b>Sherlot 已经关掉了</b>'
        + '<span>这个窗口可以关掉；下次双击图标再打开，档案都还在。</span></div>';
    };
  }
  $('#cfgSave').onclick = async () => {
    const body = {
      baseUrl: $('#cfgBase').value.trim(),
      model: $('#cfgModel').value.trim(),
      searchProvider: $('#cfgSearch').value,
      asrBaseUrl: $('#cfgAsrBase').value.trim(),
      asrModel: $('#cfgAsrModel').value.trim(),
      // 看图模型：只传"填了什么"，Key 留空＝不改
      vision: {
        baseUrl: ($('#cfgVisionBase') ? $('#cfgVisionBase').value.trim() : ''),
        model: ($('#cfgVisionModel') ? $('#cfgVisionModel').value.trim() : '')
      }
    };
    const k = $('#cfgKey').value.trim();
    if (k) body.apiKey = k;
    const vk = ($('#cfgVisionKey') ? $('#cfgVisionKey').value.trim() : '');
    if (vk) body.vision.key = vk;
    const sk = $('#cfgSearchKey').value.trim();
    if (sk) body.searchKey = sk;
    const ak = $('#cfgAsrKey').value.trim();
    if (ak) body.asrKey = ak;
    await api('/api/config', { method: 'POST', body });
    const st = await api('/api/state');
    S.state = st;
    renderBadges();
    const note = $('#cfgAsrNote');
    if (note) note.textContent = (st.config && st.config.asrNote) || '';
    const vnote = $('#cfgVisionNote');
    if (vnote) vnote.textContent = (st.config && st.config.vision && st.config.vision.text) || '';
    $('#cfgResult').className = 'result ok';
    $('#cfgResult').textContent = st.config.engine === 'llm' ? '已切换到大模型引擎' : '已保存（还没有可用 Key）';
    toast(st.config.asrReady ? '设置已保存，语音可以走转写了' : '设置已保存');
  };
  $('#cfgTest').onclick = async () => {
    const el = $('#cfgResult');
    el.className = 'result';
    el.textContent = '正在握手…';
    const body = { baseUrl: $('#cfgBase').value.trim(), model: $('#cfgModel').value.trim() };
    const k = $('#cfgKey').value.trim();
    if (k) body.apiKey = k;
    await api('/api/config', { method: 'POST', body }).catch(() => { });
    const r = await api('/api/config/test', { method: 'POST', body: {} }).catch(e => ({ ok: false, message: e.message }));
    el.className = 'result ' + (r.ok ? 'ok' : 'bad');
    el.textContent = r.message;
    if (r.ok) { S.state = await api('/api/state'); renderBadges(); }
  };
}

/* ───────────── 外观 ───────────── */

function themeById(id) {
  const list = (S.state && S.state.themes) || [];
  return list.find(t => t.id === id) || null;
}

/**
 * 写一组变量到 <style id="themeVars">，顺手缓存到 localStorage。
 * 缓存是给 index.html 头里那段脚本用的：刷新时先铺上，不会闪一下默认色。
 */
function writeVars(vars, key) {
  let el = document.getElementById('themeVars');
  if (!el) {
    el = document.createElement('style');
    el.id = 'themeVars';
    document.head.appendChild(el);
  }
  const css = Object.keys(vars).map(k => k + ':' + vars[k]).join(';');
  el.textContent = ':root{' + css + '}';
  if (key) { try { localStorage.setItem(key, css); } catch (_) { } }
  return css;
}

/**
 * 换主题 = 换一组 CSS 变量。
 * 版式一个像素都不动，所以不用重绘 DOM，只替换 <style id="themeVars">；
 * 顺手把变量写进 localStorage，下次刷新由 index.html 头里那段脚本先铺上，
 * 不会先闪一下默认的青再跳成藕粉。
 */
function applyTheme(id) {
  const t = themeById(id) || themeById('default');
  if (!t) return;
  const same = S.theme === t.id && document.getElementById('themeVars');
  S.theme = t.id;
  document.documentElement.setAttribute('data-theme', t.id);
  if (same) return;
  writeVars(t.vars, 'sherlot.themeVars');
  try { localStorage.setItem('sherlot.theme', t.id); } catch (_) { }
}

/* ── 自己的照片当背景 ── */

/** 当前壁纸（服务端发的：url / hex / lum / vars） */
function wallNow() {
  return (S.state && S.state.ui && S.state.ui.wall) || null;
}

/**
 * 套上/撤掉壁纸。
 * 壁纸不是第三套主题：它在选中的色卡之上再盖一层"图推出来的变量"，
 * 撤掉时把色卡那套重新写回去——所以照片和色卡永远只有一套在生效。
 */
function applyWall(wall) {
  const root = document.documentElement;
  if (!wall || !wall.url || !wall.vars) {
    root.removeAttribute('data-wall');
    root.style.removeProperty('--wall-url');
    try {
      localStorage.removeItem('sherlot.wall');
      localStorage.removeItem('sherlot.wallVars');
    } catch (_) { }
    const t = themeById(S.theme) || themeById('default');
    if (t) writeVars(t.vars, 'sherlot.themeVars');
    return;
  }
  root.setAttribute('data-wall', 'on');
  root.style.setProperty('--wall-url', 'url("' + wall.url + '")');
  writeVars(wall.vars, 'sherlot.wallVars');
  try { localStorage.setItem('sherlot.wall', wall.url.replace(/["\\]/g, '')); } catch (_) { }
}

/** 照片卡片：缩略图、按钮、主色说明 */
function renderWall() {
  const thumb = $('#wallThumb');
  if (!thumb) return;
  const w = wallNow();
  thumb.classList.toggle('has', !!w);
  thumb.style.backgroundImage = w ? 'url("' + w.url + '")' : '';
  const clr = $('#wallClear');
  if (clr) clr.hidden = !w;
  const note = $('#wallNote');
  if (note) {
    note.hidden = !w;
    note.innerHTML = w
      ? '<i class="wall-dot" style="--dot:' + esc(w.hex) + '"></i>'
        + '现在用的是照片的主色 <b>' + esc(w.hex) + '</b>，平均亮度 ' + Math.round((w.lum || 0) * 100) + '%。'
        + '左右两栏是玻璃；点上面任意一张色卡，照片背景就会收起来。'
      : '';
  }
  const pick = $('#wallPick');
  if (pick) pick.textContent = w ? '换一张照片' : '选一张照片';
  // 有照片时，色卡上的"正在用"就容易让人误会：明说的是照片在生效，色卡只是备着
  const hint = $('#lookWallHint');
  if (hint) hint.hidden = !w;
}

/**
 * 把裁好的画面缩到 64 像素宽，取一份 RGB 样本交给服务器。
 * 主色怎么挑是服务器的事（lib/theme.paletteFrom）——那边只有一份实现，
 * 这边只负责"照片长什么样"，不负责"它是什么颜色"。
 */
function sampleOf(canvas) {
  const W = 64, H = Math.max(1, Math.round(W * canvas.height / canvas.width));
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.drawImage(canvas, 0, 0, W, H);
  const px = g.getImageData(0, 0, W, H).data;
  const out = new Uint8Array(W * H * 3);
  for (let i = 0, j = 0; i < px.length; i += 4, j += 3) {
    out[j] = px[i]; out[j + 1] = px[i + 1]; out[j + 2] = px[i + 2];
  }
  let bin = '';
  for (let i = 0; i < out.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, out.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

/* ── 裁剪：拖动、滚轮缩放、按整屏比例出图 ── */

const CROP = { img: null, iw: 0, ih: 0, fw: 0, fh: 0, base: 1, zoom: 1, ox: 0, oy: 0, drag: null, url: '' };

function openCrop(file) {
  if (!file) return;
  if (!/^image\//.test(file.type)) return toast('这个文件不是图片', 'bad');
  if (file.size > 24 * 1024 * 1024) return toast('照片太大了，换一张 24MB 以内的', 'bad');
  const img = $('#cropImg');
  if (!img) return;
  if (CROP.url) { try { URL.revokeObjectURL(CROP.url); } catch (_) { } }
  const url = URL.createObjectURL(file);
  CROP.url = url;
  const go = () => {
    CROP.img = img;
    CROP.iw = img.naturalWidth || img.width;
    CROP.ih = img.naturalHeight || img.height;
    if (!CROP.iw || !CROP.ih) return toast('这张图读不出来', 'bad');
    // 按当前窗口比例裁：铺满整屏时正好，不会被 cover 再截一刀
    const ar = Math.min(2.4, Math.max(0.55, window.innerWidth / Math.max(1, window.innerHeight)));
    const stage = $('#cropStage');
    if (stage) stage.style.setProperty('--crop-ar', ar.toFixed(4));
    $('#cropLayer').hidden = false;
    layoutCrop(true);
    const z = $('#cropZoom');
    if (z) z.value = '100';
    setTimeout(() => $('#cropOk') && $('#cropOk').focus(), 30);
  };
  img.onload = go;
  img.onerror = () => toast('这张图读不出来', 'bad');
  img.src = url;
}

function layoutCrop(reset) {
  const stage = $('#cropStage');
  if (!stage || !CROP.img) return;
  CROP.fw = stage.clientWidth;
  CROP.fh = stage.clientHeight;
  if (!CROP.fw || !CROP.fh) return;
  CROP.base = Math.max(CROP.fw / CROP.iw, CROP.fh / CROP.ih);
  if (reset) { CROP.zoom = 1; CROP.ox = 0; CROP.oy = 0; }
  paintCrop();
}

/** 把 zoom / 位移落到 img 的 left/top/width/height 上；顺便夹住边界，别拖出一片黑 */
function paintCrop() {
  const el = $('#cropImg');
  if (!el || !CROP.img) return;
  const w = CROP.iw * CROP.base * CROP.zoom;
  const h = CROP.ih * CROP.base * CROP.zoom;
  const mx = Math.max(0, (w - CROP.fw) / 2);
  const my = Math.max(0, (h - CROP.fh) / 2);
  CROP.ox = Math.min(mx, Math.max(-mx, CROP.ox));
  CROP.oy = Math.min(my, Math.max(-my, CROP.oy));
  el.style.width = w + 'px';
  el.style.height = h + 'px';
  el.style.left = ((CROP.fw - w) / 2 + CROP.ox) + 'px';
  el.style.top = ((CROP.fh - h) / 2 + CROP.oy) + 'px';
  const sz = $('#cropSize');
  if (sz) {
    const outH = Math.max(1, Math.round(1920 * CROP.fh / Math.max(1, CROP.fw)));
    sz.textContent = '原图 ' + CROP.iw + '×' + CROP.ih + ' → 出图 1920×' + outH;
  }
}

/** 以鼠标那一点为锚点缩放：滚轮推近时，指着的那块不会跑 */
function zoomCropAt(clientX, clientY, factor) {
  const stage = $('#cropStage');
  if (!stage || !CROP.img) return;
  const r = stage.getBoundingClientRect();
  const cx = clientX - r.left - CROP.fw / 2;
  const cy = clientY - r.top - CROP.fh / 2;
  const before = CROP.zoom;
  const next = Math.min(3.2, Math.max(1, before * factor));
  if (Math.abs(next - before) < 1e-4) return;
  const k = next / before;
  CROP.ox = cx - (cx - CROP.ox) * k;
  CROP.oy = cy - (cy - CROP.oy) * k;
  CROP.zoom = next;
  paintCrop();
  const z = $('#cropZoom');
  if (z) z.value = String(Math.round(next * 100));
}

function closeCrop(keepUrl) {
  const layer = $('#cropLayer');
  if (layer) layer.hidden = true;
  CROP.drag = null;
  CROP.img = null;
  if (!keepUrl && CROP.url) {
    try { URL.revokeObjectURL(CROP.url); } catch (_) { }
    CROP.url = '';
  }
  const stage = $('#cropStage');
  if (stage) stage.classList.remove('is-drag');
}

/** 裁出来 → 算主色 → 交给服务器落盘 → 立刻套上 */
async function commitCrop() {
  if (!CROP.img) return;
  const btn = $('#cropOk');
  const label = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '处理中…'; }
  try {
    const scale = CROP.base * CROP.zoom;
    const outW = 1920;
    const outH = Math.max(1, Math.round(outW * CROP.fh / Math.max(1, CROP.fw)));
    const cv = document.createElement('canvas');
    cv.width = outW; cv.height = outH;
    const g = cv.getContext('2d');
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    const sx = ((CROP.iw * scale - CROP.fw) / 2 - CROP.ox) / scale;
    const sy = ((CROP.ih * scale - CROP.fh) / 2 - CROP.oy) / scale;
    g.drawImage(CROP.img, sx, sy, CROP.fw / scale, CROP.fh / scale, 0, 0, outW, outH);

    const data = cv.toDataURL('image/jpeg', 0.86);
    const sample = sampleOf(cv);
    const r = await api('/api/ui/wallpaper', { method: 'POST', body: { data, sample } });
    if (S.state) S.state.ui = r.ui;
    applyWall(r.ui.wall);
    renderWall();
    closeCrop();
    const hex = r.ui.wall ? r.ui.wall.hex : '';
    toast('背景换好了' + (hex ? '，主色 ' + hex : ''));
  } catch (e) {
    toast('没存上：' + e.message, 'bad');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = label || '就用这张'; }
  }
}

async function clearWall() {
  try {
    const r = await api('/api/ui/wallpaper', { method: 'DELETE' });
    if (S.state) S.state.ui = r.ui;
    applyWall(null);
    renderWall();
    toast('回到默认背景了');
  } catch (e) {
    toast('没撤掉：' + e.message, 'bad');
  }
}

function bindWall() {
  const pick = $('#wallPick');
  const file = $('#wallFile');
  if (pick && file) {
    pick.onclick = () => file.click();
    file.onchange = () => {
      const f = file.files && file.files[0];
      file.value = '';        // 同一张图再选一次也要能触发 change
      openCrop(f);
    };
  }
  const clr = $('#wallClear');
  if (clr) clr.onclick = clearWall;

  const stage = $('#cropStage');
  if (stage) {
    stage.addEventListener('pointerdown', e => {
      if (!CROP.img) return;
      stage.setPointerCapture(e.pointerId);
      CROP.drag = { x: e.clientX, y: e.clientY, ox: CROP.ox, oy: CROP.oy };
      stage.classList.add('is-drag');
    });
    stage.addEventListener('pointermove', e => {
      if (!CROP.drag) return;
      CROP.ox = CROP.drag.ox + (e.clientX - CROP.drag.x);
      CROP.oy = CROP.drag.oy + (e.clientY - CROP.drag.y);
      paintCrop();
    });
    const end = () => { CROP.drag = null; stage.classList.remove('is-drag'); };
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', end);
    stage.addEventListener('wheel', e => {
      if (!CROP.img) return;
      e.preventDefault();
      zoomCropAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0016));
    }, { passive: false });
  }
  const zoom = $('#cropZoom');
  if (zoom) {
    zoom.oninput = () => {
      if (!CROP.img) return;
      const next = Math.min(3.2, Math.max(1, Number(zoom.value) / 100));
      CROP.zoom = next;
      paintCrop();
    };
  }
  const ok = $('#cropOk');
  if (ok) ok.onclick = commitCrop;
  const c1 = $('#cropCancel');
  const c2 = $('#cropCancel2');
  if (c1) c1.onclick = () => closeCrop();
  if (c2) c2.onclick = () => closeCrop();
  const layer = $('#cropLayer');
  if (layer) {
    layer.addEventListener('mousedown', e => { if (e.target === layer) closeCrop(); });
  }
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && layer && !layer.hidden) closeCrop();
  });
  // 窗口尺寸变了，框的比例和可用空间都变了：重算一次，别把照片裁歪
  window.addEventListener('resize', () => {
    if (!layer || layer.hidden || !CROP.img) return;
    const ar = Math.min(2.4, Math.max(0.55, window.innerWidth / Math.max(1, window.innerHeight)));
    const st = $('#cropStage');
    if (st) st.style.setProperty('--crop-ar', ar.toFixed(4));
    layoutCrop(false);
  });
}

function renderAppearance() {
  const box = $('#lookGrid');
  if (!box) return;
  const list = (S.state && S.state.themes) || [];
  const cur = S.theme || (S.state && S.state.ui && S.state.ui.theme) || 'default';
  box.innerHTML = list.map(t => {
    const on = t.id === cur;
    return '<button type="button" class="look-card' + (on ? ' is-on' : '') + '"'
      + ' data-theme="' + esc(t.id) + '" aria-pressed="' + on + '"'
      + ' aria-label="' + esc(t.name) + '（' + esc(t.hex) + '）">'
      + '<span class="look-swatch" style="--sw1:' + esc(t.vars['--accent'])
      + ';--sw2:' + esc(t.vars['--accent-2']) + ';--sw3:' + esc(t.vars['--panel-2']) + '"></span>'
      + '<b class="look-name">' + esc(t.name)
      + (on ? '<span class="look-on">正在用</span>' : '') + '</b>'
      + '<span class="look-hex">' + esc(t.hex) + '</span>'
      + '<span class="look-note">' + esc(t.note || '') + '</span>'
      + '</button>';
  }).join('');
  $$('#lookGrid .look-card').forEach(b => {
    b.onclick = () => pickTheme(b.dataset.theme);
  });
  renderWall();
}

/** 点了就立刻生效，再去落盘；存不上就退回原来的颜色，不让界面和档案对不上 */
async function pickTheme(id) {
  const before = S.theme;
  const wallBefore = wallNow();
  const hadWall = !!wallBefore;
  if (!hadWall && before === id) return;
  // 选色卡 = 我要这套颜色：照片推出来的那套让位（服务端也会把照片一起撤掉）
  if (hadWall) applyWall(null);
  applyTheme(id);
  renderAppearance();
  try {
    const r = await api('/api/ui', { method: 'POST', body: { theme: id } });
    if (S.state) {
      S.state.ui = r.ui;
      if (r.themes) S.state.themes = r.themes;
    }
    applyTheme(r.ui.theme);
    renderAppearance();
    const t = themeById(r.ui.theme);
    toast('换成「' + (t ? t.name : '默认') + '」了' + (r.droppedWall ? '，照片背景收起来了' : ''));
  } catch (e) {
    // 没存上：颜色退回原来的，照片也得退回去——不能让界面比档案少一样东西
    applyTheme(before || 'default');
    if (hadWall) {
      if (S.state) S.state.ui = Object.assign({}, S.state.ui, { wall: wallBefore });
      applyWall(wallBefore);
    }
    renderAppearance();
    toast('没换成：' + e.message, 'bad');
  }
}

/* ───────────── 绑定 ───────────── */

/**
 * 语音输入：主对话一个麦克风，工坊一个，共用同一套"识别 → 填字 → 发出去"。
 * 哪个麦克风说的就进哪边——去向由按钮自己带，不靠"工坊还开着没有"。
 */
let voiceCtl = { main: null, ws: null };

function bindVoice() {
  if (typeof VoiceIn === 'undefined') return;
  const mk = (btnSel, taSel, barSel, where) => {
    const btn = $(btnSel), ta = $(taSel), bar = $(barSel);
    if (!btn || !ta) return null;
    return VoiceIn.mount({
      btn, textarea: ta, bar,
      lang: 'zh-CN',
      canStart: () => !S.sending,
      headers: () => (S.asstId ? { 'X-Assistant': S.asstId } : {}),
      send: t => send(t, where),
      toast
    });
  };
  voiceCtl = {
    main: mk('#mic', '#input', '#vbarMain', 'chat'),
    ws: mk('#wsMic', '#wsInput', '#vbarWs', 'workshop')
  };
  // 浏览器一条语音路都走不了：别留一个按了没反应的按钮
  const caps = VoiceIn.supported();
  if (caps.hasNative === false && caps.hasRecorder === false) {
    const b = $('#mic');
    if (b) { b.classList.add('is-off'); b.title = '这个浏览器不支持语音输入'; }
  }
}

/**
 * 输入框长到内容那么高（到 150px 封顶，再长就在框内滚）。
 *
 * 两个坑，都踩过：
 * ① 元素藏在不显示的那一屏里（比如人在工坊、却在给主输入框量高），
 *    scrollH 量出来是 0，写进去就是 height:0px——回到这一屏只剩上下 padding 的
 *    一道 12px 缝，字被压在框底。所以量不出高度时不动它，把内联高度清掉，
 *    回落到 rows=1 的默认高度，等真正出现在屏幕上时再量。
 * ② 空值那一下 scrollH 各家不一样，太抠会只剩半行。给一行高度兜底。
 */
/**
 * 内容高度 → 输入框该多高：至少一行，最多 max（超了就在框内滚）。
 * 单独拎出来是为了能被测试直接读到——0（元素藏着量不出来）也得落到一行，不能是 0。
 */
function fitHeight(scrollH, one, max) {
  const cap = max || 150;
  const base = one || 1;
  return Math.max(base, Math.min(cap, scrollH || 0));
}

function growTextarea(t) {
  if (!t) return;
  if (!t.getClientRects().length) {
    t.style.height = '';
    return;
  }
  const cs = getComputedStyle(t);
  const lh = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 14) * 1.6;
  const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  const one = Math.ceil(lh + pad);
  t.style.height = 'auto';
  t.style.height = fitHeight(t.scrollHeight, one, 150) + 'px';
}

function autoGrow() {
  growTextarea($('#input'));
}

/**
 * 悄悄离开工坊（不换屏）。
 *
 * 「回到主对话」本身就是离开工坊，不用非得点那个「退出工坊」——
 * 不然上一轮的模块一直挂在那儿，下一句话就会被它接走。
 * 只清 active：三个模块的对话一条都不删，下次点进去还在。
 */
async function leaveWs() {
  if (S.wsLeaving || !(S.ws && S.ws.active)) return;
  S.wsLeaving = true;
  try {
    const j = await api('/api/workshop', { method: 'POST', body: { action: 'exit' } });
    S.state = j.state || S.state;
    syncWs(S.state);
    renderTop();
    renderBadges();
    renderEph();
  } catch (_) {
    // 退不掉也不拦着人说话：服务端已经按每一句自报的去向分开处理了
  } finally {
    S.wsLeaving = false;
  }
}

function switchView(name) {
  if (!VIEW_META[name]) name = 'chat';
  // 换屏时正在说的那句就到此为止：语音条跟着输入框一起被藏起来了，再录也看不见
  if (voiceCtl.main && voiceCtl.main.isBusy()) voiceCtl.main.cancel();
  if (voiceCtl.ws && voiceCtl.ws.isBusy()) voiceCtl.ws.cancel();
  S.view = name;
  // 工坊这一屏不收画像：右栏留着只会让人以为还在被分析
  document.body.classList.toggle('is-wsview', name === 'workshop');
  $$('#nav .nav-item').forEach(x => x.classList.toggle('is-on', x.dataset.view === name));
  $$('.view').forEach(v => v.classList.toggle('is-on', v.dataset.view === name));
  renderTop();
  renderView();
  // 换屏之后重量一次：藏起来那会儿量不出高度（会被清成默认），现在现身了得按内容补齐
  autoGrow();
  growTextarea($('#wsInput'));
  $('#rail').classList.remove('open');
  if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
  // 回到主对话＝出工坊。放在换屏之后：先把人送回去，再静悄悄把状态收掉
  if (name === 'chat' && S.ws && S.ws.active && !S.wsLeaving) leaveWs();
}

function bind() {
  $$('#nav .nav-item').forEach(b => {
    b.onclick = () => switchView(b.dataset.view);
  });

  // 主对话的输入框：永远送进主对话（第二个参数就是去向）
  $('#send').onclick = () => send($('#input').value, 'chat');
  const ephBtn = $('#ephToggle');
  if (ephBtn) ephBtn.onclick = toggleEph;

  // 工坊的输入框：和主输入框一样的用法，但发出去的话进当前模块
  const wsSendBtn = $('#wsSend');
  if (wsSendBtn) wsSendBtn.onclick = () => send($('#wsInput').value, 'workshop');
  const wsIn = $('#wsInput');
  if (wsIn) {
    wsIn.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(wsIn.value, 'workshop'); }
    });
    wsIn.addEventListener('input', () => growTextarea(wsIn));
  }
  const wsBackBtn = $('#wsBack');
  if (wsBackBtn) wsBackBtn.onclick = () => exitWs(true);
  const wsExitBtn = $('#wsExit');
  if (wsExitBtn) wsExitBtn.onclick = () => exitWs(false);
  $('#input').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send($('#input').value, 'chat'); }
  });
  $('#input').addEventListener('input', autoGrow);
  /*
   * 点框里任何一处都该是在打字，而不是"点了没反应"。
   * 外框有 9px 内边距、输入框自身还有 6px，这点空白原来点了就是白点；
   * 现在补上：落点不是按钮、不是输入框本身，就把光标放到文字末尾。
   */
  $$('.inputbox').forEach(box => {
    box.addEventListener('mousedown', e => {
      if (e.target.closest('button')) return;
      const ta = box.querySelector('textarea');
      if (!ta || e.target === ta) return;
      e.preventDefault();          // 别让浏览器把焦点丢回 body
      ta.focus();
      const n = ta.value.length;
      try { ta.setSelectionRange(n, n); } catch (_) { }
    });
  });
  $$('#quick button').forEach(b => {
    b.onclick = () => send(b.dataset.say || b.textContent, 'chat');
  });

  const asstPick = $('#asstPick');
  if (asstPick) asstPick.onclick = e => { e.stopPropagation(); toggleAsstPop(); };
  const asstClose = $('#asstClose');
  if (asstClose) asstClose.onclick = closeAsstPop;
  const asstNew = $('#asstNew');
  if (asstNew) asstNew.onclick = () => createAsst(0);
  bindWizard();
  // 点面板外面就收起
  document.addEventListener('click', e => {
    const pop = $('#asstPop');
    if (!pop || pop.hidden) return;
    if (pop.contains(e.target) || (e.target.closest && e.target.closest('#asstPick'))) return;
    closeAsstPop();
  });

  $('#openSettings').onclick = openSettings;
  bindAttach();
  bindDropFile();
  bindPasteImage();
  bindWsAttach();
  bindWsDropFile();
  bindVoice();
  bindWall();
  const rescanBtn = $('#rescan');
  if (rescanBtn) rescanBtn.onclick = () => sendEnv(true);

  // 日历：翻月 / 回今天。格子是动态渲染的，格子的点击绑在 renderCalendar 里
  const calShift = n => {
    if (!S.cal) return;
    const d = new Date(S.cal.y, S.cal.m + n, 1);
    S.cal.y = d.getFullYear();
    S.cal.m = d.getMonth();
    S.cal.pick = null;
    renderCalendar();
  };
  const calPrev = $('#calPrev');
  if (calPrev) calPrev.onclick = () => calShift(-1);
  const calNext = $('#calNext');
  if (calNext) calNext.onclick = () => calShift(1);
  const calToday = $('#calToday');
  if (calToday) {
    calToday.onclick = () => {
      const n = new Date();
      S.cal.y = n.getFullYear();
      S.cal.m = n.getMonth();
      S.cal.pick = dayKey(n);
      renderCalendar();
    };
  }

  $('#addNote').onsubmit = async e => {
    e.preventDefault();
    const form = e.currentTarget;
    if (form.dataset.saving) return;
    const title = $('#noteTitle').value.trim();
    const time = $('#noteTime').value;
    if (!title) return toast('写点要记的事', 'bad');
    const due = new Date(time);
    if (!time || !Number.isFinite(+due)) return toast('选个有效的时间', 'bad');
    const btn = form.querySelector('button[type="submit"]');
    form.dataset.saving = '1';
    if (btn) btn.disabled = true;
    try {
      const r = await api('/api/reminders', {
        method: 'POST',
        body: { title, dueAt: due.toISOString(), repeat: $('#noteRepeat').value, leadMinutes: Number($('#noteLead').value || 0) }
      });
      const rem = r?.reminder;
      if (r?.registered !== true || !rem?.id) return toast('未收到保存确认，请先检查日历。', 'bad');
      if ($('#noteTitle').value.trim() === title) $('#noteTitle').value = '';
      if ($('#noteTime').value === time) $('#noteTime').value = '';
      // 直接使用已提交的记录；不让后续刷新失败把一次成功写入说成失败。
      const list = S.state.reminders || [];
      const absorbed = new Set(r.absorbed || []);
      S.state.reminders = list.filter(x => x.id !== rem.id && !absorbed.has(x.id)).concat([rem]);
      const savedDay = new Date(rem.dueAt);
      if (rem.dueAt && Number.isFinite(+savedDay)) {
        S.cal.y = savedDay.getFullYear();
        S.cal.m = savedDay.getMonth();
        S.cal.pick = dayKey(savedDay);
      }
      renderAll();
      const when = remWhenText(rem);
      if (r.duplicate === 'skip') toast('这条已经记着了：' + when);
      else if (r.duplicate === 'update') toast('同一件事，时间已更新：' + when);
      else toast('已登记：' + when + ' · ' + leadText(rem.leadMinutes));
    } catch (err) {
      toast('日程未确认保存：' + err.message, 'bad');
    } finally {
      delete form.dataset.saving;
      if (btn) btn.disabled = false;
    }
  };

  // 默认时间设为 1 小时后
  const d = new Date(Date.now() + 3600000);
  const p = n => String(n).padStart(2, '0');
  $('#noteTime').value = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      $('#settingsLayer').hidden = true;
      $('#fireLayer').hidden = true;
      // 退出旁路这一问：Esc 等于「先不关」，别让人误以为已经走了
      if ($('#ephLayer') && !$('#ephLayer').hidden) closeEphLeave();
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'k') { e.preventDefault(); $('#input').focus(); }
  });

  window.addEventListener('resize', () => {
    renderTop();
    // 开着就跟着挪一下，别一变形就收起来
    const pop = $('#asstPop');
    if (pop && !pop.hidden) openAsstPop();
  });
}

/* ───────────── 多助手：一人一份档案 ───────────── */

const ASST_KEY = 'sherlot.asst';

/** 同一个 id 永远同一个颜色，扫一眼就知道是哪位 */
function hueOf(id) {
  let h = 0;
  const t = String(id || 's');
  for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) % 360;
  return h;
}

function asstInitial(name) {
  const t = String(name || 'S').trim();
  return (t[0] || 'S').toUpperCase();
}

function renderAsst() {
  const a = (S.state && S.state.assistant) || { id: '', name: '夏洛特' };
  const nm = $('#asstName'), face = $('#asstFace');
  if (nm) nm.textContent = a.name || '夏洛特';
  if (face) {
    face.textContent = asstInitial(a.name);
    face.style.setProperty('--h', hueOf(a.id));
  }
  const total = $('#asstTotal');
  if (total) total.textContent = ((S.state && S.state.assistants) || []).length;
  renderFace();
}

/** 左栏立绘跟着性别走；哪套图还没放，就退回默认那一张 */
function renderFace() {
  const img = document.querySelector('.portrait img');
  if (!img) return;
  const want = faceSrc('bust');
  if (img.getAttribute('data-face') === want) return;
  img.setAttribute('data-face', want);
  // 缺图时的退路：头肩图 → 同一性别的整身图 → 默认那一张。
  // data-face 保持原值，同一个会话里不再重复重试；刷新页面后会重新试一次，
  // 你那套图放进去就能自动生效。
  const full = faceSrc('full');
  img.onerror = () => {
    if (img.getAttribute('src') !== full) { img.setAttribute('src', full); return; }
    img.onerror = null;
    img.src = '/assets/charlotte.png';
  };
  img.src = want;
}

function renderAsstList() {
  const box = $('#asstList');
  if (!box) return;
  const list = (S.state && S.state.assistants) || [];
  box.innerHTML = list.map(a => {
    const c = a.counts || {};
    const bits = [];
    if (c.messages) bits.push(c.messages + ' 句对话');
    // 跟侦探档案页同一个口径：只数还作数的；改口掉的那几条单独说一句
    if (c.clues) bits.push(c.clues + ' 条线索' + (c.cluesAll > c.clues ? '（另 ' + (c.cluesAll - c.clues) + ' 条已改口）' : ''));
    const line = esc(bits.length ? bits.join(' · ') : '空白档案');
    return '<div class="ap-item' + (a.active ? ' on' : '') + '" data-id="' + esc(a.id) + '">'
      + '<span class="ap-face sm" style="--h:' + hueOf(a.id) + '">' + esc(asstInitial(a.name)) + '</span>'
      // title 兜底：万一窗口窄到折行也放不下，悬停还能看全
      + '<span class="ap-txt"><b title="' + esc(a.name) + '">' + esc(a.name) + '</b><em title="' + line + '">' + line + '</em></span>'
      + (a.builtin ? '<i class="ap-tag">默认</i>' : '')
      + '<button class="ap-ren" data-act="rename" title="改名">✎</button>'
      + (a.builtin ? '' : '<button class="ap-del" data-act="delete" title="删除">×</button>')
      + '</div>';
  }).join('');

  $$('.ap-item', box).forEach(row => {
    const id = row.dataset.id;
    row.onclick = e => {
      const act = e.target && e.target.dataset ? e.target.dataset.act : '';
      if (act === 'rename') { e.stopPropagation(); startRenameAsst(row, id); return; }
      if (act === 'delete') { e.stopPropagation(); confirmDeleteAsst(row, id); return; }
      if (id !== S.asstId) switchAsst(id);
      else closeAsstPop();
    };
  });
}

function startRenameAsst(row, id) {
  const cur = ((S.state && S.state.assistants) || []).find(a => a.id === id);
  const txt = row.querySelector('.ap-txt');
  if (!txt) return;
  txt.innerHTML = '<input class="ap-input" maxlength="20" value="' + esc(cur ? cur.name : '') + '">';
  const inp = txt.querySelector('input');
  inp.focus();
  inp.select();
  let busy = false;
  const finish = async (save) => {
    if (busy) return;
    busy = true;
    const name = inp.value.trim();
    if (!save || !name) { renderAsstList(); return; }
    try {
      await api('/api/assistants', { method: 'POST', body: { op: 'rename', id, name } });
      applyState(await api('/api/state'));
      toast('改好了');
    } catch (e) { toast('改不了：' + e.message, 'bad'); }
  };
  inp.onclick = e => e.stopPropagation();
  inp.onkeydown = e => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  };
  inp.onblur = () => finish(true);
}

function confirmDeleteAsst(row, id) {
  const who = ((S.state && S.state.assistants) || []).find(a => a.id === id);
  row.classList.add('sure');
  row.innerHTML = '<span class="ap-q">删掉「' + esc(who ? who.name : '这个助手') + '」？<em>档案会进回收站</em></span>'
    + '<button class="ap-yes">删</button><button class="ap-no">算了</button>';
  row.onclick = null;
  row.querySelector('.ap-yes').onclick = async e => {
    e.stopPropagation();
    try {
      applyState(await api('/api/assistants', { method: 'POST', body: { op: 'delete', id } }));
      toast('已删除，档案在 data/.trash 里');
    } catch (err) { toast('删不掉：' + err.message, 'bad'); }
  };
  row.querySelector('.ap-no').onclick = e => { e.stopPropagation(); renderAsstList(); };
}

/**
 * 换掉整个状态。
 * 换人就等于换了一份记忆，上一轮的临时钩子（已弹过的提醒、看过的推送、
 * 批量选中）都得清掉，否则会挂到新档案上。
 */
function applyState(j) {
  if (!j) return;
  S.state = j;
  if (j.assistant && j.assistant.id) {
    S.asstId = j.assistant.id;
    try { localStorage.setItem(ASST_KEY, S.asstId); } catch (_) { }
  }
  S.fired.clear();
  // 换助手／重新载入＝换了一段对话：翻页的位置也跟着回到最近这一页
  S.feedShown = FEED_PAGE;
  S.pushSeen.clear();
  S.liveRsn = null;
  S.lastProbe = null;
  S.envCluesReady = false;
  S.file = { batch: false, sel: new Set() };
  S.clueMap = new Map((j.clues || []).map(c => [c.id, c]));
  // 颜色先落，再画界面：不然首屏会有一瞬间是默认那套青
  applyTheme((j.ui && j.ui.theme) || 'default');
  // 背景压在颜色上面：有照片就用照片推出来的那套，没有就撤干净回到色卡
  applyWall(j.ui && j.ui.wall);
  syncEph(j);
  syncWs(j);
  const stack = $('#pushStack');
  if (stack) stack.innerHTML = '';
  renderAll();
  renderServeBox(j.serve || [], j.push || null);
  renderAsst();
  /*
   * 模型设置那个弹层里的助手列表也要跟着重画。
   * 以前它只在"打开弹层"时渲染一次：删掉一个助手之后，状态已经换了，
   * 弹层里那行还留在那儿，得先点别处、再把弹层关开一次才看得见新样子。
   */
  if ($('#asstList')) renderAsstList();
  renderEph();
}

async function switchAsst(id) {
  if (S.sending) return toast('等这一句说完再切', 'bad');
  try {
    const j = await api('/api/assistants', { method: 'POST', body: { op: 'switch', id } });
    // 换了一个助手＝换了一段对话：这边上一问不该跟过去
    nextConv();
    applyState(j);
    closeAsstPop();
    toast('现在看的是「' + ((j.assistant && j.assistant.name) || '这个助手') + '」的档案');
  } catch (e) { toast('切不过去：' + e.message, 'bad'); }
}

/* ---------------- 新建助手向导：形象 → 名字 → 称呼 → 风格 ---------------- */

const WIZ = { step: 0, gender: 'female', name: '', userName: '', style: 'concise', opts: null };
const WIZ_STEPS = [
  { t: '先挑个形象', s: '选一个形象。它只决定你看到谁在记你的事，不影响它能做什么。' },
  { t: '给它起个名字', s: '默认是「夏洛特」。想换就换，之后随时能改名。' },
  { t: '我该怎么称呼你', s: '它会用这个称呼跟你说话。留空也行，那就只叫「你」。' },
  { t: '它该怎么跟你说话', s: '选一种回复风格。风格只改说法，不改给不给东西。' }
];

async function createAsst(atStep) {
  if (S.sending) return toast('等这一句说完再建', 'bad');
  if (!WIZ.opts) {
    try { WIZ.opts = await api('/api/persona/options'); }
    catch (e) { return toast('选项读不出来：' + e.message, 'bad'); }
  }
  WIZ.step = Math.max(0, Math.min(WIZ_STEPS.length - 1, Number(atStep) || 0));
  WIZ.gender = WIZ.opts.defaultGender || 'female';
  WIZ.name = WIZ.opts.defaultName || '夏洛特';
  WIZ.userName = '';
  WIZ.style = WIZ.opts.defaultStyle || 'concise';
  closeAsstPop();
  const layer = $('#wizLayer');
  layer.hidden = false;
  // 上一次滚到哪儿了不带到这次来；弹窗居中、从第一步重新开始
  const body = $('#wizBody');
  if (body) body.scrollTop = 0;
  renderWiz();
}

function renderWiz() {
  const host = $('#wizBody');
  if (!host) return;
  const st = WIZ_STEPS[WIZ.step];
  $('#wizStep').textContent = (WIZ.step + 1) + ' / ' + WIZ_STEPS.length;
  $('#wizTitle').textContent = st.t;
  $('#wizBack').disabled = WIZ.step === 0;
  // 建档途中会把「下一步」置灰防连点；重开向导必须恢复，否则第二次进来点不动
  const nextBtn = $('#wizNext');
  nextBtn.disabled = false;
  nextBtn.textContent = WIZ.step === WIZ_STEPS.length - 1 ? '开始对话' : '下一步';

  let html = '<p class="wiz-lead">' + esc(st.s) + '</p>';

  if (WIZ.step === 0) {
    // 选形象这一步给人看整身：两张原图都是立绘，全身才看得出是谁
    const card = g => '<button type="button" class="sex-card' + (WIZ.gender === g.id ? ' on' : '') + '" data-g="' + g.id + '">'
      + '<span class="sc-img"><img src="/assets/char-' + g.id + '.png" data-alt="/assets/char-' + g.id + '-bust.png" alt="">'
      + '<span class="sc-void">形象图待上传<span>assets/char-' + g.id + '.png</span></span></span>'
      + '<span class="sc-tag">' + esc(g.label) + '</span>'
      + '<span class="sc-name">' + esc(g.hint) + '</span></button>';
    html += '<div class="wiz-sex">' + (WIZ.opts.genders || []).map(card).join('') + '</div>';
  }

  if (WIZ.step === 1) {
    html += '<input class="wiz-input" id="wizName" maxlength="20" autocomplete="off" spellcheck="false" value="' + esc(WIZ.name) + '">'
      + '<p class="wiz-tip">这个名字会出现在左栏、切换器和每条回复旁边。</p>';
  }

  if (WIZ.step === 2) {
    html += '<input class="wiz-input" id="wizUser" maxlength="20" autocomplete="off" spellcheck="false" placeholder="留空就只叫「你」" value="' + esc(WIZ.userName) + '">'
      + '<p class="wiz-tip">它不会拿这个名字去别处查你，只用来称呼。</p>';
  }

  if (WIZ.step === 3) {
    html += '<div class="wiz-styles">' + (WIZ.opts.styles || []).map(s =>
      '<button type="button" class="sty' + (WIZ.style === s.id ? ' on' : '') + '" data-s="' + s.id + '">'
      + '<span class="sty-top"><b>' + esc(s.name) + '</b><em>' + esc(s.tag) + '</em></span>'
      + '<span class="sty-desc">' + esc(s.desc) + '</span>'
      + '<span class="sty-say">' + esc(s.sample) + '</span></button>').join('') + '</div>';
  }

  host.innerHTML = html;
  // 整身图缺了就退到头肩图，两张都没有才露出占位，不留破图
  host.querySelectorAll('.sc-img img').forEach(img => {
    img.onerror = () => {
      const alt = img.dataset.alt;
      if (alt && img.getAttribute('src') !== alt) { img.setAttribute('src', alt); return; }
      img.style.display = 'none';
      img.parentNode.classList.add('empty');
    };
  });

  const focus = host.querySelector('.wiz-input');
  if (focus) { focus.focus(); if (focus.id === 'wizName') focus.select(); }
}

function saveWizStep() {
  const nm = $('#wizName'), us = $('#wizUser');
  if (nm) WIZ.name = nm.value.trim();
  if (us) WIZ.userName = us.value.trim();
}

function closeWizard() {
  const layer = $('#wizLayer');
  if (layer) layer.hidden = true;
}

async function finishWizard() {
  const btn = $('#wizNext');
  const name = (WIZ.name || '').trim() || ((WIZ.opts && WIZ.opts.defaultName) || '夏洛特');
  if (btn) { btn.disabled = true; btn.textContent = '正在建档…'; }
  try {
    const j = await api('/api/assistants', {
      method: 'POST',
      body: { op: 'create', name, gender: WIZ.gender, style: WIZ.style, userName: WIZ.userName }
    });
    closeWizard();
    nextConv();
    applyState(j);
    if (S.view !== 'chat') switchView('chat');
    // 把选中的风格说出来，用户下次听它说话时好对得上
    const sty = ((WIZ.opts && WIZ.opts.styles) || []).find(s => s.id === WIZ.style);
    toast('「' + name + '」已就位：' + (sty ? sty.name + '，' : '') + '空白档案，它还不认识你');
  } catch (e) {
    toast('建不了：' + e.message, 'bad');
    if (btn) { btn.disabled = false; btn.textContent = '开始对话'; }
  }
}

function bindWizard() {
  const layer = $('#wizLayer');
  if (!layer) return;
  const next = () => {
    saveWizStep();
    if (WIZ.step < WIZ_STEPS.length - 1) {
      WIZ.step++;
      try { renderWiz(); } catch (err) { toast('这一步渲染不出来：' + err.message, 'bad'); }
      return;
    }
    finishWizard();
  };
  // 逐个判空：某个按钮没解析出来时，别让整串绑定静默中断
  const on = (sel, fn) => { const el = $(sel); if (el) el.onclick = fn; };
  on('#wizClose', closeWizard);
  on('#wizBack', () => {
    if (WIZ.step === 0) return;
    saveWizStep();
    WIZ.step--;
    renderWiz();
  });
  on('#wizNext', next);

  // 点空白处收起；选择题点一下只换高亮，不重建整个面板
  // （重建会让两张形象图重新请求、按钮位置跳动，点"下一步"容易点空）
  layer.addEventListener('click', e => {
    if (e.target === layer) return closeWizard();
    const sex = e.target.closest('.sex-card');
    if (sex && sex.dataset.g) {
      WIZ.gender = sex.dataset.g;
      layer.querySelectorAll('.sex-card').forEach(c => c.classList.toggle('on', c.dataset.g === WIZ.gender));
      return;
    }
    const sty = e.target.closest('.sty');
    if (sty && sty.dataset.s) {
      WIZ.style = sty.dataset.s;
      layer.querySelectorAll('.sty').forEach(s => s.classList.toggle('on', s.dataset.s === WIZ.style));
    }
  });

  layer.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); closeWizard(); }
    if (e.key === 'Enter') { e.preventDefault(); next(); }
  });
}

function openAsstPop() {
  const pop = $('#asstPop'), btn = $('#asstPick');
  if (!pop || !btn) return;
  renderAsstList();
  const r = btn.getBoundingClientRect();
  // 先贴着按钮下方摊开；底下放不下就翻到上面，别让最后一个人被屏幕吃掉
  pop.hidden = false;
  pop.classList.add('on');
  const w = pop.offsetWidth || 300;
  const h = pop.offsetHeight || 0;
  const left = Math.round(Math.max(10, Math.min(r.left - 8, window.innerWidth - w - 10)));
  const below = r.bottom + 8;
  const top = (h && below + h > window.innerHeight - 8)
    ? Math.round(Math.max(10, r.top - h - 8)) : Math.round(below);
  pop.style.left = left + 'px';
  pop.style.top = top + 'px';
  btn.setAttribute('aria-expanded', 'true');
}

function closeAsstPop() {
  const pop = $('#asstPop'), btn = $('#asstPick');
  if (pop) { pop.hidden = true; pop.classList.remove('on'); }
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function toggleAsstPop() {
  const pop = $('#asstPop');
  if (!pop) return;
  if (pop.hidden) openAsstPop(); else closeAsstPop();
}

/* ───────────── 启动 ───────────── */

async function init() {
  bind();
  // 上次在用哪个助手；服务端若没有这个人，会回落到它自己的 active
  let saved = '';
  try { saved = localStorage.getItem(ASST_KEY) || ''; } catch (_) { }
  // 链接里点名了就用链接的（分享某份档案时靠这个）
  const fromUrl = new URLSearchParams(location.search).get('a');
  S.asstId = fromUrl || saved;
  try {
    S.state = await api('/api/state');
  } catch (e) {
    document.body.innerHTML = '<div style="padding:40px;font-family:sans-serif;color:#ddd">连不上 Sherlot 服务。请确认 node server.js 正在运行。<br><br>' + esc(e.message) + '</div>';
    return;
  }
  applyState(S.state);
  // 收尾回传那条常驻连接：早开一刻，上一轮没回来的推理下一轮也能补上
  openLive();
  const params = new URLSearchParams(location.search);
  const initial = location.hash.replace('#', '');
  if (VIEW_META[initial] && initial !== 'chat') switchView(initial);
  /*
   * 打开就是主对话：上一轮开着的工坊不自动续上。
   * 它落在 state.json 里，关页面/刷新都活着；不主动收掉的话，下一次从主对话
   * 说一句，就会被上一轮的模块接走。链接里明确写着 #workshop 的除外。
   */
  if (S.ws && S.ws.active && S.view !== 'workshop') leaveWs();
  // 深链：?batch=1 直接进档案的批量模式（演示和分享都用得上）
  if (params.get('batch') === '1') { S.file.batch = true; switchView('file'); }
  await sendEnv(false);
  setInterval(checkDue, 15000);
  setTimeout(checkDue, 1500);
  setInterval(renderNextNote, 30000);
  // 它会主动找你：30 秒问一次"现在有没有该说的事"
  setTimeout(pollPush, 2500);
  setInterval(pollPush, 30000);

  // 深链：?view=notes 直接落在记事簿（演示与截图用）
  const viewAt = params.get('view');
  if (viewAt && VIEW_META[viewAt]) switchView(viewAt);

  // 深链：?view=notes&day=2026-11-25 顺手把那一天在日历上点开
  const dayAt = params.get('day');
  if (dayAt && /^\d{4}-\d{2}-\d{2}$/.test(dayAt)) {
    const d0 = new Date(dayAt + 'T00:00:00');
    if (!isNaN(d0.getTime())) {
      S.cal.y = d0.getFullYear();
      S.cal.m = d0.getMonth();
      S.cal.pick = dayAt;
      if (S.view === 'notes') renderNotes();
    }
  }

  // 深链：?asst=1 直接把助手面板打开（演示用）
  if (params.get('asst') === '1') openAsstPop();

  // 深链：?wiz=1..4 直接打开新建向导的第几步（演示与截图用）
  const wizAt = parseInt(params.get('wiz'), 10);
  if (wizAt >= 1) createAsst(wizAt - 1);

  // 深链：?say=xxx 进来就问一句（方便演示 / 分享具体场景）
  const say = params.get('say');
  if (say) setTimeout(() => send(say, 'chat'), 500);
}

document.addEventListener('DOMContentLoaded', init);
})();

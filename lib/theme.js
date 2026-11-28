'use strict';
/**
 * 主题色 —— 只换色调，不动版式
 *
 * 用户给的是 8 张纯色卡（藕粉、燕麦、嫩芽、鼠尾草、薄荷、鸢尾、紫藤、藕荷）。
 * 直接把这些颜色铺到深色界面上会有两个问题：
 *   1. 深的那张（鸢尾 #666bd4）当小字用，和深蓝底对比不够，看不清；
 *   2. 只换一个强调色，背景还是原来的蓝，整体会像"贴"上去的。
 * 所以这里从色卡出发推一整套变量：强调色、副色、按钮的深色渐变、边框的淡色、
 * 背景与面板的极暗同色调。色相不动，只调明度饱和度，保证：
 *   - 文字（--accent）对底色的对比 ≥ 4.5:1
 *   - 深色按钮上的白字对比 ≥ 4.5:1
 * 默认那套是手写的原值 —— 不选主题时，界面和以前一模一样。
 */

const DEFAULT_ID = 'default';

/** 手写默认值：必须和 style.css 里原来的写法逐字一致 */
const DEFAULT_VARS = {
  '--bg-rgb': '7,10,18',
  '--bg2-rgb': '11,16,28',
  '--panel-rgb': '17,23,38',
  '--panel-2-rgb': '23,30,50',
  '--panel-3-rgb': '14,20,34',
  '--line-rgb': '124,152,255',
  '--surface': '#141a2b',
  '--surface-2': '#0c1220',
  '--bg': '#070a12',
  '--bg2': '#0b101c',
  '--panel': 'rgba(var(--panel-rgb),.78)',
  '--panel-2': 'rgba(var(--panel-2-rgb),.92)',
  '--accent': '#3ee6dd',
  '--accent-rgb': '62,230,221',
  '--accent-2': '#8b7bf7',
  '--accent-2-rgb': '139,123,247',
  '--accent-mid': '#4c6ef5',
  '--accent-mid-rgb': '76,110,245',
  '--accent-deep': '#5470f7',
  '--accent-deep-rgb': '84,112,247',
  '--accent-deep2': '#7a5cf0',
  // 淡色小字与渐变头：原来散在样式表里的那几个浅青/浅紫，收成变量
  '--accent-soft': '#9df2ec',
  '--accent-pale': '#c7f4f0',
  '--accent-pale2': '#c9f4f1',
  '--accent-paler': '#dff7f5',
  '--accent-2-pale': '#c6c9f8',
  '--accent-light': '#6ff2ea',
  '--accent-light2': '#7ef0e8'
};

/** 8 张色卡：hex 就是从图上取的像素值，不改 */
const CARDS = [
  { id: 'rose', name: '藕粉', hex: '#cbaba8', note: '灰玫瑰，暖而不甜' },
  { id: 'sand', name: '燕麦', hex: '#d2b794', note: '麦色，像旧纸' },
  { id: 'olive', name: '嫩芽', hex: '#dcd89e', note: '浅橄榄，偏黄' },
  { id: 'sage', name: '鼠尾草', hex: '#acd0ab', note: '灰绿，安静' },
  { id: 'mint', name: '薄荷', hex: '#addad5', note: '青绿，偏冷' },
  { id: 'indigo', name: '鸢尾', hex: '#666bd4', note: '蓝紫，最深的一张' },
  { id: 'purple', name: '紫藤', hex: '#a67ecc', note: '紫，带一点灰' },
  { id: 'orchid', name: '藕荷', hex: '#d89ed5', note: '粉紫，最软' }
];

/* ---------------- 颜色小工具 ---------------- */

function clamp(n, a, b) { return Math.min(b, Math.max(a, n)); }

/** #rrggbb → {r,g,b}；也接受 #rgb */
function hexToRgb(hex) {
  let s = String(hex || '').trim().replace(/^#/, '');
  if (s.length === 3) s = s.split('').map(c => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
  return {
    r: parseInt(s.slice(0, 2), 16),
    g: parseInt(s.slice(2, 4), 16),
    b: parseInt(s.slice(4, 6), 16)
  };
}

function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map(v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
}

function rgbOf(hex) {
  const c = hexToRgb(hex);
  return c ? c.r + ',' + c.g + ',' + c.b : '0,0,0';
}

/** #rrggbb → {h:0-360, s:0-100, l:0-100} */
function hexToHsl(hex) {
  const c = hexToRgb(hex);
  if (!c) return { h: 0, s: 0, l: 0 };
  const r = c.r / 255, g = c.g / 255, b = c.b / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0, s = 0;
  if (d) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: s * 100, l: l * 100 };
}

function hslToHex(h, s, l) {
  const H = ((h % 360) + 360) % 360;
  const S = clamp(s, 0, 100) / 100;
  const L = clamp(l, 0, 100) / 100;
  const c = (1 - Math.abs(2 * L - 1)) * S;
  const x = c * (1 - Math.abs(((H / 60) % 2) - 1));
  const m = L - c / 2;
  let r = 0, g = 0, b = 0;
  if (H < 60) { r = c; g = x; }
  else if (H < 120) { r = x; g = c; }
  else if (H < 180) { g = c; b = x; }
  else if (H < 240) { g = x; b = c; }
  else if (H < 300) { r = x; b = c; }
  else { r = c; b = x; }
  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

/** 相对亮度（WCAG） */
function luminance(hex) {
  const c = hexToRgb(hex);
  if (!c) return 0;
  const f = v => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
}

/** 两个颜色的对比度，1~21 */
function contrast(a, b) {
  const la = luminance(a), lb = luminance(b);
  const hi = Math.max(la, lb), lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/* ---------------- 由一张色卡推出整套变量 ---------------- */

/**
 * 在某个色相上找"白字对比刚好够"的最亮明度。
 * 对比度随明度上升而下降，所以二分找边界；找不到（不该发生）就退回 38%。
 */
function deepestFor(h, s, target) {
  let lo = 18, hi = 56;
  for (let i = 0; i < 22; i++) {
    const mid = (lo + hi) / 2;
    if (contrast('#ffffff', hslToHex(h, s, mid)) >= target) lo = mid;
    else hi = mid;
  }
  return clamp(lo, 24, 46);
}

/**
 * 只调明度和饱和度，色相一律不动 —— 选的是藕粉，界面上就还是藕粉。
 * 几个关键决定：
 *   - 强调色最低提到 68% 明度：鸢尾 #666bd4 原样做小字只有 3.9:1，提一档才够读；
 *   - 按钮是深色渐变 + 白字，所以另算一组 deep（45%）/ deep2（53%，色相偏 16°）；
 *   - 背景不是纯黑，而是同色相 4% 的极暗色，换色时整块界面跟着"变温"。
 */
function varsFrom(hex) {
  const base = hexToRgb(hex) ? String(hex).toLowerCase() : '#cbaba8';
  const { h, s, l } = hexToHsl(base);

  const accentL = Math.max(l, 68);
  const accent = hslToHex(h, s, accentL);
  const accent2 = hslToHex(h + 34, clamp(s * 0.92, 8, 60), clamp(l, 60, 72));
  // 按钮是深色渐变 + 白字：浅色卡（燕麦/嫩芽）按固定 45% 会糊成一片，
  // 所以往下找到"白字还够读"的最亮那一档，而不是拍一个数
  const deepL = deepestFor(h, clamp(s, 34, 62), 4.6);
  const deep2L = deepestFor(h + 16, clamp(s, 32, 58), 4.6);
  const deep = hslToHex(h, clamp(s, 34, 62), deepL);
  const deep2 = hslToHex(h + 16, clamp(s, 32, 58), deep2L);
  const line = hslToHex(h, 32, 72);
  const bg = hslToHex(h, 30, 4.2);
  const bg2 = hslToHex(h, 26, 6.8);
  const panel = hslToHex(h, 22, 11);
  const panel2 = hslToHex(h, 22, 16);
  const panel3 = hslToHex(h, 22, 13.5);

  return {
    // 底色也带着这张色卡的温度：同色相、4%~7% 明度，深到不影响读字
    '--bg-rgb': rgbOf(bg),
    '--bg2-rgb': rgbOf(bg2),
    '--panel-rgb': rgbOf(panel),
    '--panel-2-rgb': rgbOf(panel2),
    '--panel-3-rgb': rgbOf(panel3),
    '--line-rgb': rgbOf(line),
    '--surface': hslToHex(h, 20, 10.5),
    '--surface-2': hslToHex(h, 20, 6.5),
    '--bg': bg,
    '--bg2': bg2,
    '--panel': 'rgba(var(--panel-rgb),.78)',
    '--panel-2': 'rgba(var(--panel-2-rgb),.92)',
    '--accent': accent,
    '--accent-rgb': rgbOf(accent),
    '--accent-2': accent2,
    '--accent-2-rgb': rgbOf(accent2),
    '--accent-mid': deep,
    '--accent-mid-rgb': rgbOf(deep),
    '--accent-deep': deep,
    '--accent-deep-rgb': rgbOf(deep),
    '--accent-deep2': deep2,
    '--accent-mid': deep,
    '--accent-soft': hslToHex(h, clamp(s * 0.85, 10, 55), 88),
    '--accent-pale': hslToHex(h, clamp(s * 0.7, 8, 46), 91),
    '--accent-pale2': hslToHex(h, clamp(s * 0.7, 8, 46), 92),
    '--accent-paler': hslToHex(h, clamp(s * 0.5, 6, 34), 94),
    '--accent-2-pale': hslToHex(h + 34, clamp(s * 0.72, 8, 46), 91),
    '--accent-light': hslToHex(h, s, Math.min(94, accentL + 8)),
    '--accent-light2': hslToHex(h, s, Math.min(96, accentL + 12))
  };
}

/* ---------------- 壁纸：照片主色调推出的一整套变量 ---------------- */

/** 主色调是不是一个真能用的颜色 */
function looksLikeHex(v) {
  return /^#[0-9a-fA-F]{6}$/.test(String(v || '').trim());
}

/**
 * 一张照片 → 壁纸模式的那套变量。
 *
 * 和色卡不一样的地方：底色不再是 --bg，而是照片本身；所以这里多给四样东西：
 *   --wall-url  照片地址（由前端拼进 <body> 的 ::before）
 *   --wall-rgb  压照片用的那层暗色，取自照片主色调的最暗一档（4%~6% 明度）
 *   --wall-dim  压多狠。照片越亮压得越狠，否则白字读不清
 *   --glass-*   左右两栏那块玻璃的板子色与透明度
 * 强调色、按钮、淡色小字仍然走 varsFrom：换的是图，不是另一套设计。
 */
function wallVars(hex, lum) {
  const base = looksLikeHex(hex) ? String(hex).trim().toLowerCase() : '#3ee6dd';
  const v = varsFrom(base);
  const { h, s } = hexToHsl(base);
  const L = clamp(Number.isFinite(Number(lum)) ? Number(lum) : 0.5, 0, 1);

  // 照片平均亮度：0.1 的夜景压 .46，0.9 的雪景压 .74
  const dim = clamp(0.42 + L * 0.36, 0.42, 0.80);
  // 玻璃板子比背景亮一点点，才看得出是一块玻璃，而不是一个洞
  const glassL = clamp(8 + L * 5, 8, 13);

  return Object.assign(v, {
    '--wall-rgb': rgbOf(hslToHex(h, clamp(s, 18, 58), 5)),
    '--wall-dim': dim.toFixed(2),
    '--glass-rgb': rgbOf(hslToHex(h, clamp(s, 16, 52), glassL)),
    // 玻璃得留出"能看见后面的照片"的余地：太实就成了另一块黑板
    '--glass-a': clamp(0.44 + L * 0.08, 0.44, 0.52).toFixed(2)
  });
}

/** 壁纸档案的脏值清洗：地址、主色、亮度、时间，一个不对就整条不认 */
function normalizeWall(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const at = Number(raw.at);
  const lum = Number(raw.lum);
  if (!looksLikeHex(raw.hex)) return null;
  if (!Number.isFinite(at) || at <= 0) return null;
  return {
    hex: String(raw.hex).toLowerCase(),
    lum: Number.isFinite(lum) ? clamp(lum, 0, 1) : 0.5,
    at: Math.round(at)
  };
}

/** 0~255 的 rgb → hsl（paletteFrom 内部用，和 hexToHsl 是同一套公式） */
function rgbToHslRaw(r, g, b) {
  const R = r / 255, G = g / 255, B = b / 255;
  const max = Math.max(R, G, B), min = Math.min(R, G, B);
  const l = (max + min) / 2, d = max - min;
  let h = 0, s = 0;
  if (d) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === R) h = ((G - B) / d) % 6;
    else if (max === G) h = (B - R) / d + 2;
    else h = (R - G) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: s * 100, l: l * 100 };
}

/**
 * 从一张缩到 64 像素宽的样本里挑主色。
 *
 * 只让"有颜色"的像素投票：太黑、太白、太灰的只算亮度，不参与选色——
 * 一张夜空照片如果连黑色的天也算进去，主色就永远是黑的。
 * 按饱和度给色相分 24 个桶，取最旺的一桶，连左右邻居一起平均：
 * 一条纯色的裙子不会被拆成两个桶，最后跳一个平均值出来。
 * 灰照片（没有任何像素过饱和度线）老实给平均色，不硬编一个颜色。
 *
 * @param {Buffer|Uint8Array} bytes 连续的 RGB 三元组
 * @returns {{hex:string, lum:number}} lum 是 0~1 的平均亮度
 */
function paletteFrom(bytes) {
  const buf = bytes || [];
  const total = Math.floor(buf.length / 3);
  if (!total) return { hex: '#7d8ba3', lum: 0.5 };

  const bins = new Array(24).fill(0);
  const acc = new Array(24).fill(null);
  let lum = 0, ar = 0, ag = 0, ab = 0;

  for (let i = 0; i < total; i++) {
    const r = buf[i * 3], g = buf[i * 3 + 1], b = buf[i * 3 + 2];
    lum += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    ar += r; ag += g; ab += b;
    const hsl = rgbToHslRaw(r, g, b);
    if (hsl.l < 12 || hsl.l > 92 || hsl.s < 12) continue;
    const k = Math.floor(hsl.h / 15) % 24;
    const w = (hsl.s / 100) * (1 - Math.abs(hsl.l - 55) / 70);
    if (w <= 0) continue;
    if (!acc[k]) acc[k] = { r: 0, g: 0, b: 0, w: 0 };
    acc[k].r += r * w; acc[k].g += g * w; acc[k].b += b * w; acc[k].w += w;
    bins[k] += w;
  }

  let best = -1, top = 0;
  for (let k = 0; k < 24; k++) if (bins[k] > top) { top = bins[k]; best = k; }

  let hex;
  if (best >= 0) {
    const pick = { r: 0, g: 0, b: 0, w: 0 };
    [best, (best + 23) % 24, (best + 1) % 24].forEach(k => {
      const a = acc[k];
      if (!a) return;
      pick.r += a.r; pick.g += a.g; pick.b += a.b; pick.w += a.w;
    });
    hex = rgbToHex(pick.r / pick.w, pick.g / pick.w, pick.b / pick.w);
  } else {
    hex = rgbToHex(ar / total, ag / total, ab / total);
  }

  return { hex, lum: Math.round((lum / total) * 1000) / 1000 };
}

/** 全部主题（默认排第一） */
const THEMES = [{ id: DEFAULT_ID, name: '默认', hex: '#3ee6dd', note: '原来那套青', vars: DEFAULT_VARS }]
  .concat(CARDS.map(c => ({ id: c.id, name: c.name, hex: c.hex, note: c.note, vars: varsFrom(c.hex) })));

const IDS = THEMES.map(t => t.id);
const BY_ID = new Map(THEMES.map(t => [t.id, t]));

/** 认不出的 id 一律回默认：档案里存了脏值也不能把界面弄坏 */
function normalize(id) {
  const key = String(id || '').trim().toLowerCase();
  return BY_ID.has(key) ? key : DEFAULT_ID;
}

function get(id) {
  return BY_ID.get(normalize(id)) || THEMES[0];
}

function varsOf(id) {
  return Object.assign({}, get(id).vars);
}

/** 给 <style> 用的一行（前端缓存到 localStorage，刷新时先落地，免得闪一下默认色） */
function cssTextOf(id) {
  const v = varsOf(id);
  return Object.keys(v).map(k => k + ':' + v[k]).join(';');
}

/** 给前端挑色卡用：不带 vars，省点体积 */
function list() {
  return THEMES.map(t => ({ id: t.id, name: t.name, hex: t.hex, note: t.note }));
}

module.exports = {
  DEFAULT_ID, DEFAULT_VARS, THEMES, IDS, normalize, get, varsOf, cssTextOf, list,
  hexToRgb, hexToHsl, hslToHex, rgbOf, luminance, contrast, varsFrom,
  wallVars, normalizeWall, paletteFrom
};

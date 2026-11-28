'use strict';
/**
 * 外观自测（主题色）
 *
 * 规则只有三条：
 *   1. 换的只是颜色——版式不动，默认那套必须和原来的 CSS 逐字一致；
 *   2. 八张色卡是用户给的像素值，色相不许改；只允许为了让字读得清而调明度；
 *   3. 选完要留得住：落盘、重启、换助手都还在；脏值回落默认，不把界面弄坏。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CSS = fs.readFileSync(path.join(ROOT, 'public', 'css', 'style.css'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'js', 'app.js'), 'utf8');
const SERVER = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const theme = require('../lib/theme');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

/** 把 :root 里那一段变量读出来 */
function cssRootVars() {
  const block = (CSS.match(/:root\{([\s\S]*?)\n\}/) || [])[1] || '';
  const out = {};
  block.replace(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g, (_, k, v) => { out[k] = v.trim(); });
  return out;
}

console.log('\n① 八张色卡');
const want = {
  rose: '#cbaba8', sand: '#d2b794', olive: '#dcd89e', sage: '#acd0ab',
  mint: '#addad5', indigo: '#666bd4', purple: '#a67ecc', orchid: '#d89ed5'
};
const cards = theme.list().filter(t => t.id !== 'default');
eq('可选主题一共 9 套（8 张卡 + 默认）', theme.THEMES.length, 9);
eq('色卡数量', cards.length, 8);
for (const id of Object.keys(want)) {
  const t = theme.get(id);
  eq('「' + t.name + '」的色值', t.hex, want[id]);
}
eq('默认排在最前', theme.THEMES[0].id, 'default');

console.log('\n② 默认那套必须原样');
const root = cssRootVars();
let same = 0, diff = [];
for (const k of Object.keys(theme.DEFAULT_VARS)) {
  if (root[k] === theme.DEFAULT_VARS[k]) same++;
  else diff.push([k, root[k], theme.DEFAULT_VARS[k]]);
}
ok('CSS :root 与默认变量逐字一致', diff.length === 0, diff);
eq('默认的强调色就是原来那个青', theme.get('default').hex, '#3ee6dd');

console.log('\n③ 每套都要读得清');
for (const t of theme.THEMES) {
  const v = t.vars;
  const cText = theme.contrast(v['--accent'], v['--bg2']);
  // 默认那套是原设计，白字 4.17：不改它，其余必须 ≥ 4.5
  const cBtn = theme.contrast('#ffffff', v['--accent-deep']);
  if (t.id === 'default') {
    ok('默认：强调色对底 4.5 以上（' + cText.toFixed(2) + '）', cText >= 4.5);
    ok('默认：按钮白字保持原值 4.17，不动', Math.abs(cBtn - 4.17) < 0.05, cBtn.toFixed(2));
  } else {
    ok(t.name + '：强调色对底 ' + cText.toFixed(2), cText >= 4.5);
    ok(t.name + '：按钮白字 ' + cBtn.toFixed(2), cBtn >= 4.5);
    ok(t.name + '：渐变另一端白字 ' + theme.contrast('#ffffff', v['--accent-deep2']).toFixed(2),
      theme.contrast('#ffffff', v['--accent-deep2']) >= 4.5);
  }
}

console.log('\n④ 色相不许跑偏');
for (const t of theme.THEMES.filter(x => x.id !== 'default')) {
  const base = theme.hexToHsl(t.hex);
  const got = theme.hexToHsl(t.vars['--accent']);
  const raw = Math.abs(got.h - base.h);
  const d = Math.min(raw, 360 - raw);
  ok(t.name + '：色相保持 ' + base.h.toFixed(0) + '°（偏 ' + d.toFixed(1) + '°）', d <= 2.5);
}

console.log('\n⑤ 变量齐全，前端拿来就能用');
const cssKeys = Object.keys(theme.DEFAULT_VARS);
for (const t of theme.THEMES) {
  const missing = cssKeys.filter(k => !(k in t.vars));
  ok(t.name + '：不缺变量', missing.length === 0, missing);
  ok(t.name + '：cssText 带强调色', theme.cssTextOf(t.id).includes('--accent:' + t.vars['--accent']));
}
eq('不改色相的兜底写法仍能落回默认', theme.normalize(''), 'default');
eq('大写也认', theme.normalize(' ROSE '), 'rose');
eq('脏值不认', theme.normalize('../../etc/passwd'), 'default');
ok('每个 hex 都能转成 rgb 三元组', theme.THEMES.every(t => /^\d+,\d+,\d+$/.test(t.vars['--accent-rgb'])));

console.log('\n⑥ 选完留得住');
const DIR = path.join(os.tmpdir(), 'sherlot-theme-' + process.pid);
fs.rmSync(DIR, { recursive: true, force: true });
process.env.SHERLOT_DATA = DIR;
delete require.cache[require.resolve('../lib/store')];
const store = require('../lib/store');
eq('初始是默认', store.themeOf(), 'default');
eq('换成鼠尾草', store.setTheme('sage'), 'sage');
const onDisk = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8'));
eq('写进了 config.json 的 ui', (onDisk.ui || {}).theme, 'sage');
ok('没混进模型配置', !('ui' in store.get().config));
eq('脏值回落', store.setTheme('rainbow'), 'default');
ok('state 里带着当前主题与全部色卡',
  store.publicState().ui.theme === 'default' && store.publicState().themes.length === 9);
fs.rmSync(DIR, { recursive: true, force: true });
ok('接口存在且只收白名单', /p === '\/api\/ui'/.test(SERVER) && /store\.setTheme\(body\.theme\)/.test(SERVER));

console.log('\n⑦ 不闪、不残留旧色');
ok('头部先铺主题变量再加载脚本',
  HTML.indexOf('sherlot.themeVars') > -1 && HTML.indexOf('sherlot.themeVars') < HTML.indexOf('/js/app.js'));
ok('有 <style id="themeVars"> 承载运行时换色', APP.includes("getElementById('themeVars')"));
ok('换色写了缓存，刷新不闪',
  APP.includes("localStorage.setItem(key, css)") && APP.includes("writeVars(t.vars, 'sherlot.themeVars')"));
ok('外观页存在', HTML.includes('data-view="appearance"') && HTML.includes('id="lookGrid"'));
ok('有 8+1 张卡片的位置', /look-grid/.test(CSS) && /\.look-card/.test(CSS));
ok('视图标题登记了', APP.includes("appearance: { eye: 'APPEARANCE'"));
ok('切换视图会渲染色卡', /S\.view === 'appearance'\) renderAppearance\(\)/.test(APP));
ok('首屏按档案里的主题上色', /applyTheme\(\(j\.ui && j\.ui\.theme\)/.test(APP));
const hard = ['rgba(62,230,221', 'rgba(139,123,247', 'rgba(76,110,245', 'rgba(124,152,255'];
ok('样式表里没有漏网的硬编码强调色', hard.every(x => !CSS.includes(x)),
  hard.filter(x => CSS.includes(x)));
ok('按钮渐变走变量', CSS.includes('linear-gradient(180deg,var(--accent-deep),var(--accent-deep2))'));

console.log('\n' + (fail ? '✗ ' + fail + ' 项失败，' : '') + '✓ ' + pass + ' 项通过' + (fail ? '（共 ' + (pass + fail) + '）' : ''));
process.exit(fail ? 1 : 0);

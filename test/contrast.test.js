'use strict';
/**
 * 可读性自测（对比度）
 *
 * 起因：三级文字里的「弱化」一档一直被当成"次要信息"，压得太狠——
 * --muted 原来在面板上只有 4.5:1，10px 的小字（统计数字、标签、说明）读起来发虚。
 * 这里把三档文字对每种底色、每套主题各算一遍，卡住下限，免得以后又悄悄改淡：
 *   1. 正文 ≥ 15:1，次级 ≥ 8.8:1，弱化 ≥ 5.5:1（小字按 AA 的 4.5 再留一档余量）；
 *   2. 九套色卡各自的底色/面板色都要过线，不是只有默认那套好看；
 *   3. 小字必须吃变量，不许再散一堆 rgba(122,134,161,.7) 的硬编码；
 *   4. 壁纸模式下文字压在照片上：玻璃垫薄墨、提示行更亮；
 *   5. 矮屏别把按钮切掉。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CSS = fs.readFileSync(path.join(ROOT, 'public', 'css', 'style.css'), 'utf8');
const theme = require('../lib/theme');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function near(label, got, min, fmt) {
  ok(label + '（' + got.toFixed(fmt || 2) + '）', got >= min, { got, min });
}

/** :root 里那一段变量 */
function cssRootVars() {
  const block = (CSS.match(/:root\{([\s\S]*?)\n\}/) || [])[1] || '';
  const out = {};
  block.replace(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g, (_, k, v) => { out[k] = v.trim(); });
  return out;
}

const V = cssRootVars();
const triple = s => String(s).split(',').map(Number);
const alphaOf = s => Number((String(s).match(/,\.?\d+\)$/) || ['', '1'])[0].replace(/[,)]/g, '')) || 1;

/** 半透明面板压在底色上之后，实际是什么颜色 */
function over(panelVars, panelKey, underHex) {
  const top = triple(panelVars[panelKey + '-rgb']);
  const a = alphaOf(panelVars[panelKey]);
  const u = theme.hexToRgb(underHex);
  const mix = [top[0], top[1], top[2]].map((v, i) => Math.round(v * a + [u.r, u.g, u.b][i] * (1 - a)));
  return '#' + mix.map(v => v.toString(16).padStart(2, '0')).join('');
}

console.log('\n① 三级文字对默认底色');
const P1 = over(V, '--panel', V['--bg']);
const P2 = over(V, '--panel-2', V['--bg']);
near('正文 --ink 对底色', theme.contrast(V['--ink'], V['--bg']), 15);
near('次级 --ink-2 对底色', theme.contrast(V['--ink-2'], V['--bg']), 10);
near('弱化 --muted 对底色', theme.contrast(V['--muted'], V['--bg']), 7.9);
near('弱化 --muted 对面板（.78）', theme.contrast(V['--muted'], P1), 6.8);
near('弱化 --muted 对实面板（.92）', theme.contrast(V['--muted'], P2), 5.5);
near('次级 --ink-2 对实面板', theme.contrast(V['--ink-2'], P2), 8.8);
ok('三档之间确实拉开了档次',
  theme.contrast(V['--ink'], P2) > theme.contrast(V['--ink-2'], P2)
  && theme.contrast(V['--ink-2'], P2) > theme.contrast(V['--muted'], P2) * 1.4);

console.log('\n② 九套主题逐一套算（面板色各不相同）');
let worst = { id: '', c: 99 };
for (const id of theme.IDS) {
  const v = theme.varsOf(id);
  const bg = v['--bg'];
  const p2 = over(v, '--panel-2', bg);
  const cm = theme.contrast(V['--muted'], p2);
  const ci = theme.contrast(V['--ink-2'], p2);
  if (cm < worst.c) worst = { id, c: cm };
  ok('「' + id + '」弱化字对面板 ' + cm.toFixed(2) + '，次级 ' + ci.toFixed(2), cm >= 5.5 && ci >= 8.8);
}
ok('最暗的一套也没掉到 5.5 以下（' + worst.id + ' ' + worst.c.toFixed(2) + '）', worst.c >= 5.5);

console.log('\n③ 语义色提亮后仍然"看得出意思"');
near('琥珀（待定）对底色', theme.contrast(V['--amber'], V['--bg']), 7);
near('玫红（警示）对底色', theme.contrast(V['--rose'], V['--bg']), 5.5);
ok('玫红仍明显低于正文：警示不等于"更亮"',
  theme.contrast(V['--rose'], V['--bg']) < theme.contrast(V['--ink'], V['--bg']) * 0.75);

console.log('\n④ 小字统一吃变量，不许再硬编码淡灰');
ok('样式表里没有残留的旧弱化色 rgba(122,134,161',
  !CSS.includes('rgba(122,134,161'), (CSS.match(/rgba\(122,134,161[^)]*\)/g) || []).slice(0, 3));
ok('也没有 #7a86a1 / #b3bed6 这种写死的旧值',
  !CSS.includes('#7a86a1') && !CSS.includes('#b3bed6'));
[['输入框下的提示', '.input-hint'],
 ['旁路提示', '.eph-hint'],
 ['右栏引用', '.clue .c-quote'],
 ['档案里的依据', '.fclue .ev'],
 ['设置项说明', '.field .tip'],
 ['左栏引文', '.mini-quote']].forEach(([name, sel]) => {
  const re = new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{[^}]*color:var\\(--muted\\)');
  ok(name + '用 --muted', re.test(CSS));
});
ok('占位符也用变量（不再单独调一档淡）', /::placeholder\{color:var\(--muted\)/.test(CSS));

console.log('\n⑤ 壁纸模式下字压在照片上');
ok('提示行在照片上更亮（.82）', /html\[data-wall="on"\] \.input-hint\{color:rgba\(238,243,255,\.82\)/.test(CSS));
ok('玻璃底下垫了一层薄墨，亮照片也压得住字',
  /html\[data-wall="on"\] \.side,[\s\S]{0,700}rgba\(4,6,12,\.12\)/.test(CSS));
ok('玻璃里的面板比原来实（.52 → .66）', /html\[data-wall="on"\] \.panel\{background:rgba\(var\(--panel-rgb\),\.66\)/.test(CSS));
ok('中间那列的同色纱也加厚了（.48/.30）',
  /html\[data-wall="on"\] \.main\{background:linear-gradient\(180deg,rgba\(var\(--wall-rgb\),\.48\)/.test(CSS));
ok('照片上的快捷句更实（.62）', /html\[data-wall="on"\] \.quick button\{[\s\S]{0,80}rgba\(var\(--wall-rgb\),\.62\)/.test(CSS));

console.log('\n⑥ 骨架：格子和面板要看得见');
ok('日历格子有了底（.042，原来 .015）', /\.cal-cell\{[\s\S]{0,260}background:rgba\(255,255,255,\.042\)/.test(CSS));
ok('日期数字用正文色', /\.cal-d\{[\s\S]{0,160}color:var\(--ink\)/.test(CSS));
ok('整块日历是磨砂的，不是浮在照片上', /\.cal\{[\s\S]{0,320}backdrop-filter:blur\(12px\)/.test(CSS));
ok('面板有顶边高光，边界不糊成一片',
  /\.panel\{[\s\S]{0,300}inset 0 1px 0 rgba\(255,255,255,\.055\)/.test(CSS));
ok('描边比原来实（--line .17 / --line-2 .32）',
  V['--line'].includes('.17') && V['--line-2'].includes('.32'));
ok('噪点压低一档，别磨字（.2）', /\.grain\{[\s\S]{0,120}opacity:\.2;/.test(CSS));

console.log('\n⑦ 矮屏别把按钮切掉');
ok('左栏可以滚，不是直接裁掉', /@media \(min-width:901px\)\{\s*\.side\{overflow-y:auto/.test(CSS));
ok('940px 以下先收紧留白', /@media \(min-width:901px\) and \(max-height:940px\)\{[\s\S]{0,200}\.side\{padding:14px/.test(CSS));
ok('820px 以下头像缩一号、装饰引文让位',
  /@media \(min-width:901px\) and \(max-height:820px\)\{[\s\S]{0,500}\.portrait[^{]*\{width:100px/.test(CSS)
  && /@media \(min-width:901px\) and \(max-height:820px\)\{[\s\S]{0,600}\.mini-quote[^{]*\{display:none\}/.test(CSS));

console.log('\n' + (fail ? '✗ ' + fail + ' 项失败，' : '') + '✓ ' + pass + ' 项通过' + (fail ? '（共 ' + (pass + fail) + '）' : ''));
process.exit(fail ? 1 : 0);

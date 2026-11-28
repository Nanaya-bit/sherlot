'use strict';
/**
 * 外观自测（自己的照片当背景）
 *
 * 这个功能只加了三件事，测的也是这三件：
 *   1. 挑主色：一张照片是什么颜色，由服务器从缩略样本里算，前端只递样本——
 *      只留一份实现，换张图不会串色；纯黑的天不能把夜空算成黑的。
 *   2. 推变量：强调色跟着照片走，亮图压得深、暗图压得浅，白字在任何图上都读得清。
 *   3. 留得住、撤得掉：落盘到 wallpaper.jpg + config.json；选色卡就把照片收起来，
 *      撤掉之后回到原来那张色卡，一个变量都不剩。
 */
const fs = require('fs');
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
/** 造一份样本：[[r,g,b], 份数] */
function sample(pairs) {
  const b = [];
  for (const [c, n] of pairs) for (let i = 0; i < n; i++) b.push(c[0], c[1], c[2]);
  return Buffer.from(b);
}
const hueOf = hex => theme.hexToHsl(hex).h;
const hueNear = (a, b, tol) => {
  const raw = Math.abs(a - b);
  return Math.min(raw, 360 - raw) <= tol;
};

console.log('\n① 主色怎么挑');
const red = theme.paletteFrom(sample([[[220, 40, 40], 200]]));
ok('一片红就是红（' + red.hex + '，色相 ' + hueOf(red.hex).toFixed(0) + '°）',
  hueNear(hueOf(red.hex), 0, 8));
const sky = theme.paletteFrom(sample([[[6, 8, 20], 500], [[240, 150, 60], 120]]));
ok('夜空里挑出的是那盏灯，不是黑天（' + sky.hex + '）',
  hueNear(hueOf(sky.hex), 32, 12) && theme.hexToHsl(sky.hex).s > 40);
const green = theme.paletteFrom(sample([[[40, 160, 80], 300], [[250, 250, 250], 60]]));
ok('草地压过白云（' + green.hex + '）', hueNear(hueOf(green.hex), 140, 14));
const gray = theme.paletteFrom(sample([[[128, 128, 128], 100]]));
ok('一张灰照片就老实给灰，不硬编颜色（' + gray.hex + '）',
  theme.hexToHsl(gray.hex).s < 6 && gray.hex === '#808080');
const empty = theme.paletteFrom(Buffer.alloc(0));
ok('样本是空的也不炸，给一个中性兜底（' + empty.hex + '）',
  /^#[0-9a-f]{6}$/.test(empty.hex) && empty.lum >= 0 && empty.lum <= 1);
ok('主色永远是合法的 6 位 hex',
  [red, sky, green, gray, empty].every(p => /^#[0-9a-f]{6}$/.test(p.hex)));
const dark = theme.paletteFrom(sample([[[20, 20, 24], 100]]));
const bright = theme.paletteFrom(sample([[[235, 235, 240], 100]]));
ok('亮度是量出来的：暗图 ' + dark.lum + ' < 亮图 ' + bright.lum, dark.lum < bright.lum);
ok('亮度落在 0~1', dark.lum >= 0 && bright.lum <= 1);

console.log('\n② 由主色推出整套变量');
const v = theme.wallVars('#c8553d', 0.62);
const missing = Object.keys(theme.DEFAULT_VARS).filter(k => !(k in v));
ok('色卡那套变量一个不缺', missing.length === 0, missing);
ok('多了四样壁纸专用的', ['--wall-rgb', '--wall-dim', '--glass-rgb', '--glass-a'].every(k => k in v));
ok('强调色对底 4.5 以上（' + theme.contrast(v['--accent'], v['--bg2']).toFixed(2) + '）',
  theme.contrast(v['--accent'], v['--bg2']) >= 4.5);
ok('按钮白字 4.5 以上（' + theme.contrast('#ffffff', v['--accent-deep']).toFixed(2) + '）',
  theme.contrast('#ffffff', v['--accent-deep']) >= 4.5);
ok('色相跟着照片走（照片 ' + hueOf('#c8553d').toFixed(0) + '° / 强调色 ' + hueOf(v['--accent']).toFixed(0) + '°）',
  hueNear(hueOf(v['--accent']), hueOf('#c8553d'), 2.5));
const dimDark = Number(theme.wallVars('#c8553d', 0.08)['--wall-dim']);
const dimBright = Number(theme.wallVars('#c8553d', 0.92)['--wall-dim']);
ok('照片越亮压得越狠（' + dimDark + ' → ' + dimBright + '）', dimBright > dimDark + 0.2);
ok('压暗在 0.42~0.80 之间', dimDark >= 0.42 && dimBright <= 0.80);
ok('压暗是个能进 calc 的数', /^0\.\d{2}$/.test(v['--wall-dim']));
const ga = Number(v['--glass-a']);
ok('玻璃透明度在 .44~.52（' + ga + '）：留出看得见照片的余地', ga >= 0.44 && ga <= 0.52);
ok('玻璃板子有 rgb 三元组', /^\d+,\d+,\d+$/.test(v['--glass-rgb']));
const bad = theme.wallVars('nope', NaN);
ok('脏主色不炸，退回默认那套', /^#[0-9a-f]{6}$/.test(bad['--accent']) && bad['--wall-dim']);
ok('每个壁纸变量都能直接拼进 CSS', Object.keys(v).every(k => /^--[\w-]+$/.test(k) && typeof v[k] === 'string'));

console.log('\n③ 留得住、撤得掉');
const DIR = path.join(ROOT, '.tmp-wall-' + process.pid);
fs.rmSync(DIR, { recursive: true, force: true });
process.env.SHERLOT_DATA = DIR;
delete require.cache[require.resolve('../lib/store')];
const store = require('../lib/store');
const JPEG = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 0x4A, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xFF, 0xD9]);
eq('一开始没有背景', store.wallOf(), null);
const wall = store.setWall(JPEG, '#3366cc', 0.35);
ok('图片落在 wallpaper.jpg', fs.existsSync(path.join(DIR, 'wallpaper.jpg')));
eq('主色记下来了', wall.hex, '#3366cc');
eq('亮度记下来了', wall.lum, 0.35);
ok('地址带版本号，换图换地址', /^\/api\/ui\/wallpaper\?v=\d+$/.test(wall.url));
ok('变量一起给前端，省一次请求', wall.vars && wall.vars['--accent'] && wall.css.includes('--accent:'));
const cfg = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8'));
ok('config.json 里单开 ui.wall 存着', cfg.ui && cfg.ui.wall && cfg.ui.wall.hex === '#3366cc');
ok('没混进模型配置', !('ui' in store.get().config));
ok('state 里带着它', store.publicState().ui.wall && store.publicState().ui.wall.url === wall.url);
eq('换主题：主题归主题', store.setTheme('sage'), 'sage');
ok('换主题不把背景弄丢', !!store.wallOf());
ok('两个字段各存各的',
  JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8')).ui.theme === 'sage');
fs.rmSync(path.join(DIR, 'wallpaper.jpg'), { force: true });
eq('图片被人删了就当没设过（不黑屏）', store.wallOf(), null);
eq('state 里也不给地址了', store.publicState().ui.wall, null);
store.setWall(JPEG, '#8b5cf6', 0.5);
store.clearWall();
eq('撤掉之后文件没了', fs.existsSync(path.join(DIR, 'wallpaper.jpg')), false);
eq('记录也清了', JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8')).ui.wall, null);
eq('主题还是刚才那张卡', store.themeOf(), 'sage');
// store 里有一个 150ms 的落盘节流器：先拆掉它，否则删完目录它又把 state.json 写回来
store.dispose();
fs.rmSync(DIR, { recursive: true, force: true });

console.log('\n④ 服务端接线');
ok('三个方法都在 /api/ui/wallpaper 上',
  /p === '\/api\/ui\/wallpaper'/.test(SERVER)
  && /req\.method === 'GET'/.test(SERVER)
  && /req\.method === 'POST'/.test(SERVER)
  && /req\.method === 'DELETE'/.test(SERVER));
ok('只收 JPEG：核文件头', SERVER.includes('buf[0] !== 0xFF') && SERVER.includes("'只收 JPEG 图片'"));
ok('上限写死 8MB', SERVER.includes('8 * 1024 * 1024'));
ok('主色由服务器算，不信前端递的数', SERVER.includes('theme.paletteFrom(sample)') && !SERVER.includes('body.hex'));
ok('样本不对就明白说重来', SERVER.includes('sample.length % 3') && SERVER.includes('照片读不出来'));
ok('选色卡会把照片一起收起来', SERVER.includes('if (dropped) store.clearWall()') && SERVER.includes('droppedWall'));
ok('版本对得上才敢长缓存', SERVER.includes("'public, max-age=31536000, immutable'") && SERVER.includes('String(u.searchParams.get(\'v\')'));
ok('地址不在白名单外露：只从 store 拿文件', SERVER.includes('store.wallFile()') && !/path\s*\+\s*body\./.test(SERVER));

console.log('\n⑤ 前端接线');
ok('外观页有照片卡片', HTML.includes('id="wallCard"') && HTML.includes('id="wallThumb"'));
ok('有选图入口（真 input，不是假按钮）',
  HTML.includes('id="wallFile"') && HTML.includes('type="file"') && HTML.includes('accept="image/*"'));
ok('有恢复默认背景的按钮', HTML.includes('id="wallClear"'));
ok('有裁剪层：舞台 / 图 / 缩放 / 确认',
  ['cropLayer', 'cropStage', 'cropImg', 'cropZoom', 'cropOk', 'cropCancel'].every(id => HTML.includes('id="' + id + '"')));
ok('刷新不闪：头里先铺壁纸变量再加载脚本',
  HTML.indexOf('sherlot.wallVars') > -1 && HTML.indexOf('sherlot.wallVars') < HTML.indexOf('/js/app.js'));
ok('头里还先把照片地址塞进 --wall-url', HTML.includes("setProperty('--wall-url'") && HTML.includes('data-wall'));
ok('首屏把壁纸套上（applyTheme 之后）',
  APP.indexOf('applyWall(j.ui && j.ui.wall)') > APP.indexOf("applyTheme((j.ui && j.ui.theme)"));
ok('有套上/撤掉两个方向的实现',
  APP.includes('function applyWall(') && APP.includes("removeAttribute('data-wall')"));
ok('撤掉壁纸会把色卡那套写回去', APP.includes('writeVars(t.vars, \'sherlot.themeVars\')'));
ok('拖、滚轮、滑杆三种手法都在',
  APP.includes("addEventListener('pointerdown'") && APP.includes("addEventListener('wheel'") && APP.includes('zoomCropAt'));
ok('以鼠标那点为锚缩放（不是永远缩放中心）', APP.includes('CROP.ox = cx - (cx - CROP.ox) * k'));
ok('出图按整屏比例：1920 宽', APP.includes('const outW = 1920'));
ok('前端只递样本，不自己判颜色', APP.includes('function sampleOf(') && !APP.includes('function paletteOf('));
ok('选色卡时照片让位', APP.includes('if (hadWall) applyWall(null)') && APP.includes('照片背景收起来了'));
ok('按钮都绑上了', APP.includes('function bindWall(') && APP.includes('bindWall();'));

console.log('\n⑥ 样子：玻璃 + 照片');
ok('照片铺在最底下一层（::before）', /html\[data-wall="on"\] body::before/.test(CSS));
ok('压暗与染色在照片上面（::after）', /html\[data-wall="on"\] body::after/.test(CSS));
ok('左右两栏是玻璃：背景模糊 + 提饱和',
  /html\[data-wall="on"\] \.side,[\s\S]{0,700}backdrop-filter:blur\(/.test(CSS)
  && CSS.includes('backdrop-filter:blur(26px) saturate(165%)'));
ok('玻璃底下垫一层薄墨，亮处照片也压得住字',
  /html\[data-wall="on"\] \.side,[\s\S]{0,700}linear-gradient\(180deg,rgba\(4,6,12,\.12\)/.test(CSS));
ok('玻璃有上缘高光与斜掠反光',
  CSS.includes('inset 0 1.5px 0 rgba(255,255,255,.32)') && /\.rail::after\{/.test(CSS));
ok('中间那列盖一层同色薄纱，白字不跟亮处打架',
  /html\[data-wall="on"\] \.main\{background:linear-gradient/.test(CSS));
ok('玻璃板子浮起来一点，但列宽没动',
  /html\[data-wall="on"\] \.side\{margin:12px 0 12px 12px;border-radius:20px/.test(CSS)
  && !/html\[data-wall="on"\] \.shell\{grid-template-columns/.test(CSS));
ok('手机上不浮起来（那一栏变成顶栏了）', /@media \(max-width:900px\)\{[\s\S]{0,200}html\[data-wall="on"\] \.side\{border-radius:0 0 16px 16px/.test(CSS));
ok('裁剪框用整屏比例，不是死写 16:9', CSS.includes('aspect-ratio:var(--crop-ar,1.7778)'));
ok('框的比例由 JS 按窗口算', APP.includes("style.setProperty('--crop-ar'"));
ok('主色说明有个色点，不是纯文字', HTML.includes('id="wallNote"') && CSS.includes('.wall-dot'));

console.log('\n' + (fail ? '✗ ' + fail + ' 项失败，' : '') + '✓ ' + pass + ' 项通过' + (fail ? '（共 ' + (pass + fail) + '）' : ''));
process.exit(fail ? 1 : 0);

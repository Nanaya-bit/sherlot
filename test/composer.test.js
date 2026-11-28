/*
 * 输入框自测（23 项）
 *
 * 线上出现过的那次：在工坊里发一句，主输入框被写成 height:0px ——
 * 因为那一刻它藏在不显示的屏里，scrollHeight 量出来是 0。
 * 回到对话只剩上下 padding 的一道缝，字压在框底，点框上半截也没反应。
 *
 * 这里不架 DOM，只做两件事：
 * ① 把 app.js 里那个纯函数 fitHeight 抠出来 eval，验它不会返回 0；
 * ② 看结构：量高度前必须先判断可不可见、换屏后要重量、点框里空白要能聚焦。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'public', 'js', 'app.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); }
}
function eq(name, a, b) { ok(name + '（' + JSON.stringify(a) + '）', a === b, '期望 ' + JSON.stringify(b)); }

console.log('\n输入框高度');

// ① 纯函数：从源码里抠出来跑（测的是真代码，不是抄一份）
const m = SRC.match(/function fitHeight\([\s\S]*?\n}/);
ok('app.js 里有 fitHeight', !!m);
let fitHeight = () => NaN;
if (m) { fitHeight = eval('(' + m[0] + ')'); }
eq('量不出高度（0）→ 退回一行', fitHeight(0, 36, 150), 36);
eq('undefined → 退回一行', fitHeight(undefined, 36, 150), 36);
eq('一行 → 就是一行', fitHeight(36, 36, 150), 36);
eq('三行 → 82', fitHeight(82, 36, 150), 82);
eq('超长 → 封顶 150', fitHeight(476, 36, 150), 150);
eq('不给上限时默认 150', fitHeight(999, 36), 150);
eq('没给一行高度也不会是 0', fitHeight(0, 0, 150), 1);

// ② 结构：可见性判断必须排在写高度之前，否则又是 0
const gi = SRC.indexOf('function growTextarea');
const gbody = gi >= 0 ? SRC.slice(gi, gi + 700) : '';
ok('有 growTextarea', !!gbody);
ok('先判断可见，再量高度', gbody.indexOf('getClientRects') > 0 && gbody.indexOf('getClientRects') < gbody.indexOf("style.height = 'auto'"));
ok('不可见时清掉内联高度', /getClientRects\(\)\.length\)\s*\{[\s\S]{0,80}style\.height = ''/.test(gbody));
ok('走 fitHeight 算高度', /fitHeight\(t\.scrollHeight/.test(gbody));
ok('已经没人裸算 scrollHeight 了', !/Math\.min\(150,\s*t\.scrollHeight\)/.test(SRC));
ok('工坊输入框也用它', /growTextarea\(wsIn\)/.test(SRC) && !/wsIn\.style\.height/.test(SRC));
ok('清理输入时两个框都缩回一行', /autoGrow\(\);\s*\n\s*growTextarea\(\$\('#wsInput'\)\)/.test(SRC));

// ③ 换屏后重量（从工坊回对话，高度得按当前内容补齐）
const si = SRC.indexOf('function switchView');
const sbody = si >= 0 ? SRC.slice(si, si + 1400) : '';
ok('有 switchView', !!sbody);
ok('换屏后重量主输入框', /renderView\(\);[\s\S]{0,220}autoGrow\(\);/.test(sbody));
ok('换屏后重量工坊输入框', /renderView\(\);[\s\S]{0,260}growTextarea\(\$\('#wsInput'\)\)/.test(sbody));

// ④ 点框里空白处要能打字（外框 9px + 输入框 6px 的空白原来点了没用）
ok('给 .inputbox 绑了按下即聚焦', /\$\$\('\.inputbox'\)\.forEach/.test(SRC) && /box\.addEventListener\('mousedown'/.test(SRC));
ok('点按钮时不抢焦点', /closest\('button'\)\)\s*return/.test(SRC));
ok('光标落到文字末尾', /setSelectionRange\(n, n\)/.test(SRC));

// ⑤ 宽度/最大高度这类老约束别被顺手改掉
const css = fs.readFileSync(path.join(ROOT, 'public', 'css', 'style.css'), 'utf8');
ok('输入框仍是 150px 封顶', /\.inputbox textarea\{[\s\S]{0,160}max-height:150px/.test(css));
ok('外框仍是 flex 底对齐', /\.inputbox\{[\s\S]{0,80}align-items:flex-end/.test(css));

console.log('\n' + (fail ? '✗ ' : '✓ ') + pass + ' 项通过，' + fail + ' 项失败');
process.exit(fail ? 1 : 0);

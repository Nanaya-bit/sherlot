'use strict';
/**
 * mathkit 自测
 *
 * 这台"计算器"是复核的地基：它算错，复核就会冤枉人；它算不了却假装算得了，
 * 复核就会放行错答案。所以这里既测"算得对"，也测"算不了时老实说算不了"。
 */
const M = require('../lib/mathkit');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label, got === want, { got, want });
}
function near(label, got, want, tol) {
  ok(label, Math.abs(got - want) <= (tol == null ? 1e-9 : tol), { got, want });
}
const val = (s, vars) => { const r = M.evalExpr(s, vars); return r.ok ? r.value : NaN; };
const err = (s, vars) => { const r = M.evalExpr(s, vars); return r.ok ? '' : r.err; };

console.log('── 1. 四则与优先级 ──');
eq('加减乘除', val('1+2*3-4/2'), 5);
eq('括号', val('(1+2)*(3-4)'), -3);
eq('乘方右结合 2^3^2', val('2^3^2'), 512);
eq('负号在乘方里 2^-2', val('2^-2'), 0.25);
eq('负底数 (-2)^3', val('(-2)^3'), -8);
eq('阶乘 5!', val('5!'), 120);
eq('阶乘与乘方 3!^2', val('3!^2'), 36);
eq('取模 17%5', val('17%5'), 2);
eq('一元负号连续', val('--3'), 3);

console.log('\n── 2. 隐式乘法（模型很爱这么写） ──');
eq('2x', val('2x', { x: 3 }), 6);
eq('2(x+1)', val('2(x+1)', { x: 3 }), 8);
eq('(x+1)(x-1)', val('(x+1)(x-1)', { x: 3 }), 8);
eq('3xy', val('3xy', { x: 2, y: 5 }), 30);
eq('2\\pi 近似', Math.round(val('2\\pi') * 1e6) / 1e6, 6.283185);

console.log('\n── 3. TeX 写法 ──');
near('\\frac{a+b}{2}', val('\\frac{1+3}{2}'), 2);
near('嵌套分式', val('\\frac{\\frac{1}{2}}{2}'), 0.25);
near('\\sqrt{2}', val('\\sqrt{2}'), Math.SQRT2);
near('\\sqrt[3]{27}', val('\\sqrt[3]{27}'), 3);
near('\\sqrt[4]{16}', val('\\sqrt[4]{16}'), 2);
eq('\\times / \\cdot', val('3\\times4\\cdot2'), 24);
eq('\\div', val('8\\div2'), 4);
eq('上标分组 x^{2}', val('x^{2}', { x: 5 }), 25);
eq('上标不带括号 x^2', val('x^2', { x: 5 }), 25);
eq('下标忽略 a_{1}', val('a_{1}+1', { a: 4 }), 5);
eq('绝对值 |2-5|', val('|2-5|'), 3);
eq('绝对值参与运算', val('|1\\times2\\times(-3)|'), 6);
eq('\\left \\right 被剥掉', val('\\left(1+2\\right)\\times2'), 6);
eq('\\text 被剥掉', val('\\text{25}+1'), 26);
near('\\pi', val('\\pi'), Math.PI);
near('\\sin(\\pi/2)', val('\\sin(\\pi/2)'), 1);
near('\\ln e', val('\\ln e'), 1);
eq('\\log 是常用对数', val('\\log 100'), 2);
eq('阶乘写成 \\fact 也行', val('fact(4)'), 24);
eq('组合数 C(5,2)', val('C(5,2)'), 10);
eq('排列数 P(5,2)', val('P(5,2)'), 20);
eq('max/min', val('max(3,7)-min(3,7)'), 4);
eq('gcd', val('gcd(12,18)'), 6);

console.log('\n── 4. 算不了就直说，不硬算 ──');
ok('未知符号报错', /未知符号/.test(err('A+B')));
ok('未知函数报错', /不认识的函数/.test(err('foo(3)')));
ok('除以零报错', /除以零/.test(err('1/0')));
ok('非法字符报错', /无法识别/.test(err('1 @ 2')));
ok('多余内容报错', /多余内容/.test(err('(1+2))')));
ok('积分判为算不了', !M.evalExpr('\\int_0^1 x dx').ok);
ok('求和判为算不了', !M.evalExpr('\\sum_{i=1}^{n} i').ok);
ok('矩阵环境判为算不了', !M.evalExpr('\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}').ok);
ok('computable 认得出矩阵', M.computable('\\begin{pmatrix}1\\end{pmatrix}') === false);
ok('computable 认得出求和', M.computable('\\sum x') === false);
ok('computable 对普通式子为真', M.computable('1+2') === true);

console.log('\n── 5. 不执行代码（安全） ──');
ok('process 只是未知符号', !M.evalExpr('process.exit(1)').ok);
ok('require 只是未知符号', !M.evalExpr('require("fs")').ok);
ok('constructor 不特殊', !M.evalExpr('(1).constructor').ok);
ok('不会把字符串当代码', !M.evalExpr('"1+1"').ok);
ok('超长式子不炸', (() => { try { M.evalExpr('1+' + '1+'.repeat(3000) + '1'); return true; } catch (_) { return false; } })());

console.log('\n── 6. 等式验算 ──');
eq('纯算术对上', M.checkEq('-6+3+2', '-1').status, 'pass');
eq('纯算术算错', M.checkEq('-6+3+2', '-2').status, 'fail');
eq('乘法链对上', M.checkEq('(-1)\\times5\\times(-5)', '25').status, 'pass');
eq('乘法链算错', M.checkEq('(-1)\\times5\\times(-5)', '-25').status, 'fail');
eq('恒等式 (x+1)^2', M.checkEq('(x+1)^2', 'x^{2}+2x+1').status, 'pass');
eq('恒等式写错', M.checkEq('(x+1)^2', 'x^{2}+2x+2').status, 'fail');
eq('平方差', M.checkEq('a^2-b^2', '(a+b)(a-b)').status, 'pass');
eq('分式恒等', M.checkEq('\\frac{x^2-1}{x-1}', 'x+1').status, 'pass');
eq('定义式不当等式验（|A|=…）', M.checkEq('|A|', '1\\times2\\times(-3)').status, 'skip');
eq('待求值式（缺已知量）', M.checkEq('A^*+3A+2E', '25').status, 'skip');
eq('算不了的结构', M.checkEq('\\int_0^1 x dx', '\\frac{1}{2}').status, 'skip');
eq('一边空', M.checkEq('', '1').status, 'skip');
ok('失败时说清了哪边不等', /≠/.test(M.checkEq('2+2', '5').detail));

console.log('\n── 7. 变量识别 ──');
ok('认出 x', M.varsOf('x^2+1').indexOf('x') >= 0);
ok('不把 sin 当变量', M.varsOf('\\sin x').indexOf('sin') < 0);
ok('不把 pi 当变量', M.varsOf('2\\pi r').indexOf('pi') < 0);
ok('认出 r', M.varsOf('2\\pi r').indexOf('r') >= 0);
ok('下标不算新变量', M.varsOf('a_{1}+a').length === 1);

console.log('\n── 8. 扫描整段答案 ──');
const good = [
  '答案：**25**',
  '',
  '## 步骤',
  '1. \\(|A|=1\\times2\\times(-3)=-6\\)',
  '2. \\[ -6+3+2=-1,\\quad -3+6+2=5,\\quad 2-9+2=-5 \\]',
  '3. \\[ (-1)\\times5\\times(-5)=25 \\]'
].join('\n');
const rg = M.scan(good);
eq('全对的答案没有误报', rg.fail, 0);
ok('抽样验到了多条', rg.pass >= 5, rg);

const bad = '步骤：\n\\[ -6+3+2=-2 \\]\n\\[ 2-9+2=-6 \\]';
const rb = M.scan(bad);
eq('错的两条都抓住', rb.fail, 2);
ok('给出不成立的具体数字', /-1 ≠ -2/.test(rb.fails[0].detail), rb.fails[0]);

const skipCases = '\\(|A|=6\\) \\(\\lambda=2\\) \\(\\int_0^1 x\\,dx=\\frac{1}{2}\\)';
const rs = M.scan(skipCases);
eq('定义式/待求值/积分都不算失败', rs.fail, 0);
ok('都归到 skip', rs.skip >= 3, rs);

eq('矩阵环境不瞎验', M.scan('\\[ \\begin{pmatrix}1&2\\\\3&4\\end{pmatrix} \\]').fail, 0);
eq('长中文句子里的等号不验', M.scan('这道题的关键在于把已知条件全部代进去，最后自然就得到结果了，所以 x=3 是成立的').total, 0);
eq('同一等式只验一次', M.scan('\\(1+1=2\\)\n\\(1+1=2\\)').total, 1);
ok('扫描结果结构完整', ['total', 'pass', 'fail', 'skip', 'fails', 'checked'].every(k => k in rg), Object.keys(rg));

console.log('\n── 9. 矩阵与方程组 ──');
near('2×2 行列式', M.matrix.det([[1, 2], [3, 4]]).value, -2);
near('3×3 行列式', M.matrix.det([[1, 2, 3], [4, 5, 6], [7, 8, 10]]).value, -3);
near('上三角行列式', M.matrix.det([[2, 1, 1], [0, 3, 1], [0, 0, 4]]).value, 24);
eq('奇异矩阵行列式为 0', M.matrix.det([[1, 2], [2, 4]]).value, 0);
ok('非方阵报错', !M.matrix.det([[1, 2, 3], [4, 5, 6]]).ok);
ok('矩阵乘法', JSON.stringify(M.matrix.mul([[1, 2], [3, 4]], [[5], [6]]).value) === '[[17],[39]]');
ok('维度不匹配报错', !M.matrix.mul([[1, 2]], [[1, 2]]).ok);
const sol = M.matrix.solve([[2, 1], [1, 3]], [5, 10]);
ok('二元方程组解对', sol.ok && Math.abs(sol.value[0] - 1) < 1e-9 && Math.abs(sol.value[1] - 3) < 1e-9, sol);
ok('奇异方程组说无解', !M.matrix.solve([[1, 2], [2, 4]], [1, 2]).ok);
ok('解析矩阵 1 2; 3 4', JSON.stringify(M.parseMatrix('1 2; 3 4').value) === '[[1,2],[3,4]]');
ok('解析矩阵 pmatrix', JSON.stringify(M.parseMatrix('\\begin{pmatrix}1 & 2 \\\\ 3 & 4\\end{pmatrix}').value) === '[[1,2],[3,4]]');
ok('解析矩阵带表达式', JSON.stringify(M.parseMatrix('1+1 3').value) === '[[2,3]]');

console.log('\n── 10. 数字显示 ──');
eq('整数不带小数点', M.fmtNum(25), '25');
eq('小数保留', M.fmtNum(0.5), '0.5');
eq('浮点噪声被抹掉', M.fmtNum(0.30000000000000004), '0.3');
eq('负零显示为 0', M.fmtNum(-0), '0');

console.log('\n── 11. 硬错与存疑要分开 ──');
const hErr = M.scan('\\[ -6+3+2=-2 \\]');
eq('纯数字算错＝硬错', hErr.hardFail, 1);
eq('硬错不计入存疑', hErr.softFail, 0);
ok('失败项带 hard 标记', hErr.fails[0].hard === true);
const sErr = M.scan('\\[ |A|A^{-1}=-6A^{-1} \\]');
eq('代入式对不上＝存疑', sErr.hardFail, 0);
eq('存疑单独计数', sErr.softFail, 1);
ok('存疑项 hard 为 false', sErr.fails[0].hard === false);
eq('存疑项带上变量名', JSON.stringify(sErr.fails[0].vars), '["A"]');
ok('checkEq 会报告涉及哪些变量', M.checkEq('x^{2}-1', '(x+1)(x-1)').vars.indexOf('x') >= 0);

console.log('\n' + '─'.repeat(46));
console.log(fail ? '✗ mathkit：' + pass + ' 过 / ' + fail + ' 挂' : '✓ mathkit：' + pass + ' 项全部通过');
process.exit(fail ? 1 : 0);

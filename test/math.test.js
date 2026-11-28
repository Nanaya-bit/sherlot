'use strict';
/**
 * 公式排版自测
 *
 * 两件事：
 *  ① math.js 能把做题最常见的写法排成结构（分式/根式/矩阵/分段/上下标/希腊字母），
 *     认不出来的命令原样留着，不吞内容；
 *  ② md.js 先把公式和代码抽出来再走 Markdown，所以 \(A^*\) 里的 * 不会被当加粗、
 *     矩阵前的 | 不会被当表格分隔线，代码块里的公式也不会被排。
 */
const MathTex = require('../public/js/math.js');
const { md, esc } = require('../public/js/md.js');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else {
    fail++;
    console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : ''));
  }
}

/* 把 HTML 的标签去掉，只剩人眼看到的字 */
const text = html => String(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

console.log('\n── 1. 行内公式：先解决「满屏反斜杠」 ──');
const real = '答案：**-1053**。\n\n已知：3 阶矩阵 \\(A\\) 的特征值 \\(1,\\,2,\\,-3\\)\n所求：\\(|A^*+3A+2E|\\)';
const realHtml = md(real);
ok('不再出现 \\( 或 \\)', realHtml.indexOf('\\(') < 0 && realHtml.indexOf('\\)') < 0, realHtml);
ok('生成了 mtex 容器', /class="mtex"/.test(realHtml));
ok('A 排成变量（斜体）', /<i class="mv">A<\/i>/.test(realHtml));
ok('A^* 排成上标', /<sup class="msup">\*<\/sup>/.test(realHtml));
ok('加粗仍生效', /<strong>-1053<\/strong>/.test(realHtml));
ok('文字内容没丢', text(realHtml).indexOf('特征值') >= 0 && text(realHtml).replace(/\s/g, '').indexOf('3A+2E') >= 0, text(realHtml));

console.log('\n── 2. 分式、根式、上下标 ──');
const frac = MathTex.render('\\frac{a+b}{2}');
ok('分式有分子分母两层', /class="mfrac"/.test(frac) && /class="mnum"/.test(frac) && /class="mden"/.test(frac));
ok('分子里 a+b 都排了', /mnum[\s\S]*a[\s\S]*b/.test(frac));
const dfrac = MathTex.render('\\dfrac{1}{x^2}');
ok('\\dfrac 也认', /class="mfrac"/.test(dfrac));
const sqrt = MathTex.render('\\sqrt[3]{x^2+1}');
ok('根式有被开方数与次数', /class="msqrt"/.test(sqrt) && /class="mroot"/.test(sqrt) && /class="mrad"/.test(sqrt));
ok('根号字符在', sqrt.indexOf('√') >= 0);
const sup = MathTex.render('x^{2}+a_{n}');
ok('上标 2', /<sup class="msup">/.test(sup));
ok('下标 n', /<sub class="msub">/.test(sup));
const uni = MathTex.render('x²+y³');
ok('Unicode 上标转成规范上标', (uni.match(/<sup class="msup">/g) || []).length === 2, uni);
ok('不再留 ²', uni.indexOf('²') < 0);

console.log('\n── 3. 大算符、极限、积分 ──');
const sum = MathTex.render('\\sum_{i=1}^{n} i^2');
ok('求和上下限分开排', /class="mlim"/.test(sum) && /class="mlim-top"/.test(sum) && /class="mlim-bot"/.test(sum));
ok('求和符号在', sum.indexOf('∑') >= 0);
const lim = MathTex.render('\\lim_{x \\to 0}\\frac{\\sin x}{x}=1');
ok('极限用正体 lim', /mlim-fn/.test(lim) && /class="mlim-op">lim/.test(lim));
ok('sin 用正体', /class="mfunc">sin/.test(lim));
const integ = MathTex.render('\\int_0^1 x^2\\,dx=\\frac{1}{3}');
ok('积分号在', integ.indexOf('∫') >= 0);
ok('积分上下限挂在右边', /class="mint-lim"/.test(integ));

console.log('\n── 4. 矩阵与分段函数 ──');
const mat = MathTex.render('\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}');
ok('矩阵排成网格', /class="mmat"/.test(mat));
ok('两行两列', (mat.match(/data-r="1"/g) || []).length >= 1 && (mat.match(/class="mcell/g) || []).length === 4, mat);
ok('pmatrix 带圆括号', /class="mdelim tall"[^>]*>\(/.test(mat) && /class="mdelim tall"[^>]*>\)/.test(mat));
const bmat = MathTex.render('\\begin{bmatrix} a \\\\ b \\end{bmatrix}');
ok('bmatrix 带方括号', bmat.indexOf('[') >= 0 && bmat.indexOf(']') >= 0);
const cases = MathTex.render('f(x)=\\begin{cases} x^2, & x>0 \\\\ 0, & x\\le 0 \\end{cases}');
ok('分段函数有左大括号', /class="mcases"/.test(cases) && /mcases-brace/.test(cases));
ok('分段两行', (cases.match(/class="mcell/g) || []).length === 4 && /data-r="1"/.test(cases));
ok('条件列不被 & 弄丢', text(cases).indexOf('x &gt; 0') >= 0, text(cases));
const aligned = MathTex.render('\\begin{aligned} a &= b + c \\\\ d &= e \\end{aligned}');
ok('aligned 两行', (aligned.match(/data-r="1"/g) || []).length >= 2);
ok('aligned 用对齐样式', /class="mcell mr"/.test(aligned) && /class="mcell ml"/.test(aligned));

console.log('\n── 5. 括号、希腊字母、常用符号 ──');
const paren = MathTex.render('\\left(\\frac{1}{2}\\right)^n');
ok('\\left \\right 认', /class="mdelim tall"/.test(paren));
ok('括号里的分式在', /class="mfrac"/.test(paren));
ok('括号后面接上标', /<sup class="msup">/.test(paren));
const gk = MathTex.render('\\lambda + \\Delta');
ok('小写 lambda', gk.indexOf('λ') >= 0);
ok('大写 Delta', gk.indexOf('Δ') >= 0);
const sym = MathTex.render('a \\times b \\le c \\neq d \\cdot e');
ok('乘号/不等号/点乘', sym.indexOf('×') >= 0 && sym.indexOf('≤') >= 0 && sym.indexOf('≠') >= 0 && sym.indexOf('·') >= 0);
const textCmd = MathTex.render('\\text{当 } x>0');
ok('\\text 里的中文保留', textCmd.indexOf('当') >= 0);
ok('\\text 里的 > 被转义', textCmd.indexOf('&gt;') >= 0 && textCmd.indexOf('<span') >= 0);
const vec = MathTex.render('\\vec{a}\\cdot\\vec{b}');
ok('向量箭头', (vec.match(/class="maccent"/g) || []).length === 2);
const bb = MathTex.render('\\mathbb{R}');
ok('实数集符号', bb.indexOf('ℝ') >= 0);
const binom = MathTex.render('\\binom{n}{k}');
ok('组合数有括号和分式', /class="mbinom"/.test(binom) && /class="mfrac"/.test(binom));

console.log('\n── 6. 认不出来时不能吞内容 ──');
const unknown = MathTex.render('\\foo{bar} + 1');
ok('未知命令原样显示', unknown.indexOf('\\foo') >= 0, unknown);
ok('后面的内容还在', text(unknown).indexOf('1') >= 0);
const bad = MathTex.render('\\frac{a}');
ok('参数缺一半也不抛异常', typeof bad === 'string' && bad.indexOf('class="mtex"') >= 0);
const empty = MathTex.render('');
ok('空公式返回空串', empty === '');
const xss = MathTex.render('<img src=x onerror=alert(1)>');
ok('公式里的尖括号被转义', xss.indexOf('<img') < 0 && xss.indexOf('&lt;') >= 0 && xss.indexOf('&gt;') >= 0, xss);

console.log('\n── 7. Markdown 与公式混排：谁也别碰谁 ──');
const line = md('1. 求行列式：\\(|A|=1\\times2\\times(-3)=-6\\)');
ok('列表项里的公式排了', /<li>[\s\S]*class="mtex"/.test(line));
ok('绝对值竖线没被当成表格', line.indexOf('<table') < 0, line);
const tbl = md('| 量 | 值 |\n| --- | --- |\n| 行列式 \\(|A|\\) | \\(-6\\) |');
ok('表格仍是表格', (tbl.match(/<table class="mdtable">/g) || []).length === 1);
ok('表格两列没被公式里的 | 拆坏', (tbl.match(/<td>/g) || []).length === 2, tbl);
ok('单元格里的公式排了', (tbl.match(/class="mtex"/g) || []).length === 2);
const star = md('设 \\(A^*\\) 是伴随矩阵，**不是** A 的转置');
ok('公式里的 * 不被当加粗', star.indexOf('<em>') < 0 && /A<\/i><sup class="msup">\*<\/sup>/.test(star));
ok('正文里的 ** 照旧加粗', /<strong>不是<\/strong>/.test(star));
const solo = md('\\(A^*+3A+2E=-6A^{-1}+3A+2E\\)');
ok('独占一行的公式居中成块', /<div class="mtex-line">/.test(solo), solo);
ok('独占一行的公式外面没有 <p>', solo.indexOf('<p>') < 0, solo);
const disp = md('看这个：\n\n\\[ f(x)=\\begin{cases} x^2, & x>0 \\\\ 0, & x\\le 0 \\end{cases} \\]\n\n完。');
ok('\\[ \\] 排成整块', /class="mtex mtex-d"/.test(disp));
ok('整块公式前后文字都在', text(disp).indexOf('看这个') >= 0 && text(disp).indexOf('完') >= 0);
ok('整块公式里有分段', /class="mcases"/.test(disp));
const dollar = md('花 $5 买笔，又花 $6 买本子');ok('美元金额不当公式', dollar.indexOf('class="mtex"') < 0, dollar);
const dollar2 = md('于是 $x^2+y^2=r^2$ 成立');
ok('单个 $ 包公式也能排', /class="mtex"/.test(dollar2), dollar2);
// 这条曾经真出过 bug：裸环境兜底抢在行内公式前面，把 cases 里的内容当成了 token
const inlineCases = md('分段函数：\\(f(x)=\\begin{cases} x^{2}, & x>0 \\\\ 0, & x\\le 0 \\end{cases}\\)');
ok('行内分段函数不被兜底规则抢走', /class="mcases"/.test(inlineCases) && /class="mmat"/.test(inlineCases), inlineCases);
ok('行内分段仍是两行', (inlineCases.match(/class="mcell/g) || []).length === 4 && /data-r="1"/.test(inlineCases), inlineCases);
ok('行内分段两行条件都在', text(inlineCases).indexOf('x &gt; 0') >= 0 && text(inlineCases).indexOf('≤ 0') >= 0, text(inlineCases));
const inlineMat = md('设 \\(A=\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}\\)');
ok('行内矩阵也正常', /class="mmat"/.test(inlineMat) && (inlineMat.match(/class="mcell/g) || []).length === 4, inlineMat);

console.log('\n── 8. 代码块与行内代码 ──');
const code = md('```cpp\nint main(){ return \\(x\\) < 2 ? 0 : 1; }\n```');
ok('围栏代码成 pre', /<pre class="mdpre"><code>/.test(code));
ok('代码里的 \\( 原样留着，不排公式', code.indexOf('class="mtex"') < 0, code);
ok('代码里的 < 被转义', code.indexOf('&lt; 2') >= 0);
ok('围栏的反引号没露出来', code.indexOf('```') < 0);
const inlineCode = md('用 `vector<int>` 存');
ok('普通行内代码仍是 code', /<code>vector&lt;int&gt;<\/code>/.test(inlineCode), inlineCode);
const mathCode = md('周期 `\\(2\\pi r\\)` 里');
ok('反引号里是公式就按公式排', /class="mtex"/.test(mathCode), mathCode);
const dollarCode = md('执行 `npm test` 就行');
ok('命令不会被误当公式', dollarCode.indexOf('class="mtex"') < 0, dollarCode);

console.log('\n── 9. 流式输出：还没打完也不能露反斜杠 ──');
const partial = md('已知 \\(A^*');
ok('半截公式先按公式排', /class="mtex"/.test(partial), partial);
ok('半截公式里没有 \\(', partial.indexOf('\\(') < 0, partial);
const partial2 = md('已知 \\(A^*');
ok('半截公式不会吞掉下一行', md('第一行 \\(x\n第二行').indexOf('第二行') >= 0);

console.log('\n── 10. 顺序编号：中间插公式也不断号 ──');
const steps = md('1. 第一步\n2. 第二步\n\\(a=b\\)\n3. 第三步');
const starts = (steps.match(/<ol[^>]*>/g) || []);
ok('断成两段列表', starts.length === 2, starts);
ok('第二段从 3 续号', /<ol start="3">/.test(steps), starts);
ok('三步都在', text(steps).indexOf('第一步') >= 0 && text(steps).indexOf('第三步') >= 0);

console.log('\n── 11. 别把原来的 Markdown 弄坏 ──');
ok('标题还是标题', /<h4>小标题<\/h4>/.test(md('## 小标题')));
ok('引用还是引用', /<blockquote>引用<\/blockquote>/.test(md('> 引用')));
ok('无序列表还是列表', /<ul><li>甲<\/li><\/ul>/.test(md('- 甲')));
ok('空文本返回空串', md('') === '');
ok('纯文本没有多余标签', md('就一句话') === '<p>就一句话</p>', md('就一句话'));
ok('esc 转义尖括号', esc('<b>') === '&lt;b&gt;');
ok('md 里的 HTML 被转义', md('<script>alert(1)</script>').indexOf('<script>') < 0);

console.log('\n' + '─'.repeat(46));
console.log(fail ? '✗ 公式：' + pass + ' 过 / ' + fail + ' 挂' : '✓ 公式：' + pass + ' 项全部通过');
process.exit(fail ? 1 : 0);

'use strict';
/**
 * mathkit —— 零依赖的"真算一遍"内核
 *
 * 存在的理由：模型心算长式子、矩阵、方程组时经常错一位，
 * 而且错得很自信。这里给它一台计算器，也给复核一道真的算术关卡。
 *
 * 四件事：
 *   1. eval / fromTeX：把 TeX 片段翻成可求值表达式，递归下降求值（不用 eval，不引包）
 *   2. matrix：行列式、乘法、求逆、线性方程组（高斯消元带部分主元）
 *   3. checkEq：把一条等式左右各算一遍，比数值
 *   4. scan：从一段答案里捞出所有能验的等式，逐条给结论
 *
 * 一条原则：**算不出来就说算不出来**（ok:false / skip），绝不猜。
 */

/* ────────────────────────── TeX 预处理 ────────────────────────── */

/** 找到从 start 处的 { 开始、配平的那个 } 的下标（返回内部字符串与右括号位置） */
function braceAt(s, i) {
  if (s[i] !== '{') return null;
  let depth = 0;
  for (let k = i; k < s.length; k++) {
    if (s[k] === '\\') { k++; continue; }
    if (s[k] === '{') depth++;
    else if (s[k] === '}') {
      depth--;
      if (depth === 0) return { body: s.slice(i + 1, k), end: k };
    }
  }
  return null;
}

/** \frac{a}{b} / \sqrt{x} / \sqrt[n]{x} 这类"带花括号参数"的命令，递归展开 */
function expandCommands(src, depth) {
  if (depth > 12) return src;
  let s = String(src || '');
  let i = 0, out = '', guard = 0;
  while (i < s.length && guard++ < 20000) {
    const rest = s.slice(i);
    let m;
    if ((m = rest.match(/^\\frac\s*/))) {
      let j = i + m[0].length;
      while (s[j] === ' ') j++;
      const a = braceAt(s, j);
      if (a) {
        let k = a.end + 1;
        while (s[k] === ' ') k++;
        const b = braceAt(s, k);
        if (b) {
          out += '((' + expandCommands(a.body, depth + 1) + ')/(' + expandCommands(b.body, depth + 1) + '))';
          i = b.end + 1;
          continue;
        }
      }
      out += '\\frac';
      i += 5;
      continue;
    }
    if ((m = rest.match(/^\\dfrac\s*|^\\tfrac\s*/))) { i += m[0].length; continue; }
    if ((m = rest.match(/^\\sqrt\s*/))) {
      let j = i + m[0].length;
      let idx = null;
      if (s[j] === '[') {
        const e = s.indexOf(']', j);
        if (e > j) { idx = s.slice(j + 1, e); j = e + 1; }
      }
      while (s[j] === ' ') j++;
      const a = braceAt(s, j);
      if (a) {
        const inner = expandCommands(a.body, depth + 1);
        out += idx
          ? '((' + inner + ')^(1/(' + expandCommands(idx, depth + 1) + ')))'
          : 'sqrt(' + inner + ')';
        i = a.end + 1;
        continue;
      }
      out += 'sqrt';
      i += 5;
      continue;
    }
    out += s[i];
    i++;
  }
  return out;
}

/** 成对的 | | 换成 abs(…)：从最里面一层往外剥，嵌套也能处理 */
function absBars(src) {
  let s = String(src || '');
  for (let round = 0; round < 8; round++) {
    // 找"最内层"的一对：两个 | 之间没有别的 |
    const m = s.match(/\|([^|]*)\|/);
    if (!m) break;
    const inner = m[1];
    if (!inner.trim()) break;
    s = s.replace(m[0], 'abs(' + inner + ')');
  }
  return s;
}

/** TeX（或半 TeX）→ 可求值表达式。翻不动的部分原样留着，让词法层去跳过 */function fromTeX(src) {
  let s = String(src || '');
  s = s.replace(/\\left|\\right/g, '');
  s = s.replace(/\\mathrm|\\mathbf|\\mathit|\\text|\\textrm|\\operatorname/g, '');
  s = s.replace(/\\[,;:! ]/g, ' ');
  s = s.replace(/\\!|\\quad|\\qquad|\\displaystyle|\\limits|\\nolimits/g, ' ');
  s = expandCommands(s, 0);
  // 常见符号 → 运算符 / 常量
  const map = {
    '\\times': '*', '\\cdot': '*', '\\ast': '*', '\\div': '/',
    '\\pi': 'pi', '\\tau': 'tau', '\\theta': 'theta', '\\alpha': 'alpha',
    '\\beta': 'beta', '\\gamma': 'gamma', '\\lambda': 'lambda', '\\mu': 'mu',
    '\\varphi': 'phi', '\\phi': 'phi', '\\omega': 'omega', '\\rho': 'rho',
    '\\le': '<=', '\\leq': '<=', '\\ge': '>=', '\\geq': '>=', '\\ne': '!=', '\\neq': '!=',
    '\\approx': '~', '\\sim': '~', '\\pm': '+',
    '\\infty': 'Infinity', '\\ln': 'ln', '\\log': 'log', '\\exp': 'exp',
    '\\sin': 'sin', '\\cos': 'cos', '\\tan': 'tan',
    '\\arcsin': 'asin', '\\arccos': 'acos', '\\arctan': 'atan',
    '\\max': 'max', '\\min': 'min', '\\gcd': 'gcd', '\\lcm': 'lcm',
    '\\cdots': '', '\\ldots': '', '\\dots': '', '\\,': ' '
  };
  Object.keys(map).forEach(k => { s = s.split(k).join(map[k]); });
  // 上下标要在"花括号 → 括号"之前处理，否则 _{1} 已经变成 _(1)，就删不掉了
  s = s.replace(/\^\{([^{}]*)\}/g, '^($1)');
  s = s.replace(/\^\s*([A-Za-z0-9.]+)/g, '^$1');
  s = s.replace(/_\{[^{}]*\}/g, '').replace(/_([A-Za-z0-9]+)/g, '');
  // 剩下的花括号只当分组：{x+1} → (x+1)
  s = s.replace(/\{/g, '(').replace(/\}/g, ')');
  // |…| 当绝对值/行列式：成对出现才换，避免把"整除"误伤
  s = absBars(s);
  // 剩余反斜杠命令（\sum \int \vec …）没法算，整段放弃由调用方判断
  return s;
}

/** 能不能算：剩下的未知反斜杠命令意味着算不了 */
function computable(src) {
  const s = String(src || '');
  if (/\\[A-Za-z]+/.test(s)) return false;
  if (/\\begin|\\end/.test(s)) return false;
  return true;
}

/* ────────────────────────── 词法 ────────────────────────── */

const FUNCS = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan,
  asin: Math.asin, acos: Math.acos, atan: Math.atan,
  sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
  ln: Math.log, log: Math.log10, lg: Math.log10, log10: Math.log10, log2: Math.log2,
  exp: Math.exp, sqrt: Math.sqrt, abs: Math.abs, cbrt: Math.cbrt,
  floor: Math.floor, ceil: Math.ceil, round: Math.round, sign: Math.sign,
  fact: (x) => { const v = factInt(x); return Number.isNaN(v) ? gamma(x + 1) : v; },
  max: Math.max, min: Math.min,
  gcd: (a, b) => { a = Math.abs(Math.round(a)); b = Math.abs(Math.round(b)); while (b) { const t = a % b; a = b; b = t; } return a; },
  lcm: (a, b) => { a = Math.abs(Math.round(a)); b = Math.abs(Math.round(b)); return a && b ? a * b / FUNCS.gcd(a, b) : 0; },
  pow: Math.pow,
  mod: (a, b) => a % b,
  C: (n, k) => comb(n, k),
  P: (n, k) => perm(n, k),
  nCr: (n, k) => comb(n, k),
  nPr: (n, k) => perm(n, k)
};

const CONSTS = {
  pi: Math.PI, PI: Math.PI, e: Math.E, E: Math.E, tau: Math.PI * 2,
  phi: (1 + Math.sqrt(5)) / 2, Infinity: Infinity
};

/** ln Γ（Lanczos）：阶乘走这里，避免大数溢出 */
function gamma(z) {
  const g = [676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012,
    9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.PI / (Math.sin(Math.PI * z) * gamma(1 - z));
  z -= 1;
  let x = 0.99999999999980993;
  for (let i = 0; i < g.length; i++) x += g[i] / (z + i + 1);
  const t = z + g.length - 0.5;
  return Math.sqrt(2 * Math.PI) * Math.pow(t, z + 0.5) * Math.exp(-t) * x;
}
/** 整数阶乘走循环（gamma 会带 1e-16 的毛刺，24 变成 23.999999999999996 就不好看了） */
function factInt(n) {
  const k = Math.round(n);
  if (Math.abs(n - k) > 1e-9 || k < 0 || k > 170) return NaN;
  let r = 1;
  for (let i = 2; i <= k; i++) r *= i;
  return r;
}

function comb(n, k) {  n = Math.round(n); k = Math.round(k);
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = r * (n - i) / (i + 1);
  return Math.round(r);
}
function perm(n, k) {
  n = Math.round(n); k = Math.round(k);
  let r = 1;
  for (let i = 0; i < k; i++) r *= (n - i);
  return r;
}

const NUM_RE = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
const ID_RE = /^[A-Za-z][A-Za-z0-9]*/;

function lex(src) {
  const s = String(src || '');
  const out = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '#' || c === '$' || c === '&') { i++; continue; }   // 公式里的排版残留
    const num = s.slice(i).match(NUM_RE);
    if (num && /[0-9.]/.test(c)) {
      out.push({ t: 'num', v: parseFloat(num[0]) });
      i += num[0].length;
      continue;
    }
    const id = s.slice(i).match(ID_RE);
    if (id) {
      out.push({ t: 'id', v: id[0] });
      i += id[0].length;
      continue;
    }
    const two = s.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '!=' || two === '**') {
      out.push({ t: 'op', v: two === '**' ? '^' : two });
      i += 2;
      continue;
    }
    if ('+-*/^%(),!~'.indexOf(c) >= 0) {
      out.push({ t: 'op', v: c });
      i++;
      continue;
    }
    return { err: '无法识别的字符 ' + JSON.stringify(c) };   // 不认识的字符直接判失败
  }
  return { tokens: out };
}

/* ────────────────────────── 语法 / 求值 ────────────────────────── */

/**
 * 递归下降 + 直接求值（不做 AST，省一层）
 * 优先级：比较(~) < 加减 < 乘除模与隐式乘 < 一元负 < 乘方(右结合) < 后缀阶乘 < 原子
 */
function parseEval(tokens, vars, opt) {
  let p = 0;
  const o = opt || {};
  const peek = () => tokens[p];
  const eat = (v) => { if (peek() && peek().v === v) { p++; return true; } return false; };
  const fails = [];
  const bad = (msg) => { fails.push(msg); throw new Error(msg); };

  function atom() {
    const tk = peek();
    if (!tk) bad('式子不完整');
    // 一元负号
    if (tk.t === 'op' && (tk.v === '-' || tk.v === '+')) {
      p++;
      const v = unary();
      return tk.v === '-' ? -v : v;
    }
    if (tk.t === 'op' && tk.v === '(') {
      p++;
      const v = compare();
      if (!eat(')')) bad('少一个右括号');
      return v;
    }
    if (tk.t === 'num') { p++; return tk.v; }
    if (tk.t === 'id') {
      p++;
      const lower = tk.v;
      const name = Object.prototype.hasOwnProperty.call(CONSTS, lower) ? lower : lower.toLowerCase();
      const fn = FUNCS[lower] || FUNCS[name];
      // 函数调用：名字后面紧跟 (
      if (peek() && peek().t === 'op' && peek().v === '(') {
        if (!fn) bad('不认识的函数 ' + lower);
        p++;
        const args = [];
        if (!(peek() && peek().v === ')')) {
          args.push(compare());
          while (eat(',')) args.push(compare());
        }
        if (!eat(')')) bad('函数少了右括号');
        if (args.some(a => !Number.isFinite(a))) throw new Error('参数不是有限数');
        const r = fn.apply(null, args);
        if (typeof r === 'number' && !Number.isFinite(r) && !o.allowInf) bad('函数值不是有限数');
        return r;
      }
      // 前缀写法：\ln e、\sin x —— 后面没括号时，把紧跟的那个因子当参数
      if (fn && !Object.prototype.hasOwnProperty.call(CONSTS, lower)) {
        const arg = power();
        const r = fn(arg);
        if (typeof r === 'number' && !Number.isFinite(r) && !o.allowInf) bad('函数值不是有限数');
        return r;
      }
      if (Object.prototype.hasOwnProperty.call(CONSTS, lower)) return CONSTS[lower];
      if (Object.prototype.hasOwnProperty.call(CONSTS, name)) return CONSTS[name];
      if (vars && Object.prototype.hasOwnProperty.call(vars, lower)) return vars[lower];
      if (vars && Object.prototype.hasOwnProperty.call(vars, name)) return vars[name];
      bad('未知符号 ' + lower);
    }
    bad('这里不该出现 ' + JSON.stringify(tk.v));
  }

  function factorial() {
    let v = atom();
    while (peek() && peek().t === 'op' && peek().v === '!') {
      p++;
      if (v < 0 || v > 170 || Math.abs(v - Math.round(v)) > 1e-9) bad('阶乘只算 0~170 的整数');
      v = factInt(v);
    }
    return v;
  }

  function power() {
    const base = factorial();
    if (peek() && peek().t === 'op' && peek().v === '^') {
      p++;
      const exp = unary();       // 右结合：2^3^2 = 2^(3^2)
      const r = Math.pow(base, exp);
      if (!Number.isFinite(r) && !o.allowInf) bad('乘方结果不是有限数');
      return r;
    }
    return base;
  }

  function unary() {
    const tk = peek();
    if (tk && tk.t === 'op' && (tk.v === '-' || tk.v === '+')) {
      p++;
      const v = unary();
      return tk.v === '-' ? -v : v;
    }
    return power();
  }

  function mul() {
    let v = unary();
    for (;;) {
      const tk = peek();
      if (!tk) break;
      if (tk.t === 'op' && (tk.v === '*' || tk.v === '/' || tk.v === '%')) {
        p++;
        const r = unary();
        if (tk.v === '/') {
          if (r === 0) bad('除以零');
          v = v / r;
        } else if (tk.v === '%') {
          if (r === 0) bad('对零取模');
          v = v % r;
        } else v = v * r;
        continue;
      }
      // 隐式乘法：2x / 2(3) / )( / x y
      if (tk.t === 'num' || tk.t === 'id' || (tk.t === 'op' && tk.v === '(')) {
        v = v * unary();
        continue;
      }
      break;
    }
    return v;
  }

  function add() {
    let v = mul();
    for (;;) {
      const tk = peek();
      if (!tk || tk.t !== 'op' || (tk.v !== '+' && tk.v !== '-')) break;
      p++;
      const r = mul();
      v = tk.v === '+' ? v + r : v - r;
    }
    return v;
  }

  function compare() {
    let v = add();
    const tk = peek();
    if (tk && tk.t === 'op' && (tk.v === '~' || tk.v === '<=' || tk.v === '>=' || tk.v === '!=')) {
      p++;
      const r = add();
      // 比较只用于"两边是否相等"的判断，返回 0/1
      if (tk.v === '~') v = Math.abs(v - r) <= 1e-6 * Math.max(1, Math.abs(v), Math.abs(r)) ? 1 : 0;
      else if (tk.v === '<=') v = v <= r ? 1 : 0;
      else if (tk.v === '>=') v = v >= r ? 1 : 0;
      else v = Math.abs(v - r) > 1e-12 ? 1 : 0;
    }
    return v;
  }

  try {
    const v = compare();
    if (p < tokens.length) return { ok: false, err: '有多余内容：' + tokens.slice(p).map(t => t.v).join(' ') };
    if (typeof v !== 'number' || Number.isNaN(v)) return { ok: false, err: '结果不是数' };
    if (!Number.isFinite(v) && !o.allowInf) return { ok: false, err: '结果溢出' };
    return { ok: true, value: v };
  } catch (e) {
    return { ok: false, err: e.message || '算不了', fails };
  }
}

/**
 * TeX 里 xy 就是 x·y，可词法会把它读成一个变量名。
 * 只在"每个字母都确实是已知单字母变量"时才拆——pi、sin、lambda 这些词不会被拆坏。
 */
function splitIdents(tokens, vars) {
  if (!vars) return tokens;
  const single = new Set(Object.keys(vars).filter(k => k.length === 1));
  if (!single.size) return tokens;
  const out = [];
  for (const t of tokens) {
    if (t.t !== 'id' || t.v.length < 2) { out.push(t); continue; }
    const low = t.v, lower = low.toLowerCase();
    if (FUNCS[low] || FUNCS[lower] || CONSTS[low] || CONSTS[lower]) { out.push(t); continue; }
    if (Object.prototype.hasOwnProperty.call(vars, low)) { out.push(t); continue; }
    const chars = low.split('');
    if (!chars.every(c => single.has(c))) { out.push(t); continue; }
    chars.forEach(c => out.push({ t: 'id', v: c }));
  }
  return out;
}

/** 直接算一个表达式（TeX 或普通写法都行） */
function evalExpr(src, vars, opt) {
  const tex = fromTeX(src);
  if (!computable(tex)) return { ok: false, err: '式子里有算不了的结构（积分/求和/矩阵等）' };
  const lx = lex(tex);
  if (lx.err) return { ok: false, err: lx.err };
  if (!lx.tokens.length) return { ok: false, err: '空式子' };
  return parseEval(splitIdents(lx.tokens, vars), vars || {}, opt);
}

/** 变量名收集：给"取点验恒等式"用 */
function varsOf(src) {
  const tex = fromTeX(src);
  const lx = lex(tex);
  if (lx.err) return [];
  const out = [];
  lx.tokens.forEach((t, i) => {
    if (t.t !== 'id') return;
    const name = t.v;
    if (Object.prototype.hasOwnProperty.call(CONSTS, name) ||
      Object.prototype.hasOwnProperty.call(CONSTS, name.toLowerCase())) return;
    const lower = name.toLowerCase();
    if (FUNCS[lower] || FUNCS[name]) return;
    const next = lx.tokens[i + 1];
    if (next && next.t === 'op' && next.v === '(') return;   // 函数
    if (out.indexOf(name) < 0) out.push(name);
  });
  return out;
}

/* ────────────────────────── 等式验算 ────────────────────────── */

const TOL = (a, b) => 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

/**
 * 验一条等式：lhs = rhs
 * 无变量 → 两边各算一次；有变量 → 取若干**不好猜的点**代入比（避开 0/1/2 这类退化点）
 * 返回 { status: 'pass'|'fail'|'skip', detail }
 */
function checkEq(lhs, rhs, opt) {
  const o = opt || {};
  const L = String(lhs || '').trim();
  const R = String(rhs || '').trim();
  if (!L || !R) return { status: 'skip', detail: '一边是空的' };

  const lv = varsOf(L);
  const rv = varsOf(R);
  const vars = lv.concat(rv).filter((v, i, a) => a.indexOf(v) === i);
  if (vars.length > 3) return { status: 'skip', detail: '符号太多，不适合数值验' };

  // 只有"两边都出现的符号"才能取点代入。像 |A|=6 这种，A 是题目给的量，
  // 给个随机值代进去当然不等——那不是它算错，是我们算不了。
  if (vars.length) {
    const shared = vars.filter(v => lv.indexOf(v) >= 0 && rv.indexOf(v) >= 0);
    if (!shared.length) return { status: 'skip', detail: '两边没有共同符号，是待求值式（缺已知量）' };
    if (shared.length !== vars.length) return { status: 'skip', detail: '有一侧带着无法取值的符号' };
  }

  const POINTS = [
    {}, { x: 0.37, y: 1.63, z: -0.71 },
    { x: 1.27, y: -2.31, z: 0.53 }, { x: -1.79, y: 0.61, z: 2.17 },
    { x: 2.43, y: 1.11, z: -1.29 }, { x: -0.53, y: 2.71, z: 1.37 }
  ];

  let tried = 0, ok = 0;
  const bad = [];
  for (const pt of POINTS) {
    const env = {};
    vars.forEach(v => { env[v] = pt[v] != null ? pt[v] : (o.seed == null ? 1.414 : o.seed); });
    const a = evalExpr(L, env, { allowInf: true });
    const b = evalExpr(R, env, { allowInf: true });
    if (!a.ok || !b.ok) {
      // 这一式里有算不了的结构：整条判 skip，别冤枉它
      return { status: 'skip', detail: a.err || b.err };
    }
    if (!Number.isFinite(a.value) || !Number.isFinite(b.value)) continue;   // 分母为零这类点跳过
    tried++;
    if (Math.abs(a.value - b.value) <= TOL(a.value, b.value)) ok++;
    else if (bad.length < 3) {
      // 纯算术每次代入的结果都一样，去重后只报一次，别把同一句话说三遍
      const msg = fmtNum(a.value) + ' ≠ ' + fmtNum(b.value)
        + (vars.length ? '（' + vars.map(v => v + '=' + fmtNum(env[v])).join('，') + '）' : '');
      if (bad.indexOf(msg) < 0) bad.push(msg);
    }
  }

  if (!tried) return { status: 'skip', detail: '所有取样点都算不出有限值', vars };
  if (ok === tried) return { status: 'pass', detail: vars.length ? `${tried} 个点代入都相等` : '两边数值相等', vars };
  return { status: 'fail', detail: bad.join('；') + `（${tried - ok}/${tried} 个取样点不成立）`, vars };
}

function fmtNum(v) {
  if (!Number.isFinite(v)) return String(v);
  const r = Math.round(v * 1e9) / 1e9;
  if (Math.abs(r) >= 1e-4 || r === 0) return String(r);
  return r.toExponential(4);
}

/** 一行里是否有"顶层"的等号（不在括号/花括号里、也不是 <= >= !=） */
function splitTopEq(s) {
  const str = String(s || '');
  let depth = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (c === '\\') { i++; continue; }
    if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') depth--;
    else if (c === '=' && depth === 0) {
      const prev = str[i - 1], next = str[i + 1];
      if ('<>!='.indexOf(prev) >= 0 || '='.indexOf(next) >= 0) continue;
      return [str.slice(0, i), str.slice(i + 1)];
    }
  }
  return null;
}

/* ────────────────────────── 矩阵 / 方程组 ────────────────────────── */

const matrix = {
  /** 行列式：高斯消元带部分主元，O(n³) */
  det(rows) {
    const n = rows.length;
    if (!n || rows.some(r => r.length !== n)) return { ok: false, err: '不是方阵' };
    const a = rows.map(r => r.slice());
    let d = 1;
    for (let i = 0; i < n; i++) {
      let piv = i;
      for (let k = i + 1; k < n; k++) if (Math.abs(a[k][i]) > Math.abs(a[piv][i])) piv = k;
      if (Math.abs(a[piv][i]) < 1e-12) return { ok: true, value: 0 };
      if (piv !== i) { const t = a[piv]; a[piv] = a[i]; a[i] = t; d = -d; }
      d *= a[i][i];
      for (let k = i + 1; k < n; k++) {
        const f = a[k][i] / a[i][i];
        for (let j = i; j < n; j++) a[k][j] -= f * a[i][j];
      }
    }
    return { ok: true, value: d };
  },

  mul(A, B) {
    const n = A.length, m = B[0] ? B[0].length : 0, k = B.length;
    if (!n || !m || A[0].length !== k) return { ok: false, err: '维度不匹配' };
    const C = [];
    for (let i = 0; i < n; i++) {
      C.push([]);
      for (let j = 0; j < m; j++) {
        let s = 0;
        for (let t = 0; t < k; t++) s += A[i][t] * B[t][j];
        C[i].push(s);
      }
    }
    return { ok: true, value: C };
  },

  /** 线性方程组 A x = b（A 为 n×n） */
  solve(A, b) {
    const n = A.length;
    if (!n || A.some(r => r.length !== n) || b.length !== n) return { ok: false, err: '维度不匹配' };
    const M = A.map((r, i) => r.concat([b[i]]));
    for (let i = 0; i < n; i++) {
      let piv = i;
      for (let k = i + 1; k < n; k++) if (Math.abs(M[k][i]) > Math.abs(M[piv][i])) piv = k;
      if (Math.abs(M[piv][i]) < 1e-12) return { ok: false, err: '系数矩阵奇异，解不唯一或无解' };
      if (piv !== i) { const t = M[piv]; M[piv] = M[i]; M[i] = t; }
      for (let k = 0; k < n; k++) {
        if (k === i) continue;
        const f = M[k][i] / M[i][i];
        if (!f) continue;
        for (let j = i; j <= n; j++) M[k][j] -= f * M[i][j];
      }
    }
    return { ok: true, value: M.map((r, i) => r[n] / r[i]) };
  }
};

/** 从 "1 2; 3 4" 或 "[[1,2],[3,4]]" 解析矩阵 */
function parseMatrix(src) {
  let s = String(src || '').trim();
  s = s.replace(/\\begin\{[bpvB]?matrix\}/g, '').replace(/\\end\{[bpvB]?matrix\}/g, '');
  s = s.replace(/^\[\[|\]\]$/g, '');
  const rows = s.split(/;|\\\\(?![A-Za-z])/).map(r => r.trim()).filter(Boolean);
  const out = rows.map(r => {
    // & 是矩阵的列分隔符，不能当普通字符
    const cells = r.replace(/^\[|\]$/g, '').split(/[,&\s]+/).filter(Boolean).map(c => {
      const v = evalExpr(c);
      return v.ok ? v.value : NaN;
    });
    return cells;
  });
  if (!out.length || out.some(r => !r.length || r.some(x => Number.isNaN(x)))) {
    return { ok: false, err: '矩阵里有的格子算不出数' };
  }
  if (out.some(r => r.length !== out[0].length)) return { ok: false, err: '每行列数不一致' };
  return { ok: true, value: out };
}

/* ────────────────────────── 扫描一段答案 ────────────────────────── */

/**
 * 从整段回答里捞出所有"能验的等式"，逐条验。
 *
 * 只验三类，其余一律 skip（不制造假警报）：
 *   · 纯算术：-6+3+2=-1
 *   · 含变量的恒等式：a^2-b^2=(a+b)(a-b)
 *   · 带数值结果的式子：|A|=1\times2\times(-3)=-6（链式等式，两两相邻验）
 *
 * 返回 { total, pass, fail, skip, fails, checked }
 */
/** 按"顶层"逗号/分号拆开（括号里的逗号是函数参数，不能拆） */
function splitTopList(s) {
  const src = String(s || '');
  const out = [];
  let depth = 0, cur = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') {
      const cmd = src.slice(i).match(/^\\(?:quad|qquad|,|;)/);
      if (cmd) {
        if (depth === 0) { out.push(cur); cur = ''; } else cur += ' ';
        i += cmd[0].length - 1;
        continue;
      }
      cur += c + (src[i + 1] || '');
      i++;
      continue;
    }
    if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') depth--;
    if (depth === 0 && (c === ',' || c === ';' || c === '，' || c === '、')) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map(x => x.trim()).filter(Boolean);
}

function scan(text) {
  const src = String(text || '');
  const eqs = [];

  const pushLine = (raw) => {
    const line = String(raw || '').trim();
    if (!line) return;
    // 一条链式等式拆成相邻两段
    const parts = line.split(/(?<![<>!=])=(?!=)/);
    if (parts.length < 2) return;
    for (let i = 0; i + 1 < parts.length; i++) {
      const l = parts[i].replace(/^[,;，。]+|[,;，。]+$/g, '').trim();
      const r = parts[i + 1].replace(/^[,;，。]+|[,;，。]+$/g, '').trim();
      if (l && r) eqs.push([l, r]);
    }
  };
  // 一段公式里可能挤了好几条等式（\quad 或逗号隔开），先拆再验
  const pushBlock = (body) => {
    String(body || '').split(/\\\\|\\begin\{[^}]*\}|\\end\{[^}]*\}|\n/)
      .forEach(chunk => splitTopList(chunk).forEach(pushLine));
  };

  // 独立公式 \[ ... \] 与 $$ ... $$
  src.replace(/\\\[([\s\S]*?)\\\]/g, (m, body) => { pushBlock(body); return m; });
  src.replace(/\$\$([\s\S]*?)\$\$/g, (m, body) => { pushBlock(body); return m; });
  // 行内公式 \( ... \)
  src.replace(/\\\(([\s\S]*?)\\\)/g, (m, body) => { pushBlock(body); return m; });
  // 正文里"汉语 + 等式"的裸写法：只认两侧都是数字/短符号、且整行不太长的
  src.split(/\n/).forEach(line => {
    const t = line.trim();
    if (/^[>|#\-*\d]/.test(t) && !/^[-\d(]/.test(t)) return;
    if (t.length > 160) return;
    // 已经带定界符的行上面处理过了，别再拆一遍（否则一条等式会算两次）
    if (/\\\(|\\\[|\$\$|\$/.test(t)) return;
    if (/[一-龥]{6,}/.test(t)) return;                 // 长中文句子里的等号不可信
    if (!/[0-9]/.test(t)) return;
    if (!/[=]/.test(t)) return;
    pushLine(t.replace(/^[>*\-\s]+/, ''));
  });

  const seen = new Set();
  const results = { total: 0, pass: 0, fail: 0, skip: 0, hardFail: 0, softFail: 0, fails: [], checked: [] };
  for (const [l, r] of eqs) {
    const key = l.replace(/\s/g, '') + '=' + r.replace(/\s/g, '');
    if (seen.has(key)) continue;
    seen.add(key);
    const lT = fromTeX(l).trim(), rT = fromTeX(r).trim();
    // 还剩 \sum \int \vec 这类命令：算不了，记一笔 skip 而不是假装通过
    if (/\\[A-Za-z]+/.test(lT + rT)) { results.total++; results.skip++; continue; }
    // 单个符号 = 式子：这是"令 / 设 / 记"，不是要验的等式，别冤枉它
    if (/^[A-Za-z][A-Za-z0-9]*$/.test(lT.replace(/\s+/g, ''))) { results.total++; results.skip++; continue; }
    const res = checkEq(l, r);
    results.total++;
    if (res.status === 'pass') { results.pass++; results.checked.push({ eq: key, status: 'pass' }); }
    else if (res.status === 'fail') {
      results.fail++;
      // 纯算术算错＝硬错，一定有问题；含变量的式子不成立则可能只是"代入已知量"的写法，
      // 数值法分不清恒等式和条件代入，所以只记为存疑，不拿它给人判死刑
      const hard = !(res.vars && res.vars.length);
      if (hard) results.hardFail++; else results.softFail++;
      results.fails.push({ eq: key, detail: res.detail, hard, vars: res.vars || [] });
      results.checked.push({ eq: key, status: 'fail', hard, detail: res.detail });
    } else results.skip++;
  }
  return results;
}

module.exports = {
  fromTeX, computable, evalExpr, varsOf, checkEq, splitTopEq, splitTopList,
  matrix, parseMatrix, scan, fmtNum, TOL
};

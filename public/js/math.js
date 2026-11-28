'use strict';
/**
 * math.js — 把 \( … \) 里的 TeX 变成能看的 HTML。
 *
 * 为什么自己写：这个项目是零依赖的，不想为了几行公式塞进一个几百 KB 的
 * KaTeX + 一堆字体文件。做题真正用到的记号其实不多：分式、根式、上下标、
 * 矩阵、分段函数、希腊字母、常用符号。这些手写出来只有两百多行。
 *
 * 两条原则：
 *  1. 认不出来的命令**原样留着**（`\foo` 照显示），绝不吞内容——
 *     难看还能看，丢了就是错答案。
 *  2. 输出只有 span/table，没有脚本、没有外链字体，风格交给 style.css。
 *
 * 用法：
 *   MathTex.render('A^*+3A+2E', { display: true })  →  <span class="mtex mtex-d">…</span>
 *   MathTex.looks('\\frac{1}{2}')                   →  true
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.MathTex = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {

  /* 文字转义（和 md.js 里的一致；这里自带一份，避免循环依赖） */
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));

  /* ── 希腊字母 ── */
  const GREEK = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
    zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
    lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π', varpi: 'ϖ',
    rho: 'ρ', varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ',
    phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
    Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
    Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω'
  };

  /* ── 常用符号 ── */
  const SYMBOLS = {
    times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓', ast: '∗', star: '⋆',
    circ: '∘', bullet: '•', oplus: '⊕', otimes: '⊗', odot: '⊙',
    le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠',
    approx: '≈', equiv: '≡', sim: '∼', simeq: '≃', cong: '≅', propto: '∝',
    ll: '≪', gg: '≫', asy: '≍', doteq: '≐',
    infty: '∞', partial: '∂', nabla: '∇', angle: '∠', perp: '⊥', parallel: '∥',
    to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐',
    leftrightarrow: '↔', Leftrightarrow: '⇔', implies: '⇒', iff: '⇔',
    mapsto: '↦', uparrow: '↑', downarrow: '↓', nearrow: '↗', searrow: '↘',
    in: '∈', notin: '∉', ni: '∋', subset: '⊂', subseteq: '⊆', subsetneqq: '⫋',
    supset: '⊃', supseteq: '⊇', cup: '∪', cap: '∩', emptyset: '∅', varnothing: '∅',
    forall: '∀', exists: '∃', nexists: '∄', neg: '¬', lnot: '¬',
    land: '∧', wedge: '∧', lor: '∨', vee: '∨',
    therefore: '∴', because: '∵', triangle: '△', square: '□', bigcirc: '○',
    cdots: '⋯', ldots: '…', dots: '…', vdots: '⋮', ddots: '⋱',
    prime: '′', degree: '°', backslash: '\\',
    lbrace: '{', rbrace: '}', langle: '⟨', rangle: '⟩',
    lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉',
    vert: '|', Vert: '‖', mid: '|',
    sgn: 'sgn', ker: 'ker', dim: 'dim', arg: 'arg', deg: 'deg',
    aleph: 'ℵ', hbar: 'ℏ', ell: 'ℓ', Re: 'ℜ', Im: 'ℑ'
  };

  /* 大算符：上下限写在符号的上下方，而不是右侧 */
  const BIGOPS = {
    sum: '∑', prod: '∏', coprod: '∐',
    bigcup: '⋃', bigcap: '⋂', bigoplus: '⨁', bigotimes: '⨂',
    bigvee: '⋁', bigwedge: '⋀', bigsqcup: '⨆'
  };
  /* 积分类：上下限挂在右侧 */
  const INTEGRALS = {
    int: '∫', iint: '∬', iiint: '∭', oint: '∮'
  };
  /* 极限类：下面写条件，正体 */
  const LIMITS = {
    lim: 'lim', liminf: 'lim inf', limsup: 'lim sup',
    max: 'max', min: 'min', sup: 'sup', inf: 'inf',
    det: 'det', gcd: 'gcd', Pr: 'Pr'
  };

  /* 正体函数名 */
  const FUNCS = new Set([
    'sin', 'cos', 'tan', 'cot', 'sec', 'csc',
    'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'coth',
    'log', 'ln', 'lg', 'exp'
  ]);

  /* 间距命令 */
  const SPACES = {
    quad: '　', qquad: '　　'
  };

  const isLetter = c => /[A-Za-z]/.test(c);
  const isDigit = c => /[0-9]/.test(c);
  const isCJK = c => /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/.test(c);

  /* 关系符与二元运算符：两边留一点空，公式才不像挤在一起 */
  const OPS = '=<>+-<>±∓×÷≤≥≠≈≡∼≃≅∝∈∉⊂⊆⊃⊇∪∩→⇒⇔∧∨';

  /* ─────────────────────────────────────────────
     解析器
     ───────────────────────────────────────────── */

  function Parser(src) {
    this.s = String(src == null ? '' : src);
    this.i = 0;
  }

  Parser.prototype.eof = function () { return this.i >= this.s.length; };
  Parser.prototype.peek = function () { return this.s.charAt(this.i); };
  Parser.prototype.skipSpace = function () {
    while (this.i < this.s.length && /\s/.test(this.s[this.i])) this.i++;
  };

  /**
   * 读一串，直到 stop 指定的边界。
   * stop: { close:'}' , right:true , amp:true , row:true }
   */
  Parser.prototype.seq = function (stop) {
    stop = stop || {};
    const out = [];
    let guard = 0;
    while (this.i < this.s.length) {
      if (++guard > 20000) break;               // 死循环保险
      const c = this.s[this.i];

      if (stop.close && c === stop.close) break;
      if (stop.amp && c === '&') break;
      if (stop.row && c === '\\' && this.s[this.i + 1] === '\\') break;
      if (stop.right && /^\\right(?![A-Za-z])/.test(this.s.slice(this.i, this.i + 7))) break;
      if (stop.end && /^\\end(?![A-Za-z])/.test(this.s.slice(this.i, this.i + 5))) break;

      /* 空白：压成一个空格。中文与数字之间留着，公式才不至于黏成一团 */
      if (/\s/.test(c)) {
        this.skipSpace();
        if (out.length && this.i < this.s.length) out.push(' ');
        continue;
      }

      /* 分组 */
      if (c === '{') { out.push('<span class="mgrp">' + this.group() + '</span>'); continue; }
      if (c === '}') { this.i++; continue; }     // 多余的右括号，吃掉算了

      /* 上下标：直接接在前一个原子后面 */
      if (c === '^') { this.i++; out.push('<sup class="msup">' + this.arg() + '</sup>'); continue; }
      if (c === '_') { this.i++; out.push('<sub class="msub">' + this.arg() + '</sub>'); continue; }

      /* 命令 */
      if (c === '\\') { out.push(this.command()); continue; }

      /* 换行/对齐符在非环境里出现，当空白处理 */
      if (c === '&') { this.i++; out.push('<span class="msp"></span>'); continue; }
      if (c === '~') { this.i++; out.push(' '); continue; }
      if (c === "'") { this.i++; out.push('′'); continue; }

      /* 字母连写：整体斜体（数学里的变量） */
      if (isLetter(c)) {
        let j = this.i;
        while (j < this.s.length && isLetter(this.s[j])) j++;
        out.push('<i class="mv">' + esc(this.s.slice(this.i, j)) + '</i>');
        this.i = j;
        continue;
      }

      /* 数字（含小数点） */
      if (isDigit(c)) {
        let j = this.i;
        while (j < this.s.length && (isDigit(this.s[j]) || (this.s[j] === '.' && isDigit(this.s[j + 1] || '')))) j++;
        out.push('<span class="mnum-l">' + esc(this.s.slice(this.i, j)) + '</span>');
        this.i = j;
        continue;
      }

      /* 中文：公式里夹了中文（模型常这么干），正体排出 */
      if (isCJK(c)) {
        let j = this.i;
        while (j < this.s.length && (isCJK(this.s[j]) || this.s[j] === ' ')) j++;
        out.push('<span class="mcjk">' + esc(this.s.slice(this.i, j).trim()) + '</span>');
        this.i = j;
        continue;
      }

      /* 运算符 */
      if (OPS.indexOf(c) >= 0) { this.i++; out.push('<span class="mop">' + esc(c) + '</span>'); continue; }
      if (c === ',') { this.i++; out.push('<span class="mpunct">,</span>'); continue; }
      if (c === ';') { this.i++; out.push('<span class="mpunct">;</span>'); continue; }
      if (c === ':') { this.i++; out.push('<span class="mpunct">:</span>'); continue; }

      this.i++;
      out.push(esc(c));
    }
    return out.join('');
  };

  /** 读一个参数：{…} 整组，或单个记号 / 单条命令 */
  Parser.prototype.arg = function () {
    this.skipSpace();
    const c = this.peek();
    if (!c) return '';
    if (c === '{') return this.group();
    if (c === '\\') return this.command();
    this.i++;
    if (isLetter(c)) return '<i class="mv">' + esc(c) + '</i>';
    if (isCJK(c)) return '<span class="mcjk">' + esc(c) + '</span>';
    if (OPS.indexOf(c) >= 0) return '<span class="mop">' + esc(c) + '</span>';
    return esc(c);
  };

  Parser.prototype.group = function () {
    this.i++;                                   // 吃掉 {
    const html = this.seq({ close: '}' });
    if (this.peek() === '}') this.i++;
    return html;
  };

  /** 原样读一个 {…} 的内容（不解析），给 \text / 环境名 / 列格式用 */
  Parser.prototype.rawGroup = function () {
    this.skipSpace();
    if (this.peek() !== '{') {
      const c = this.s[this.i] || '';
      this.i++;
      return c;
    }
    let depth = 0, j = this.i, start = this.i + 1;
    for (; j < this.s.length; j++) {
      const ch = this.s[j];
      if (ch === '\\') { j++; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) break; }
    }
    const inner = this.s.slice(start, j);
    this.i = Math.min(j + 1, this.s.length);
    return inner;
  };

  /* ── 命令 ── */

  Parser.prototype.command = function () {
    this.i++;                                   // 吃掉 \
    if (this.eof()) return esc('\\');
    const ch = this.s[this.i];

    if (isLetter(ch)) {
      let name = '';
      while (!this.eof() && isLetter(this.s[this.i])) name += this.s[this.i++];
      return this.named(name);
    }

    this.i++;
    if (ch === '\\') return '<br>';
    if (ch === ',' || ch === ':' || ch === ';' || ch === ' ') return '<span class="msp"></span>';
    if (ch === '!') return '';
    if ('{}%&#_$'.indexOf(ch) >= 0) return esc(ch);
    return esc('\\' + ch);
  };

  Parser.prototype.named = function (name) {
    if (GREEK[name]) return '<i class="mgk">' + GREEK[name] + '</i>';
    if (SYMBOLS[name]) {
      const v = SYMBOLS[name];
      const bare = /^(sgn|ker|dim|arg|deg)$/.test(name);
      return bare ? '<span class="mfunc">' + esc(v) + '</span>'
        : '<span class="msym">' + esc(v) + '</span>';
    }
    if (FUNCS.has(name)) return '<span class="mfunc">' + name + '</span>';

    switch (name) {
      case 'frac': case 'dfrac': case 'tfrac': case 'cfrac':
        return this.frac();
      case 'sqrt':
        return this.sqrt();
      case 'binom': case 'dbinom': case 'tbinom':
        return this.binom();
      case 'text': case 'textrm': case 'textnormal': case 'mbox':
      case 'operatorname': case 'textup':
        return '<span class="mtext">' + esc(this.rawGroup()) + '</span>';
      case 'textbf':
        return '<b class="mbf">' + esc(this.rawGroup()) + '</b>';
      case 'mathrm':
        return '<span class="mrm">' + this.arg() + '</span>';
      case 'mathbf': case 'boldsymbol': case 'bm': case 'pmb':
        return '<b class="mbf">' + this.arg() + '</b>';
      case 'mathit':
        return '<i class="mit">' + this.arg() + '</i>';
      case 'mathtt':
        return '<span class="mtt">' + this.arg() + '</span>';
      case 'mathbb':
        return '<span class="mbb">' + blackboard(this.rawGroup()) + '</span>';
      case 'mathcal': case 'mathscr':
        return '<span class="mcal">' + this.arg() + '</span>';
      case 'overline': case 'bar':
        return '<span class="moverline">' + this.arg() + '</span>';
      case 'underline':
        return '<span class="munderline">' + this.arg() + '</span>';
      case 'boxed':
        return '<span class="mboxed">' + this.arg() + '</span>';
      case 'hat': case 'widehat':
        return accent('^', this.arg());
      case 'vec': case 'overrightarrow':
        return accent('→', this.arg());
      case 'tilde': case 'widetilde':
        return accent('~', this.arg());
      case 'dot':
        return accent('˙', this.arg());
      case 'ddot':
        return accent('¨', this.arg());
      case 'left':
        return this.leftRight();
      case 'right':
        return '<span class="mdelim">' + this.delim() + '</span>';
      case 'begin':
        return this.env();
      case 'end':
        this.rawGroup();
        return '';
      case 'limits': case 'nolimits':
      case 'displaystyle': case 'textstyle': case 'scriptstyle': case 'scriptscriptstyle':
        return '';
      case 'quad': case 'qquad':
        return '<span class="mquad">' + SPACES[name] + '</span>';
      case 'mod': case 'bmod':
        return '<span class="mfunc">mod</span>';
      case 'pmod':
        return '<span class="mdelim">(</span><span class="mfunc">mod</span> '
          + this.arg() + '<span class="mdelim">)</span>';
      case 'color':
        this.rawGroup();
        return '';
      case 'textcolor':
        this.rawGroup();
        return this.arg();
      case 'tag':
        return '<span class="mtag">' + esc(this.rawGroup()) + '</span>';
      case 'not':
        return '';
      default:
        break;
    }

    if (LIMITS[name]) return this.bigOp(LIMITS[name], true);
    if (BIGOPS[name]) return this.bigOp(BIGOPS[name], false);
    if (INTEGRALS[name]) return this.integral(INTEGRALS[name]);

    /* 认不出来的命令：原样显示，不吞内容 */
    return '<span class="mraw">\\' + esc(name) + '</span>';
  };

  Parser.prototype.frac = function () {
    const a = this.arg();
    const b = this.arg();
    return '<span class="mfrac"><span class="mnum">' + a + '</span>'
      + '<span class="mden">' + b + '</span></span>';
  };

  Parser.prototype.binom = function () {
    const a = this.arg();
    const b = this.arg();
    return '<span class="mbinom"><span class="mdelim tall">(</span>'
      + '<span class="mfrac"><span class="mnum">' + a + '</span>'
      + '<span class="mden">' + b + '</span></span>'
      + '<span class="mdelim tall">)</span></span>';
  };

  Parser.prototype.sqrt = function () {
    this.skipSpace();
    let idx = '';
    if (this.peek() === '[') {
      const j = this.s.indexOf(']', this.i);
      if (j > this.i) { idx = this.s.slice(this.i + 1, j); this.i = j + 1; }
    }
    const body = this.arg();
    return '<span class="msqrt">'
      + (idx ? '<span class="mroot">' + new Parser(idx).seq({}) + '</span>' : '')
      + '<span class="msqrt-sym">√</span><span class="mrad">' + body + '</span></span>';
  };

  /** 大算符：\sum_{i=1}^{n} → 上下限排在符号上下 */
  Parser.prototype.bigOp = function (symbol, isLimit) {
    let sub = null, sup = null;
    for (let k = 0; k < 4; k++) {
      this.skipSpace();
      const c = this.peek();
      const m = /^\\(no)?limits/.exec(this.s.slice(this.i, this.i + 8));
      if (m) { this.i += m[0].length; continue; }
      if (c === '_' && sub == null) { this.i++; sub = this.arg(); continue; }
      if (c === '^' && sup == null) { this.i++; sup = this.arg(); continue; }
      break;
    }
    if (sub == null && sup == null) {
      return '<span class="mop-big">' + esc(symbol) + '</span>';
    }
    return '<span class="mlim' + (isLimit ? ' mlim-fn' : '') + '">'
      + '<span class="mlim-top">' + (sup || '') + '</span>'
      + '<span class="mlim-op">' + esc(symbol) + '</span>'
      + '<span class="mlim-bot">' + (sub || '') + '</span></span>';
  };

  /** 积分：上下限挂在右边，不占上下 */
  Parser.prototype.integral = function (symbol) {
    let sub = null, sup = null;
    for (let k = 0; k < 2; k++) {
      this.skipSpace();
      const c = this.peek();
      if (c === '_' && sub == null) { this.i++; sub = this.arg(); continue; }
      if (c === '^' && sup == null) { this.i++; sup = this.arg(); continue; }
      break;
    }
    return '<span class="mint"><span class="mint-sym">' + esc(symbol) + '</span>'
      + (sub || sup ? '<span class="mint-lim">' + (sup ? '<span>' + sup + '</span>' : '')
        + (sub ? '<span>' + sub + '</span>' : '') + '</span>' : '')
      + '</span>';
  };

  /** \left( … \right) */
  Parser.prototype.delim = function () {
    this.skipSpace();
    const c = this.peek();
    if (!c) return '';
    if (c === '\\') {
      this.i++;
      if (isLetter(this.peek())) {
        let name = '';
        while (!this.eof() && isLetter(this.s[this.i])) name += this.s[this.i++];
        if (SYMBOLS[name]) return esc(SYMBOLS[name]);
        if (GREEK[name]) return GREEK[name];
        return esc('\\' + name);
      }
      const ch = this.s[this.i++] || '';
      return ch === '\\' ? '‖' : esc(ch);
    }
    this.i++;
    if (c === '.') return '';
    return esc(c);
  };

  Parser.prototype.leftRight = function () {
    const l = this.delim();
    const inner = this.seq({ right: true });
    let r = '';
    if (/^\\right(?![A-Za-z])/.test(this.s.slice(this.i, this.i + 7))) {
      this.i += 6;
      r = this.delim();
    }
    const tall = /mfrac|msqrt|mmat|mlim|mcases|mbinom|mint|moverline/.test(inner);
    const cls = 'mdelim' + (tall ? ' tall' : '');
    return '<span class="' + cls + '">' + l + '</span>'
      + '<span class="mgrow">' + inner + '</span>'
      + '<span class="' + cls + '">' + r + '</span>';
  };

  /** \begin{…} … \end{…} */
  Parser.prototype.env = function () {
    const name = this.rawGroup().trim();
    const body = this.rawEnvBody();
    return renderEnv(name, body);
  };

  /** 把 \begin 到配对的 \end 之间的原文截出来 */
  Parser.prototype.rawEnvBody = function () {
    const start = this.i;
    let depth = 1, j = this.i;
    while (j < this.s.length) {
      if (this.s.startsWith('\\begin', j)) { depth++; j += 6; continue; }
      if (this.s.startsWith('\\end', j)) {
        depth--;
        if (depth === 0) break;
        j += 4;
        continue;
      }
      j++;
    }
    const body = this.s.slice(start, j);
    this.i = j;
    if (this.s.startsWith('\\end', this.i)) {
      this.i += 4;
      if (this.peek() === '{') this.rawGroup();
    }
    return body;
  };

  /* ── 环境：矩阵、分段、对齐 ── */

  function splitRows(src) {
    const out = [];
    let cur = '', depth = 0;
    for (let i = 0; i < src.length; i++) {
      if (src.startsWith('\\begin', i)) { depth++; cur += '\\begin'; i += 5; continue; }
      if (src.startsWith('\\end', i)) { depth = Math.max(0, depth - 1); cur += '\\end'; i += 3; continue; }
      if (depth === 0 && src[i] === '\\' && src[i + 1] === '\\') { out.push(cur); cur = ''; i++; continue; }
      cur += src[i];
    }
    out.push(cur);
    return out;
  }

  function splitCells(src) {
    const out = [];
    let cur = '', depth = 0, brace = 0;
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (c === '\\') {
        if (src.startsWith('\\begin', i)) depth++;
        if (src.startsWith('\\end', i)) depth = Math.max(0, depth - 1);
        cur += c;
        if (i + 1 < src.length) { cur += src[i + 1]; i++; }
        continue;
      }
      if (depth === 0) {
        if (c === '{') brace++;
        else if (c === '}') brace = Math.max(0, brace - 1);
        else if (c === '&' && brace === 0) { out.push(cur); cur = ''; continue; }
      }
      cur += c;
    }
    out.push(cur);
    return out;
  }

  function renderCell(src) {
    try {
      return new Parser(src).seq({});
    } catch (_) {
      return '<span class="mraw">' + esc(src) + '</span>';
    }
  }

  function renderEnv(name, body) {
    const kind = name.replace(/\*$/, '');
    let src = body;
    /* array / alignat 后面跟一列格式说明，扔掉 */
    if (kind === 'array' || kind === 'alignat') src = src.replace(/^\s*\{[^{}]*\}/, '');

    const rows = splitRows(src)
      .map(r => splitCells(r))
      .filter(cells => cells.some(c => String(c).replace(/\\|&|\s/g, '') !== ''));

    if (!rows.length) return '';

    const aligned = /^(aligned|align|alignat|split|gathered|gather|eqnarray)$/.test(kind);
    const cases = kind === 'cases' || kind === 'dcases';
    const cols = Math.max.apply(null, rows.map(r => r.length)) || 1;

    /*
     * 这里必须用 span 撑成网格，不能用 <table>：
     * 行内公式是放在 <p> 里的，浏览器遇到 <table> 会把 <p> 强行闭合，
     * 矩阵就会从公式中间掉出来（真踩过）。span 不存在这个问题。
     */
    let cellsHtml = '';
    rows.forEach((cells, ri) => {
      cells.forEach((c, ci) => {
        const align = cases ? ' ml' : (aligned ? (ci % 2 === 0 ? ' mr' : ' ml') : '');
        cellsHtml += '<span class="mcell' + align + '" data-r="' + ri + '" data-c="' + ci + '">'
          + renderCell(c) + '</span>';
      });
    });
    const grid = '<span class="mmat" style="grid-template-columns:repeat(' + cols + ',auto)">'
      + cellsHtml + '</span>';

    const fs = Math.min(5.4, 1.2 + 0.85 * rows.length).toFixed(2);
    const wrap = (l, r) =>
      '<span class="mdelim tall" style="font-size:' + fs + 'em">' + l + '</span>' + grid
      + '<span class="mdelim tall" style="font-size:' + fs + 'em">' + r + '</span>';

    switch (kind) {
      case 'pmatrix': return wrap('(', ')');
      case 'bmatrix': return wrap('[', ']');
      case 'Bmatrix': return wrap('{', '}');
      case 'vmatrix': return wrap('|', '|');
      case 'Vmatrix': return wrap('‖', '‖');
      case 'cases': case 'dcases':
        return '<span class="mcases"><span class="mcases-brace" style="font-size:'
          + fs + 'em">{</span>' + grid + '</span>';
      default:
        return grid;
    }
  }

  /* ── 小工具 ── */

  function accent(mark, inner) {
    return '<span class="maccent" data-a="' + esc(mark) + '">' + inner + '</span>';
  }

  const BB = { R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ', P: 'ℙ', E: '𝔼', F: '𝔽' };
  function blackboard(raw) {
    const s = String(raw || '');
    if (/^[A-Z]$/.test(s)) return esc(BB[s] || s);
    return esc(s);
  }

  /* 归一化：把常见的「模型手滑」拉回 TeX 认识的样子 */
  function normalize(src) {
    let s = String(src == null ? '' : src);
    s = s.replace(/\u2212/g, '-');                     // 真正的减号 → 连字符（统一间距）
    s = s.replace(/\\displaystyle|\\textstyle/g, '');
    s = s.replace(/\\[dt]frac/g, '\\frac');
    s = s.replace(/\\ce\{[^{}]*\}/g, m => m.slice(4, -1)); // \ce{H2O} → H2O
    /* Unicode 上标（模型有时直接打 ²）统一成 ^2，交给排版处理 */
    const SUP = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9' };
    s = s.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, run => '^{' + run.split('').map(c => SUP[c]).join('') + '}');
    /* 反斜杠后面直接换行（模型写飞了），补个空格 */
    s = s.replace(/\\\n/g, '\\\\ ');
    return s;
  }

  /* ── 对外 ── */

  function render(src, opts) {
    const o = opts || {};
    const raw = String(src == null ? '' : src);
    if (!raw.trim()) return '';
    try {
      const html = new Parser(normalize(raw)).seq({});
      const cls = 'mtex' + (o.display ? ' mtex-d' : '');
      return '<span class="' + cls + '">' + (html || '&nbsp;') + '</span>';
    } catch (e) {
      /* 渲染炸了就老老实实显示原文，不能让一句话消失 */
      return '<span class="mtex mtex-bad">' + esc(raw) + '</span>';
    }
  }

  /** 这段文字像不像公式？（用来判断反引号里该排成代码还是公式） */
  function looks(text) {
    const t = String(text == null ? '' : text).trim();
    if (!t) return false;
    if (/\\[A-Za-z]+/.test(t)) return true;                  // \frac \alpha \sum
    if (t.indexOf('\\(') >= 0 || t.indexOf('\\[') >= 0) return true;
    if (/\^\{?[0-9A-Za-z]/.test(t)) return true;             // x^2、x^{2}
    if (/_\{?[0-9]/.test(t)) return true;                    // a_{1}
    if (/\$[^$]+\$/.test(t)) return true;                    // $x$
    return false;
  }

  return { render, looks, GREEK, SYMBOLS, renderEnv };
});

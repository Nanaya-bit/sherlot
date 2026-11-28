'use strict';
/**
 * md.js — 对话气泡里的 Markdown + 公式排版。
 *
 * 顺序很重要：先把「代码块 / 公式」这些不能被 Markdown 规则碰的内容
 * 抽成占位符，再走行解析，最后把占位符换回来。
 * 否则 \(A^*\) 里的 * 会被当成加粗，矩阵里的 | 会被当成表格分隔线。
 *
 * 支持的写法：
 *   围栏代码 ``` … ```
 *   行内代码 `…`（内容是公式时按公式排）
 *   行内公式 \( … \) 或 $…$
 *   独立公式 \[ … \] 或 $$…$$
 *   裸环境 \begin{pmatrix}…\end{pmatrix}（模型忘了加定界符时兜底）
 */
(function (root, factory) {
  const MT = typeof MathTex !== 'undefined' ? MathTex
    : (typeof require === 'function' ? require('./math.js') : null);
  const api = factory(MT);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.MDRender = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (MathTex) {

  const esc = s => String(s == null ? '' : s)
    .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const TOK = '\u0001';

  /* 没包定界符的零散命令，换成符号；认不出来的原样留着 */
  const LEFTOVER = {
    '\\times': '×', '\\cdot': '·', '\\div': '÷', '\\pm': '±', '\\mp': '∓',
    '\\le': '≤', '\\leq': '≤', '\\ge': '≥', '\\geq': '≥',
    '\\ne': '≠', '\\neq': '≠', '\\approx': '≈', '\\equiv': '≡',
    '\\infty': '∞', '\\pi': 'π', '\\alpha': 'α', '\\beta': 'β', '\\gamma': 'γ',
    '\\delta': 'δ', '\\theta': 'θ', '\\lambda': 'λ', '\\mu': 'μ', '\\sigma': 'σ',
    '\\varphi': 'φ', '\\phi': 'φ', '\\omega': 'ω', '\\Delta': 'Δ', '\\Sigma': 'Σ',
    '\\Omega': 'Ω', '\\to': '→', '\\rightarrow': '→', '\\Rightarrow': '⇒',
    '\\in': '∈', '\\subset': '⊂', '\\cup': '∪', '\\cap': '∩',
    '\\sum': '∑', '\\prod': '∏', '\\int': '∫', '\\partial': '∂',
    '\\ldots': '…', '\\dots': '…', '\\cdots': '⋯',
    '\\quad': ' ', '\\qquad': '  ', '\\,': ' ', '\\;': ' ', '\\!': ''
  };

  function unwrap(s) {
    const t = String(s == null ? '' : s).trim();
    let m = t.match(/^\\\(([\s\S]*)\\\)$/);
    if (m) return m[1];
    m = t.match(/^\\\[([\s\S]*)\\\]$/);
    if (m) return m[1];
    m = t.match(/^\$\$([\s\S]*)\$\$$/);
    if (m) return m[1];
    m = t.match(/^\$([\s\S]*)\$$/);
    if (m) return m[1];
    return t;
  }

  function mathInline(body) {
    return MathTex.render(unwrap(body), { display: false });
  }
  function mathBlock(body) {
    return MathTex.render(unwrap(body), { display: true });
  }

  /* 反引号里这段东西，是公式还是代码？ */
  function looksMath(s) {
    const t = String(s == null ? '' : s).trim();
    if (!t || !MathTex) return false;
    if (MathTex.looks(t)) return true;
    return false;
  }

  function md(text) {
    const store = [];
    const put = (html, kind) => {
      store.push({ html, kind: kind || 'inline' });
      return TOK + (store.length - 1) + TOK;
    };

    let s = String(text == null ? '' : text).replace(/\r\n?/g, '\n');

    /* ① 围栏代码：整段保护，里面不解析公式 */
    s = s.replace(/```([^\n`]*)\n?([\s\S]*?)(?:```|$)/g, (m, lang, body) =>
      put('<pre class="mdpre"><code>' + esc(body.replace(/\n+$/, '')) + '</code></pre>', 'block'));

    /* ② 行内代码：内容像公式就按公式排（模型常把式子放进反引号） */
    s = s.replace(/`([^`\n]+)`/g, (m, body) =>
      looksMath(body)
        ? put(mathInline(body), 'math')
        : put('<code>' + esc(body) + '</code>', 'inline'));

    /* ③ 独立成行的公式 */
    s = s.replace(/\$\$([\s\S]*?)\$\$/g, (m, body) => put(mathBlock(body), 'block'));
    s = s.replace(/\\\[([\s\S]*?)\\\]/g, (m, body) => put(mathBlock(body), 'block'));
    s = s.replace(/\\\[([\s\S]*)$/, (m, body) => put(mathBlock(body), 'block'));   // 流式中还没闭上

    /* ④ 行内公式 */
    s = s.replace(/\\\(([\s\S]*?)\\\)/g, (m, body) => put(mathInline(body), 'math'));
    // 流式输出时右半个定界符还没到：先按公式排，别让人看见反斜杠（只在同一行内兜底）
    s = s.replace(/\\\(([^\n]*)$/, (m, body) => put(mathInline(body), 'math'));
    s = s.replace(/(^|[^\\$])\$([^$\n]+?)\$(?!\d)/g,
      (m, pre, body) => pre + put(mathInline(body), 'math'));

    /* ⑤ 裸环境兜底：\begin{pmatrix}…\end{pmatrix} 没包定界符。
       必须放在行内公式之后，否则会把 \( … \begin{cases}…\end{cases} … \) 里的内容先抢走。 */
    s = s.replace(/\\begin\{([A-Za-z*]+)\}([\s\S]*?)\\end\{\1\}/g,
      (m, name, body) => put(mathBlock('\\begin{' + name + '}' + body + '\\end{' + name + '}'), 'block'));

    /* ⑥ 零散的 TeX：分式、根式、常见符号（代码块已保护，不会误伤） */
    s = s.replace(/\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}/g,
      (m, a, b) => put(mathInline('\\frac{' + a + '}{' + b + '}'), 'math'));
    s = s.replace(/\\sqrt\{([^{}]*)\}/g, (m, a) => put(mathInline('\\sqrt{' + a + '}'), 'math'));
    s = s.replace(/\\[A-Za-z]+/g, m => (LEFTOVER[m] != null ? LEFTOVER[m] : m));

    /* ── 行解析 ── */
    const lines = s.split('\n');
    let out = '', list = null, table = null;

    const inline = str => esc(str)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`\n]+)`/g, '<code>$1</code>');

    const close = () => { if (list) { out += '</' + list + '>'; list = null; } };
    const flushTable = () => {
      if (!table) return;
      const rows = table.filter(r => !r.every(c => /^:?-{2,}:?$/.test(c)));
      if (rows.length) {
        out += '<table class="mdtable"><thead><tr>'
          + rows[0].map(c => '<th>' + inline(c) + '</th>').join('')
          + '</tr></thead><tbody>'
          + rows.slice(1).map(r => '<tr>' + r.map(c => '<td>' + inline(c) + '</td>').join('') + '</tr>').join('')
          + '</tbody></table>';
      }
      table = null;
    };

    for (const raw of lines) {
      const line = raw.replace(/\s+$/, '');
      const t = line.trim();

      /* 独占一行的公式：不塞进 <p>，居中独立排 */
      const lone = t.match(/^\u0001(\d+)\u0001$/);
      if (lone) {
        const item = store[+lone[1]];
        if (item && (item.kind === 'block' || item.kind === 'math')) {
          close();
          flushTable();
          out += item.kind === 'math'
            ? '<div class="mtex-line">' + item.html + '</div>'
            : '<div class="mdblock">' + item.html + '</div>';
          continue;
        }
      }

      if (/^\|.*\|$/.test(t)) {
        close();
        (table = table || []).push(t.replace(/^\||\|$/g, '').split('|').map(x => x.trim()));
        continue;
      }
      flushTable();
      if (!t) { close(); continue; }

      let m;
      if ((m = line.match(/^\s*[-*•]\s+(.*)$/))) {
        if (list !== 'ul') { close(); out += '<ul>'; list = 'ul'; }
        out += '<li>' + inline(m[1]) + '</li>';
        continue;
      }
      if ((m = line.match(/^\s*(\d+)[.、)]\s+(.*)$/))) {
        // 编号接着写：中间插了一段公式，列表会被切断，用 start 把号续上
        const n = Number(m[1]) || 1;
        if (list !== 'ol') { close(); out += '<ol' + (n > 1 ? ' start="' + n + '"' : '') + '>'; list = 'ol'; }
        out += '<li>' + inline(m[2]) + '</li>';
        continue;
      }
      close();
      if ((m = line.match(/^#{1,6}\s+(.*)$/))) { out += '<h4>' + inline(m[1]) + '</h4>'; continue; }
      if ((m = line.match(/^>\s?(.*)$/))) {
        // 「> 答案：…」单独排成答案行——这是解题模块的落款，得让人一眼看见
        const body = m[1].replace(/^\*\*答案\*\*\s*/, '答案');
        if (/^(?:最终答案|正确答案|答案)\s*[:：]/.test(body)) {
          out += '<div class="ans-line">' + inline(body) + '</div>';
        } else {
          out += '<blockquote>' + inline(m[1]) + '</blockquote>';
        }
        continue;
      }
      out += '<p>' + inline(line) + '</p>';
    }
    close();
    flushTable();

    return out.replace(/\u0001(\d+)\u0001/g, (m, i) => (store[+i] ? store[+i].html : ''));
  }

  return { md, esc, looksMath };
});

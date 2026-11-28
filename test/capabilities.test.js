'use strict';
/**
 * 能力层自测：搜索解析 / 文件提取 / 工具路由 / 推送规则 / 反馈生成
 * 不上网、不碰真档案（store 指到临时目录）
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const TMP = path.join(os.tmpdir(), 'sherlot-cap-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;
process.env.SHERLOT_SEARCH_KEY = '';

const web = require('../lib/web');
const extract = require('../lib/extract');
const agent = require('../lib/agent');
const serve = require('../lib/serve');
const push = require('../lib/push');
const tools = require('../lib/tools');
const store = require('../lib/store');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}

/* ---------- 1. 搜索结果的解析（不联网，喂固定 HTML） ---------- */
console.log('\n── 1. 搜索解析 ──');
{
  const html = `
  <div class="result results_links">
    <h2><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&amp;rut=1">上海甜品地图</a></h2>
    <a class="result__snippet">人均 40 左右，蔡嘉的拿破仑是招牌。</a>
  </div>
  <div class="result results_links">
    <h2><a class="result__a" href="https://example.org/b">Budget dessert</a></h2>
    <div class="result__snippet">cheap &amp; good</div>
  </div>`;
  const list = web.parseDdg(html, 5);
  ok('解析出两条', list.length === 2, list);
  ok('解开了 DDG 跳转链接', list[0].url === 'https://example.com/a', list[0].url);
  ok('实体被还原', list[1].snippet === 'cheap & good', list[1].snippet);
  ok('标题去标签', list[1].title === 'Budget dessert');

  const lite = `<a rel="nofollow" href="https://x.cn/p" class='result-link'>中文标题</a>`;
  const l = web.parseDdg(lite, 3);
  ok('兼容精简版', l.length === 1 && l[0].url === 'https://x.cn/p', l);

  ok('摘要去标签', web.stripTags('<b>粗</b>&nbsp;体') === '粗 体');
  ok('正文保留分段', web.htmlToText('<p>一</p><p>二</p>').includes('\n'));
  ok('脚本被剔掉', !web.htmlToText('<p>正文</p><script>evil()</script>').includes('evil'));
}

/* ---------- 2. 文件提取 ---------- */
console.log('\n── 2. 文件提取 ──');

/** 手搓一个 zip（store 模式，够测 docx 解析） */
function makeZip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, 'utf8');
    const nameBuf = Buffer.from(name, 'utf8');
    const crcTable = [];
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
    let crc = 0xffffffff;
    for (const b of data) crc = crcTable[(crc ^ b) & 0xff] ^ (crc >>> 8);
    crc = (crc ^ 0xffffffff) >>> 0;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(0, 8); lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, data);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8); ch.writeUInt16LE(0, 10); ch.writeUInt16LE(0, 12);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);

    offset += 30 + nameBuf.length + data.length;
  }
  const central = Buffer.concat(centrals);
  const local = Buffer.concat(locals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, central, eocd]);
}

(async () => {
  const txt = extract.extractBuffer(Buffer.from('第一行\n第二行', 'utf8'), 'note.txt');
  ok('纯文本可读', txt.ok && txt.text.includes('第二行'), txt.text);

  const gbk = Buffer.from([0xc4, 0xe3, 0xba, 0xc3]); // "你好" 的 GBK 编码
  const g = extract.extractBuffer(gbk, 'gbk.txt');
  ok('GBK 自动识别', g.text.trim() === '你好', g.text);

  const csv = extract.extractBuffer(Buffer.from('a,b\n1,2', 'utf8'), 't.csv');
  ok('csv 可读', csv.ok && csv.text.includes('1,2'));

  const docx = makeZip({
    '[Content_Types].xml': '<Types/>',
    'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>调研报告</w:t></w:r></w:p><w:p><w:r><w:t>第二段</w:t></w:r></w:p></w:body></w:document>'
  });
  const d = extract.extractBuffer(docx, '调研.docx');
  ok('docx 读出段落', d.ok && d.text.includes('调研报告') && d.text.split('\n').filter(Boolean).length === 2, d.text);
  ok('docx 认得类型', d.kind === 'docx' && d.label.includes('Word'));

  const xlsx = makeZip({
    'xl/sharedStrings.xml': '<sst><si><t>月份</t></si><si><t>金额</t></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row><row><c><v>3</v></c><c><v>1200</v></c></row></sheetData></worksheet>'
  });
  const x = extract.extractBuffer(xlsx, '账.xlsx');
  ok('xlsx 读出表头与数值', x.ok && x.text.includes('月份') && x.text.includes('1200'), x.text);

  const pptx = makeZip({
    'ppt/slides/slide1.xml': '<p:sld><a:p><a:r><a:t>第一页标题</a:t></a:r></a:p></p:sld>',
    'ppt/slides/slide2.xml': '<p:sld><a:p><a:r><a:t>第二页</a:t></a:r></a:p></p:sld>'
  });
  const p1 = extract.extractBuffer(pptx, '讲稿.pptx');
  ok('pptx 分页读', p1.ok && p1.text.includes('第 1 页') && p1.text.includes('第二页'), p1.text);

  const pdfRaw = Buffer.from(
    '%PDF-1.4\n1 0 obj<</Length 44>>stream\nBT /F1 12 Tf (Hello PDF) Tj ET\nendstream\nendobj\n', 'latin1');
  const pdf = extract.extractBuffer(pdfRaw, 'a.pdf');
  ok('未压缩 PDF 可读', pdf.ok && pdf.text.includes('Hello'), pdf.text || pdf.note);

  const png = Buffer.alloc(40);
  png.writeUInt32BE(0x89504e47, 0); png.write('PNG', 1, 'ascii');
  png.writeUInt32BE(800, 16); png.writeUInt32BE(600, 20);
  const img = extract.extractBuffer(png, 'shot.png');
  ok('图片读出尺寸', img.meta.width === 800 && img.meta.height === 600, img.meta);
  ok('图片不假装看懂内容', /多模态/.test(img.note));

  const doc = extract.extractBuffer(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), 'old.doc');
  ok('旧版 doc 老实说读不了', doc.ok === false && /docx/.test(doc.note));

  const big = extract.extractBuffer(Buffer.from('x'.repeat(30000), 'utf8'), 'big.txt');
  ok('超长自动截断', big.truncated && big.text.length < 30000 && big.chars === 30000);

  /* ---------- 3. 工具路由 ---------- */
  console.log('\n── 3. 工具路由 ──');
  const r1 = agent.route('帮我查一下上海 2026 年落户政策');
  ok('问政策 → 联网搜索', r1[0] && r1[0].name === 'web_search', r1);
  ok('搜索词去掉废话', r1[0].args.query.includes('落户') && !/帮我|查一下/.test(r1[0].args.query), r1[0].args);

  ok('问磁盘 → disk_space', agent.route('C 盘还剩多少空间')[0].name === 'disk_space');
  ok('问电量 → battery', agent.route('电池还有多少')[0].name === 'battery');
  ok('问进程 → processes', agent.route('哪个进程最占内存')[0].name === 'processes');
  ok('问配置 → sys_info', agent.route('我这台电脑什么配置')[0].name === 'sys_info');
  ok('开应用 → open_app', agent.route('帮我打开记事本')[0].name === 'open_app');
  ok('开应用参数正确', agent.route('帮我打开计算器')[0].args.app === '计算器');
  ok('给网址 → web_fetch', agent.route('看看 https://example.com/x 写了什么')[0].name === 'web_fetch');
  ok('路径 + 读 → file_extract', (() => {
    const r = agent.route('读一下 F:\\a\\b\\report.docx 讲了什么');
    return r.some(x => x.name === 'file_extract');
  })());
  ok('闲聊不调工具', agent.route('今天有点累，不太想说话').length === 0);
  ok('只有网址不再叠搜索', agent.route('https://a.cn/b').filter(x => x.name === 'web_search').length === 0);

  /* ---------- 4. 反馈与服务动作 ---------- */
  console.log('\n── 4. 反馈与服务化 ──');
  const analysis = {
    branches: [
      { title: '夜型作息', dim: 'routine', confidence: 0.72 },
      { title: '紧张型头痛', dim: 'health', confidence: 0.62 }
    ],
    cross: [{ title: '作息正在拖身体', dim: 'health', confidence: 0.78 }]
  };
  const fb = serve.feedback({ analysis });
  ok('反馈里有读到的内容', fb.read.length >= 1 && /作息/.test(fb.line), fb);
  ok('反馈里有用上', fb.used.length >= 1 && /负荷|睡点/.test(fb.used.join('')), fb.used);
  ok('工具轮次优先说工具', serve.feedback({
    analysis, toolResults: [{ ok: true, tool: 'web_search', data: { query: '落户' } }]
  }).used[0].includes('联网'));

  const lateState = {
    clues: [{ dim: 'routine', title: '夜型作息', detail: '三点睡', confidence: 0.8, kind: 'inference', at: '' }],
    reminders: [], messages: []
  };
  const night = serve.actions(lateState, new Date('2026-11-20T23:20:00'));
  ok('23 点给出睡点动作', night.some(a => a.key === 'night-owl'), night.map(a => a.key));

  const budgetState = {
    clues: [{ dim: 'finance', title: '预算敏感', detail: '太贵了', confidence: 0.66, kind: 'inference', at: '' }],
    reminders: [], messages: []
  };
  ok('预算 → 平价替代', serve.actions(budgetState, new Date('2026-11-20T15:00:00')).some(a => a.key === 'budget-swap'));

  /* ---------- 5. 推送规则 ---------- */
  console.log('\n── 5. 推送 ──');
  const now = new Date('2026-11-20T14:30:00');
  const dueState = {
    clues: [{ dim: 'routine', title: '夜型作息', detail: '三点睡', confidence: 0.8, kind: 'inference', at: '' }],
    reminders: [{ id: 'r1', title: '写调研报告', dueAt: '2026-11-20T15:00:00', done: false }],
    messages: [{ role: 'user', at: '2026-11-20T14:00:00' }],
    pushes: [], pushLog: {}
  };
  const due = push.evaluate(dueState, now);
  ok('临期会推', due.some(p => p.kind === 'due' && p.key === 'due:r1'), due.map(p => p.key));
  ok('临期带画像提醒', due.find(p => p.kind === 'due').body.includes('骨架'), due.find(p => p.kind === 'due').body);

  const again = push.evaluate(Object.assign({}, dueState, { pushLog: { 'due:r1': '2026-11-20T14:20:00' } }), now);
  ok('同一条不重复推', again.length === 0, again);

  const morning = push.evaluate({
    clues: [], reminders: [{ id: 'r2', title: '交稿', dueAt: '2026-11-20T18:00:00', done: false }],
    messages: [{ role: 'user', at: '2026-11-20T07:00:00' }], pushes: [], pushLog: {}
  }, new Date('2026-11-20T08:10:00'));
  ok('早间简报', morning.some(p => p.kind === 'morning'), morning.map(p => p.key));

  const stale = push.evaluate({
    clues: [{ dim: 'interest', title: '嗜甜', confidence: 0.8, kind: 'inference', at: '' }],
    reminders: [], messages: [{ role: 'user', at: '2026-11-15T10:00:00' }], pushes: [], pushLog: {}
  }, now);
  ok('三天没说话会召回', stale.some(p => p.kind === 'stale'), stale.map(p => p.key));

  const capped = push.evaluate(
    Object.assign({}, dueState, { reminders: [], staleAge: 0 }),
    new Date('2026-11-20T08:10:00')
  );
  ok('每日上限内', capped.filter(p => p.kind !== 'due').length <= push.DAILY_CAP);

  ok('取消勾选后不再推', push.evaluate(Object.assign({}, dueState, {
    reminders: [{ id: 'r1', title: '写调研报告', dueAt: '2026-11-20T15:00:00', done: true }]
  }), now).length === 0);

  /* ---------- 6. 工具清单 ---------- */
  console.log('\n── 6. 工具注册表 ──');
  const list = tools.list();
  ok('十二件工具', list.length === 12, list.map(t => t.name));
  ok('有做文件的工具', list.some(t => t.name === 'office_make'), list.map(t => t.name));
  ok('描述可读', list.every(t => t.desc && t.desc.length > 6));
  ok('提示词清单有参数', tools.spec().includes('web_search(query'));
  const bad = await tools.run('没有这个工具', {});
  ok('未知工具不抛异常', bad.ok === false && bad.model.includes('不存在'));

  /* ---------- 7. Office 成果 ---------- */
  console.log('\n── 7. Office 成果 ──');
  const dw = require('../lib/docwrite');
  const outline = require('../lib/outline');
  const office = require('../lib/office');
  const planner = require('../lib/planner');

  const spec = {
    title: '上海市经济调研报告提纲',
    subtitle: '2026-11-20',
    intro: ['按「现状—问题—建议」三段走。'],
    sections: [
      {
        heading: '一、现状',
        blocks: [
          { t: 'p', text: '先看三组数。' },
          { t: 'li', text: '**GDP**：近三年增速' },
          { t: 'table', rows: [['指标', '2025'], ['GDP 增速', '5.2%']] },
          { t: 'code', text: 'SELECT * FROM gdp;' }
        ]
      },
      { heading: '二、问题', blocks: [{ t: 'li', text: '外资流入放缓' }] }
    ],
    closing: '先跑通，再优雅。',
    sources: ['上海市统计局']
  };

  // 自己做出来的文件，自己的解析器要能读回去——这是闭环，不是自说自话
  const d1 = office.save('word', spec, { name: 't.docx' });
  const back = extract.extractFile(d1.path);
  ok('docx 能被读回', back.ok && back.kind === 'docx', back.kind);
  ok('docx 标题在', back.text.includes('上海市经济调研报告提纲'), back.text.slice(0, 60));
  ok('docx 条目在', back.text.includes('外资流入放缓'));
  ok('docx 表格在', back.text.includes('GDP 增速'));
  ok('docx 统计出页数字数', d1.stats.pages >= 1 && d1.stats.words > 30, d1.stats);

  const d2 = office.save('excel', spec, { name: 't.xlsx' });
  const xb = extract.extractFile(d2.path);
  ok('xlsx 能被读回', xb.ok && xb.kind === 'xlsx', xb.kind);
  ok('xlsx 是表结构', xb.text.includes('小节') && xb.text.includes('内容'), xb.text.slice(0, 60));

  const d3 = office.save('ppt', spec, { name: 't.pptx' });
  const pb = extract.extractFile(d3.path);
  ok('pptx 能被读回', pb.ok && pb.kind === 'pptx', pb.kind);
  ok('pptx 分页了', (pb.text.match(/第 \d+ 页/g) || []).length >= 3, pb.text.slice(0, 60));

  ok('文件名去掉非法字符', !/[\\/:*?"<>|]/.test(dw.fileName('word', 'a/b:c*?"<>|d', new Date())));
  ok('同名不覆盖', (() => {
    const a = office.save('word', spec, { name: 'dup.docx' });
    const b = office.save('word', spec, { name: 'dup.docx' });
    return a.path !== b.path && fs.existsSync(a.path) && fs.existsSync(b.path);
  })());

  // 正文 → 结构
  const md = [
    '## 一、这周的主线',
    '这周只有三件事要紧。',
    '- **周一**：写报告',
    '- 周三：刷题',
    '| 时段 | 干什么 |',
    '|---|---|',
    '| 上午 | 写报告 |',
    '> 先守住有明确时间的。'
  ].join('\n');
  const sp = outline.fromReply(md, {});
  ok('拆出小节', sp.sections.length === 1 && sp.sections[0].blocks.length >= 3, sp.sections.map(s => s.heading));
  ok('拆出条目', sp.sections[0].blocks.filter(b => b.t === 'li').length === 2);
  ok('拆出表格', sp.sections[0].blocks.some(b => b.t === 'table' && b.rows.length === 2));
  ok('引用变结语', sp.closing === '先守住有明确时间的。', sp.closing);
  ok('标题不带编号', sp.title === '这周的主线', sp.title);

  // 要不要做成文件
  ok('要 Word', (office.wanted('写一份这周的复习计划，做成 Word 交给我') || {}).kind === 'word');
  ok('要 Excel', (office.wanted('把这几个数据做成表格') || {}).kind === 'excel');
  ok('要 PPT', (office.wanted('做个PPT') || {}).kind === 'ppt');
  ok('指代前面那份', (office.wanted('把刚才那份做成PPT') || {}).fromPrevious === true);
  ok('只说换格式也指前面', (office.wanted('转成word格式') || {}).fromPrevious === true);
  ok('带了新数据就不算指前面', (office.wanted('把这几个数据转成表格') || {}).fromPrevious === false);
  ok('提醒不算要文件', office.wanted('提醒我今天下午三点写上海市经济调研报告') === null);
  ok('闲聊不算', office.wanted('我喜欢吃甜食') === null);
  ok('查东西不算', office.wanted('帮我查一下 2026 年放假安排') === null);

  // 本地引擎也要写得出正文，不然文件里是空的
  const planState = {
    clues: [{ dim: 'routine', title: '熬夜改代码', confidence: 0.8 }],
    reminders: [{ title: '写调研报告', dueAt: new Date(Date.now() + 20 * 3600e3).toISOString(), done: false }],
    messages: [], probes: []
  };
  const plan = planner.docRequest('写一份这周的复习计划，做成 Word 交给我', planState, new Date());
  ok('本地也写得出计划', !!plan && plan.includes('写调研报告') && plan.includes('| 时段 |'), (plan || '').slice(0, 80));
  ok('本地不抢闲聊', planner.docRequest('我喜欢吃甜食', planState, new Date()) === null);

  // 反馈条要提到这份文件
  const fbDoc = serve.feedback({ docs: [{ name: 'a.docx', opened: true, app: 'Word', label: 'Word' }] });
  ok('反馈里说做了文件', /做了一份《a\.docx》/.test(fbDoc.line), fbDoc.line);
  ok('反馈里说用 Word 打开', fbDoc.line.includes('Word'), fbDoc.line);

  console.log('\n' + (fail ? '✗ ' + fail + ' 项失败 / ' : '') + '✓ ' + pass + ' 项通过\n');
  try { store.dispose(); } catch (_) { }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { }
  process.exit(fail ? 1 : 0);
})();

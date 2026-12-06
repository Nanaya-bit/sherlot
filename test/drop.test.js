/*
 * 拖文件进来：主对话和工坊共用 js/drop.js。
 *
 * 这一份用假 DOM 真跑一遍事件——"听 dragenter/drop"这种代码，
 * 光看源码看不出对不对：蒙层会不会卡住、门厅里拖进来会不会被吞掉、
 * 一句提醒会不会弹两遍，都得真的走一遍才算数。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  ' + JSON.stringify(extra) : '')); }
}

/* ---------- 一个刚够用的假 DOM ---------- */

function makeEl(sel) {
  const listeners = {};
  const classes = new Set();
  const children = [];
  return {
    sel, hidden: true, textContent: '', children,
    classList: {
      contains: c => classes.has(c),
      add: c => classes.add(c),
      toggle: (c, on) => {
        const v = on === undefined ? !classes.has(c) : !!on;
        if (v) classes.add(c); else classes.delete(c);
        return v;
      }
    },
    addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
    fire(type, ev) {
      const e = Object.assign({ target: this }, ev || {});
      if (!e.preventDefault) e.preventDefault = function () { e.defaultPrevented = true; };
      (listeners[type] || []).forEach(fn => fn(e));
      return e;
    },
    contains(node) { return node === this || children.includes(node); },
    appendChild(n) { children.push(n); return n; }
  };
}

function makeWorld() {
  const nodes = {};
  const docListeners = {};
  const winListeners = {};
  const doc = {
    querySelector: sel => nodes[sel] || null,
    addEventListener: (t, fn) => { (docListeners[t] = docListeners[t] || []).push(fn); },
    fire(type, ev) {
      const e = Object.assign({}, ev || {});
      if (!e.preventDefault) e.preventDefault = function () { e.defaultPrevented = true; };
      (docListeners[type] || []).forEach(fn => fn(e));
      return e;
    }
  };
  const win = {
    addEventListener: (t, fn) => { (winListeners[t] = winListeners[t] || []).push(fn); },
    fire(type, ev) {
      const e = Object.assign({}, ev || {});
      (winListeners[type] || []).forEach(fn => fn(e));
      return e;
    }
  };
  const ctx = vm.createContext({ window: win, document: doc, console, Array, Math, Object, String, Date });
  const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'drop.js'), 'utf8');
  vm.runInContext(code, ctx, { filename: 'drop.js' });
  return {
    doc, win, nodes,
    api: win.SherlotDrop,
    add(sel) { const el = makeEl(sel); nodes[sel] = el; return el; }
  };
}

/** 一次"拖着文件"的合成事件 */
function fileDrag(files, extra) {
  const list = files || [];
  list.item = i => list[i];
  return Object.assign({
    dataTransfer: {
      types: ['Files'],
      files: list,
      items: list.map(f => ({ kind: 'file', type: f.type || '', getAsFile: () => f })),
      dropEffect: 'none'
    }
  }, extra || {});
}

const fakeFile = name => ({ name, size: 1234, type: 'image/png' });

/* ---------- 1. drop.js 自己 ---------- */

console.log('\n── 1. 判断"这一下拖的是不是文件" ──');
{
  const w = makeWorld();
  ok('types 里有 Files 就算', w.api.isFileDrag(fileDrag([fakeFile('a.png')])));
  ok('只有 items 里是 file 也算', w.api.isFileDrag({ dataTransfer: { items: [{ kind: 'file' }] } }));
  ok('拖一段选中的文字不算', !w.api.isFileDrag({ dataTransfer: { types: ['text/plain'], items: [{ kind: 'string' }] } }));
  ok('空事件不算', !w.api.isFileDrag(null) && !w.api.isFileDrag({}));
}

/* ---------- 2. 一个目标：主体行为 ---------- */

console.log('\n── 2. 拖进来 / 拖出去 / 松手 ──');
{
  const w = makeWorld();
  const view = w.add('.view[data-view="workshop"]');
  const zone = w.add('#wsDropZone');
  let got = null;
  const many = [];
  const rejects = [];
  w.api.bindDropTarget({
    view: '.view[data-view="workshop"]',
    zone: '#wsDropZone',
    onFile: f => { got = f; },
    onMany: files => many.push(files.length),
    onReject: m => rejects.push(m)
  });

  ok('绑上以后蒙层先是收着的', zone.hidden === true);

  const e1 = view.fire('dragenter', fileDrag([fakeFile('a.png')]));
  ok('拖进来就亮', zone.hidden === false && view.classList.contains('is-dropping'));
  ok('dragenter 挡掉了浏览器默认（不然会开新页面）', e1.defaultPrevented === true);

  view.fire('dragover', fileDrag([fakeFile('a.png')]));
  // 拖到子元素上会多来一次 enter + 一次 leave，计数不能把蒙层关掉
  view.fire('dragenter', fileDrag([fakeFile('a.png')]));
  view.fire('dragleave', fileDrag([fakeFile('a.png')]));
  ok('在子元素之间挪动，蒙层不闪', zone.hidden === false, { hidden: zone.hidden });
  view.fire('dragleave', fileDrag([fakeFile('a.png')]));
  ok('真拖出去才收起来', zone.hidden === true);

  const drop = view.fire('drop', fileDrag([fakeFile('b.png')]));
  w.doc.fire('drop', drop); // 文档级兜底也会收到同一个事件
  ok('松手就把文件交出去', got && got.name === 'b.png', got);
  ok('drop 也挡掉了默认行为', drop.defaultPrevented === true);
  ok('松手后蒙层收起', zone.hidden === true);
  ok('一份文件不会误报"一次读一份"', many.length === 0);

  const e2 = view.fire('drop', fileDrag([fakeFile('c.png'), fakeFile('d.png')]));
  ok('拖了两份：提醒只收第一份', many.length === 1 && many[0] === 2, many);
  ok('还是把第一份收下', got.name === 'c.png', got && got.name);
}

/* ---------- 3. 没进模块的工坊门厅 ---------- */

console.log('\n── 3. 门厅里拖进来：不该装作收下 ──');
{
  const w = makeWorld();
  const view = w.add('.view[data-view="workshop"]');
  const zone = w.add('#wsDropZone');
  let got = null;
  const rejects = [];
  w.api.bindDropTarget({
    view: '.view[data-view="workshop"]',
    zone: '#wsDropZone',
    ready: () => false,
    reject: '先进一个模块，再把文件拖进来',
    onReject: m => rejects.push(m),
    onFile: f => { got = f; }
  });

  const e = view.fire('dragenter', fileDrag([fakeFile('a.png')]));
  ok('门厅里拖着不放，蒙层不亮（不装作能收）', zone.hidden === true);
  ok('还是挡住默认行为', e.defaultPrevented === true);

  const d = view.fire('drop', fileDrag([fakeFile('a.png')]));
  ok('松手只提醒"先进一个模块"', rejects.length === 1 && /先进一个模块/.test(rejects[0]), rejects);
  ok('门厅里不把文件塞进模块', got === null);
  ok('松手同样挡住默认行为', d.defaultPrevented === true);
}

/* ---------- 4. 蒙层卡住的几种情况 ---------- */

console.log('\n── 4. 拖到窗口外松手：蒙层不能卡在那儿 ──');
{
  const w = makeWorld();
  const view = w.add('.view[data-view="workshop"]');
  const zone = w.add('#wsDropZone');
  w.api.bindDropTarget({
    view: '.view[data-view="workshop"]',
    zone: '#wsDropZone',
    onFile: () => { }
  });

  view.fire('dragenter', fileDrag([fakeFile('a.png')]));
  w.win.fire('dragend');
  ok('dragend 一次就收起来', zone.hidden === true);

  view.fire('dragenter', fileDrag([fakeFile('a.png')]));
  w.win.fire('blur');
  ok('窗口失焦也收起来', zone.hidden === true);
}

/* ---------- 5. 整页兜底 ---------- */

console.log('\n── 5. 丢在别处才提醒，丢在里面不插嘴 ──');
{
  const w = makeWorld();
  const ws = w.add('.view[data-view="workshop"]');
  const chat = w.add('.view[data-view="chat"]');
  chat.classList.add('is-on');
  ws.classList.add('is-on');
  const tips = [];
  w.api.bindDropGuard({ views: ['.view[data-view="chat"]', '.view[data-view="workshop"]'], toast: (m) => tips.push(m) });

  const inner = makeEl('.ws-room');
  ws.appendChild(inner);

  w.doc.fire('drop', fileDrag([fakeFile('a.png')], { target: inner }));
  ok('丢在工坊里：兜底不再插一句', tips.length === 0, tips);

  w.doc.fire('drop', fileDrag([fakeFile('a.png')], { target: { } }));
  ok('丢在别处：提醒一句', tips.length === 1 && /拖到对话框/.test(tips[0]), tips);

  // 两边各调一次，兜底只该装一份
  const tips2 = [];
  w.api.bindDropGuard({ views: ['.view[data-view="chat"]'], toast: (m) => tips2.push(m) });
  w.doc.fire('drop', fileDrag([fakeFile('a.png')], { target: {} }));
  ok('整页兜底只装一次（不会弹两遍）', tips2.length === 0 && tips.length === 2, { tips, tips2 });
}

/* ---------- 6. 页面上真的接上了 ---------- */

console.log('\n── 6. 页面接线：两个视图、两块蒙层、两个上传位 ──');
{
  const INDEX = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const APP = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  ok('drop.js 在 app.js 之前加载',
    INDEX.indexOf('/js/drop.js') > 0 && INDEX.indexOf('/js/drop.js') < INDEX.indexOf('/js/app.js'));
  ok('两块蒙层各自在自己的视图里',
    /id="dropZone"/.test(INDEX) && /id="wsDropZone"/.test(INDEX));

  const chatBind = APP.slice(APP.indexOf('function bindDropFile'), APP.indexOf('function bindWsDropFile'));
  const wsBind = APP.slice(APP.indexOf('function bindWsDropFile'), APP.indexOf('const WS_ACCEPT'));
  ok('主对话收下的文件进主对话的附件位', /zone: '#dropZone'[\s\S]{0,80}uploadFile\(f\)/.test(chatBind));
  ok('工坊收下的文件进模块自己的附件位', /zone: '#wsDropZone'[\s\S]{0,500}uploadWsFile\(f\)/.test(wsBind));
  ok('工坊这条路不碰主对话的 pendingFile', !/pendingFile\s*=/.test(wsBind));
}

console.log('\n' + (fail ? '有失败：' : '全部通过：') + pass + ' 项通过，' + fail + ' 项失败');
process.exit(fail ? 1 : 0);

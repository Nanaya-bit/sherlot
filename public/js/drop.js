/*
 * 把文件拖进某个视图。
 *
 * 主对话和工坊用的是同一套：以前工坊那边压根没绑 drop，
 * 拖过去的文件要么被浏览器当网页打开，要么什么都不发生。
 *
 * 单独放一个文件，是为了能用假 DOM 真跑一遍（test/drop.test.js）——
 * 这种"听事件"的代码光靠读代码看不出对不对。
 */
(function (root) {
'use strict';

/** 这一下拖的是不是文件（不是选中的文字、不是网页里拖的图） */
function isFileDrag(e) {
  const dt = e && e.dataTransfer;
  if (!dt) return false;
  if (dt.types && Array.prototype.indexOf.call(dt.types, 'Files') >= 0) return true;
  if (dt.items && dt.items.length) {
    return Array.prototype.some.call(dt.items, it => it && it.kind === 'file');
  }
  return false;
}

/**
 * 给一个视图绑上"拖进来"。
 *
 * 两个坑要躲：
 *   ① 拖到子元素上会连着触发 dragleave，计数器不对的话高亮会闪；
 *   ② 拖到框外一点，浏览器默认会把文件当网页打开，当前这一页就没了——
 *      所以 drop 里先 preventDefault，不管收不收。
 *
 * opt.ready 是"这一下能不能收"：主对话随时能收；工坊得先走进模块，
 * 在门厅里拖进来只该告诉他"先进一个模块"，不能装作收下了。
 */
function bindDropTarget(opt) {
  const doc = opt.document || (typeof document !== 'undefined' ? document : null);
  const win = opt.window || (typeof window !== 'undefined' ? window : null);
  if (!doc) return null;
  const view = doc.querySelector(opt.view);
  const zone = doc.querySelector(opt.zone);
  if (!view || !zone) return null;

  let depth = 0;
  const ready = () => (typeof opt.ready === 'function' ? !!opt.ready() : true);
  const show = on => {
    zone.hidden = !on;
    if (view.classList) view.classList.toggle('is-dropping', on);
  };
  // 拖到窗口外面才松手时，dragleave 有时压根不来，蒙层会卡在那儿挡着整屏
  const reset = () => { depth = 0; show(false); };

  view.addEventListener('dragenter', e => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    if (!ready()) return;
    depth++;
    show(true);
  });
  view.addEventListener('dragover', e => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    try { e.dataTransfer.dropEffect = 'copy'; } catch (_) { }
  });
  view.addEventListener('dragleave', e => {
    if (!isFileDrag(e)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) show(false);
  });
  view.addEventListener('drop', async e => {
    if (!isFileDrag(e)) return;
    // 先挡住：不管收不收，都不能让浏览器把文件当网页打开
    e.preventDefault();
    depth = 0;
    show(false);
    if (!ready()) {
      if (opt.reject && typeof opt.onReject === 'function') opt.onReject(opt.reject);
      return;
    }
    const files = e.dataTransfer && e.dataTransfer.files
      ? Array.prototype.slice.call(e.dataTransfer.files) : [];
    if (!files.length) return;
    if (files.length > 1 && typeof opt.onMany === 'function') opt.onMany(files);
    await opt.onFile(files[0]);
  });

  if (win && win.addEventListener) {
    win.addEventListener('dragend', reset);
    win.addEventListener('blur', reset);
  }
  doc.addEventListener('drop', reset);

  return { reset, view, zone };
}

/**
 * 整页兜底：不让浏览器把文件当网页打开；真丢在别处才提醒一句。只装一次。
 *
 * views 是"里面自己会收"的那几个视图。落在它们身上就不要再插一句——
 * 每个视图各装一份兜底的话，一句提醒会弹两遍。
 */
let guardBound = false;
function bindDropGuard(opt) {
  const doc = opt.document || (typeof document !== 'undefined' ? document : null);
  if (!doc || guardBound) return;
  guardBound = true;
  const views = (opt.views || []).map(sel => doc.querySelector(sel)).filter(Boolean);
  const toast = typeof opt.toast === 'function' ? opt.toast : () => { };
  doc.addEventListener('dragover', e => { if (isFileDrag(e)) e.preventDefault(); });
  doc.addEventListener('drop', e => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    const inside = views.some(v =>
      (!v.classList || v.classList.contains('is-on')) && v.contains && v.contains(e.target));
    if (inside) return;
    toast('把文件拖到对话框里就行', 'bad');
  });
}

root.SherlotDrop = { isFileDrag, bindDropTarget, bindDropGuard };
})(typeof window !== 'undefined' ? window : globalThis);

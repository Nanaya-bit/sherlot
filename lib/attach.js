'use strict';
/**
 * 附件：把上传的文件变成"模型真的能读的东西"。
 *
 * 分两路：
 *  - 文字类（docx / xlsx / pptx / pdf / txt…）：extract 已经把正文抠出来了，
 *    这里负责把"这是什么、该怎么读、正文在哪"写成一段模型看得懂的话；
 *  - 图片：没有 OCR，唯一的办法是把原图作为多模态消息一起发过去。
 *    发得过去就让它直接看图；发不过去（模型不支持 / 图太大 / 格式不认）
 *    就老实说"我没看到图"，绝不假装看过。
 *
 * 这一层不碰档案，也不做任何存储决定——存哪儿由 store 按当前模式（对话/旁路/工坊）决定。
 */
const fs = require('fs');

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp']);
// 这些是主流视觉接口都认的；bmp 不认，宁可说清楚，也不发过去撞 400
const VISION_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp'
};
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

function isImage(file) {
  return !!file && (file.kind === 'image' || IMAGE_EXT.has(String(file.ext || '').toLowerCase()));
}

function mimeOf(file) {
  return VISION_MIME[String((file && file.ext) || '').toLowerCase()] || '';
}

/** 这张图能不能真的发给模型看 */
function visionReady(file) {
  if (!isImage(file) || !file.ok) return false;
  if (!file.path) return false;
  if (!mimeOf(file)) return false;
  if (Number(file.bytes) > MAX_IMAGE_BYTES) return false;
  try { return fs.statSync(file.path).size <= MAX_IMAGE_BYTES; } catch (_) { return false; }
}

/** 原图 → data URL（只在这一轮的内存里待着，不写进档案） */
function dataUrl(file) {
  if (!visionReady(file)) return '';
  try {
    const mime = mimeOf(file);
    const buf = fs.readFileSync(file.path);
    return 'data:' + mime + ';base64,' + buf.toString('base64');
  } catch (_) { return ''; }
}

/**
 * 把图像挂到"最后一条 user 消息"上。
 * 返回 { messages, attached, reason }——attached=false 时调用方要按"没看到图"来说话。
 */
function withImage(messages, file) {
  const out = (messages || []).map(m => Object.assign({}, m));
  if (!visionReady(file)) {
    return { messages: out, attached: false, reason: reasonOf(file) };
  }
  const url = dataUrl(file);
  if (!url) return { messages: out, attached: false, reason: '图片读不出来' };

  let idx = -1;
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].role === 'user') { idx = i; break; }
  }
  if (idx < 0) return { messages: out, attached: false, reason: '这一轮没有用户消息' };

  const raw = out[idx].content;
  const text = typeof raw === 'string' ? raw : '';
  out[idx].content = [
    { type: 'text', text: text || '看看这张图。' },
    { type: 'image_url', image_url: { url } }
  ];
  return { messages: out, attached: true, reason: '' };
}

function reasonOf(file) {
  if (!file) return '没有文件';
  if (!isImage(file)) return '不是图片';
  if (!mimeOf(file)) return '这个图片格式模型不收（BMP 请另存为 PNG 或 JPG）';
  if (Number(file.bytes) > MAX_IMAGE_BYTES) return '图片超过 8MB';
  if (!file.ok) return file.note || '图片读不出来';
  return '图片读不出来';
}

function kb(n) {
  const b = Number(n) || 0;
  if (b < 1024) return b + ' B';
  if (b < 1024 * 1024) return Math.round(b / 1024) + ' KB';
  return (Math.round(b / 1048576 * 10) / 10) + ' MB';
}

function sizeText(file) {
  const m = (file && file.meta) || {};
  return m.width && m.height ? m.width + '×' + m.height : '';
}

/** 各种文件"该怎么读"的一句话——模型不需要猜格式 */
function readHint(kind) {
  if (kind === 'xlsx') return '读法：每行是一条记录，单元格之间用制表符分开；第一行通常是表头，空单元格表示这一列缺值。';
  if (kind === 'pptx') return '读法：【第 N 页】是分页，每页第一行通常是标题，后面是该页正文。';
  if (kind === 'docx') return '读法：按段落读；章节标题就是结构，表格按行列看。';
  if (kind === 'pdf') return '读法：正文按出现顺序排列，可能没有分页标记。';
  if (kind === 'text') return '读法：按纯文本读；csv 的第一行通常是表头。';
  return '';
}

/**
 * 生成给模型看的【他手边的东西】。
 * @param {object} file store 里的文件记录
 * @param {string} text 已提取的正文（可能为空）
 * @param {object} opt { limit, vision } —— vision 表示图像这一轮真的附上了
 */
function context(file, text, opt) {
  const o = opt || {};
  if (!file) return '';

  if (isImage(file)) {
    const meta = file.meta || {};
    const bits = [meta.format || String(file.ext || '').replace('.', '').toUpperCase() || '图片'];
    if (meta.width && meta.height) bits.push(meta.width + '×' + meta.height);
    bits.push(kb(file.bytes));
    const head = `【用户上传的图片】《${file.name}》（${bits.join('，')}）`;
    /*
     * 第三条路：主模型看不了图，但图里的文字已经被转出来了。
     * 来源有两种，得说清楚是哪种——"看图模型转的"和"本机认的"错不了太多，
     * 但后者完全没看过图的构图、图表、颜色，只能读字，别让它装作看了整张图。
     */
    const read = String(o.read || '').trim();
    if (read) {
      const head2 = o.source === 'ocr'
        ? head + '\n这张图没有直接发给模型（' + (o.model || '当前模型') + ' 看不了图），'
          + '但图里的文字已经在**本机**认出来了（系统自带识别，不经过任何模型，也不联网）。'
          + '下面是认出来的文字。'
        : head + `\n这张图没有直接发给模型（${o.model || '当前模型'} 看不了图），`
          + '而是先由看图模型把图里的内容转成了文字。下面是转写结果：';
      return head2 + '\n'
        + '识别可能认错字，数字、日期、代码这类关键信息如果和你的判断对不上，就跟他确认一句，不要自己改。'
        + (o.source === 'ocr'
          ? '另外：你拿到的是**文字**，不是图。图里的版式、配色、图表走势、圈画箭头你看不到，'
            + '别对这些发表意见；他要是问的是"这张图画得怎么样"，让他说说想看哪一块。'
          : '')
        + (file.note ? '\n附注：' + file.note : '')
        + '\n\n【图里的内容】\n' + read;
    }
    if (o.vision) {
      return head + '\n这张图已经作为图像一起发给你了。直接看图回答：'
        + '图里的文字、表格、公式、题目、代码、报错、界面元素都要读出来；'
        + '数字和单位按图里的写，看不清的字就说看不清，不要猜。'
        + (file.note ? '\n附注：' + file.note : '');
    }
    return head + '\n这次**图像内容没有随消息发给你**（' + (o.reason || reasonOf(file)) + '）。'
      + (o.model ? '当前模型是 ' + o.model + '，它读不到图像输入。' : '')
      + '不要假装看过这张图，也不要把文件名当内容。'
      + '你只能基于名字、格式、尺寸说事；真要处理，请他把图里的文字或题目贴出来，'
      + '或者换一个支持视觉的模型（GLM-4V / Qwen-VL / GPT-4o 这类）。'
      + (file.note ? '\n附注：' + file.note : '');
  }

  if (!file.ok) {
    return `【用户上传的文件】《${file.name}》没能读出正文：${file.note || '格式不支持'}。`
      + '不要假装看过它，如实说明，并告诉他怎么办（另存为 docx/xlsx/pptx，或把关键内容贴出来）。';
  }

  const body = String(text || '');
  const cap = Number(o.limit) || 6000;
  const cut = body.length > cap
    ? body.slice(0, Math.floor(cap * 0.8)) + '\n\n……（中间省略 ' + (body.length - cap) + ' 字）……\n\n' + body.slice(-Math.floor(cap * 0.15))
    : body;
  return `【用户上传的${file.label || '文件'}】《${file.name}》（${file.label || '文件'}，${file.chars || body.length} 字）`
    + (file.note ? `\n注意：${file.note}` : '')
    + (readHint(file.kind) ? '\n' + readHint(file.kind) : '')
    + `\n正文${body.length > cap ? '（节选）' : ''}：\n${cut}`;
}

/** 本地引擎（没配模型）时，对附件能说的人话 */
function localLine(file, text) {
  if (!file) return '';
  if (isImage(file)) {
    const meta = file.meta || {};
    const body = String(text || '').trim();
    /* 本机认出了字：本地引擎也能把图里的东西读给他看，不用把图重打一遍 */
    if (body) {
      const head0 = '【附件】《' + file.name + '》是一张' + (meta.format || '图片')
        + (meta.width && meta.height ? '，' + meta.width + '×' + meta.height : '')
        + '。本机从图里认出了 ' + body.length + ' 字：\n';
      const cut = body.slice(0, 600);
      return head0 + cut + (body.length > 600 ? '\n……（后面还有 ' + (body.length - 600) + ' 字）' : '')
        + '\n\n（只认字，图里的版式和画面看不到；要接着做，配个模型 Key 就行。）';
    }
    return '【附件】《' + file.name + '》是一张' + (meta.format || '图片')
      + (meta.width && meta.height ? '，' + meta.width + '×' + meta.height : '')
      + '。本地模式看不了图里的内容——把图上的题目或文字贴出来，我照着文字给你拆。';
  }
  if (!file.ok) {
    return '【附件】《' + file.name + '》没读出正文：' + (file.note || '格式不支持') + '。';
  }
  const body = String(text || '');
  if (!body) return '【附件】《' + file.name + '》里没有可读的文字。';
  const head = body.slice(0, 600);
  return '【附件】《' + file.name + '》读到了 ' + (file.chars || body.length) + ' 字。开头是：\n'
    + head + (body.length > 600 ? '\n……（后面还有 ' + (body.length - 600) + ' 字）' : '')
    + '\n\n本地模式只能读到文字，不能替你把它改成成品；配个模型 Key，我能接着往下做。';
}

module.exports = {
  IMAGE_EXT, MAX_IMAGE_BYTES,
  isImage, mimeOf, visionReady, dataUrl, withImage, reasonOf,
  sizeText, kb, readHint, context, localLine
};

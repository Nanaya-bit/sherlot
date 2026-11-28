'use strict';
/**
 * 附件自测
 *
 * 这里验的是"文件到了模型手里是什么样"：
 *  ① 图片能不能真的作为图像发出去（data URL、多模态消息、失败原因）；
 *  ② Word / Excel / PPT 的正文与"该怎么读"有没有写清；
 *  ③ 读不出来的时候，会不会老实说读不出来。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), 'sherlot-attach-test-' + Date.now().toString(36));
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

const extract = require('../lib/extract');
const attach = require('../lib/attach');
const docwrite = require('../lib/docwrite');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

/** 只造到 IHDR，够 imageMeta 读出宽高 */
function pngBuf(w, h) {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  b[24] = 8;
  b[25] = 6;
  return b;
}

function save(name, buf) {
  const p = path.join(DIR, name);
  fs.writeFileSync(p, buf);
  return p;
}

console.log('\n── 1. 图片：认得出来，也能发出去 ──');
const pngPath = save('题目截图.png', pngBuf(640, 360));
const imgFile = Object.assign(
  { path: pngPath },
  extract.extractBuffer(fs.readFileSync(pngPath), '题目截图.png'),
  { id: 'file_img' }
);
eq('认出是图片', imgFile.kind, 'image');
ok('读出宽高', imgFile.meta.width === 640 && imgFile.meta.height === 360, imgFile.meta);
ok('格式是 PNG', imgFile.meta.format === 'PNG');
ok('仍带"多模态"提示，不假装自己会 OCR', /多模态/.test(imgFile.note));
eq('isImage', attach.isImage(imgFile), true);
eq('mime 对', attach.mimeOf(imgFile), 'image/png');
eq('可以发给视觉模型', attach.visionReady(imgFile), true);

const url = attach.dataUrl(imgFile);
ok('data URL 前缀对', url.startsWith('data:image/png;base64,'));
ok('里面真有图的字节', url.length > 40);

console.log('\n── 2. 多模态消息：图挂在最后一条 user 上 ──');
const msgs = [
  { role: 'system', content: '你是工坊里的解题人' },
  { role: 'user', content: '这题怎么做' }
];
const r1 = attach.withImage(msgs, imgFile);
eq('附上了', r1.attached, true);
ok('最后一条变成数组', Array.isArray(r1.messages[1].content));
eq('文字还在第一位', r1.messages[1].content[0].text, '这题怎么做');
eq('第二位是图像', r1.messages[1].content[1].type, 'image_url');
ok('图像 URL 是 data URL', r1.messages[1].content[1].image_url.url.startsWith('data:image/png;base64,'));
eq('系统提示没被动', r1.messages[0].content, '你是工坊里的解题人');
eq('原消息没被改写（不是原地改）', typeof msgs[1].content, 'string');

const r2 = attach.withImage([{ role: 'user', content: '' }], imgFile);
eq('没打字时补一句"看看这张图"', r2.messages[0].content[0].text, '看看这张图。');

// 只挂最后一条 user：前面那一轮不该被改
const r3 = attach.withImage([
  { role: 'user', content: '上一轮' },
  { role: 'assistant', content: '答完了' },
  { role: 'user', content: '这一轮的图' }
], imgFile);
eq('前一轮不动', r3.messages[0].content, '上一轮');
eq('只改最后一条', r3.messages[2].content[0].text, '这一轮的图');

console.log('\n── 3. 发不出去的图：说清原因，不硬发 ──');
const missing = Object.assign({}, imgFile, { path: path.join(DIR, '不存在的图.png') });
eq('文件不在 → 不发', attach.visionReady(missing), false);
const r4 = attach.withImage(msgs, missing);
eq('消息保持纯文本', Array.isArray(r4.messages[1].content), false);
ok('给了原因', /读不出来/.test(r4.reason), r4.reason);

const bmpFile = Object.assign({}, extract.extractBuffer(Buffer.from('BM' + '\0'.repeat(60)), '旧图.bmp'), { path: save('旧图.bmp', Buffer.from('BM' + '\0'.repeat(60))), id: 'file_bmp' });
eq('BMP 认得是图片', attach.isImage(bmpFile), true);
eq('但视觉接口不收 BMP', attach.visionReady(bmpFile), false);
ok('原因里点名 BMP', /BMP/.test(attach.reasonOf(bmpFile)), attach.reasonOf(bmpFile));

const huge = Object.assign({}, imgFile, { bytes: 9 * 1024 * 1024 });
eq('超过 8MB 不发', attach.visionReady(huge), false);
ok('原因里说大小', /8MB/.test(attach.reasonOf(huge)), attach.reasonOf(huge));

console.log('\n── 4. 给模型看的文件上下文 ──');
const seeBlock = attach.context(imgFile, '', { vision: true });
ok('附上了就说"已经作为图像发给你"', /已经作为图像/.test(seeBlock), seeBlock);
ok('要求读图里的字', /文字、表格、公式/.test(seeBlock));
ok('图片块不写"0 字"', !/0 字/.test(seeBlock), seeBlock);

const blindBlock = attach.context(imgFile, '', { vision: false, reason: '模型不支持' });
ok('没附上就说"没有随消息发给你"', /没有随消息发给你/.test(blindBlock));
ok('明确禁止假装看过', /不要假装看过/.test(blindBlock));
ok('给了替代办法', /贴出来|视觉模型/.test(blindBlock));

const failFile = Object.assign({}, imgFile, { ok: false, note: '这个格式解析失败' });
ok('读不出的图片也明说', /没能读出正文|没有随消息发给你/.test(attach.context(failFile, '', { vision: false })));

console.log('\n── 5. Word：正文与读法都在 ──');
const docxBuf = docwrite.docx({
  title: '第三章 研究方法',
  intro: ['本章说明数据来源与处理方式。'],
  sections: [
    { heading: '3.1 数据来源', blocks: [{ t: 'p', text: '问卷于 2026 年 3 月发放，共回收 320 份。' }] },
    { heading: '3.2 变量说明', blocks: [{ t: 'li', text: '自变量：每周自习时长。' }, { t: 'li', text: '因变量：期末成绩。' }] }
  ]
});
const docxPath = save('第三章.docx', docxBuf);
const docFile = Object.assign({ id: 'file_docx', path: docxPath }, extract.extractBuffer(docxBuf, '第三章.docx'));
eq('读出 Word 正文', docFile.kind, 'docx');
ok('正文里有标题', /第三章 研究方法/.test(docFile.text), docFile.text.slice(0, 80));
ok('正文里有条目', /自变量/.test(docFile.text));
ok('读法提示是"按段落读"', /按段落读/.test(attach.readHint('docx')));
const docBlock = attach.context(docFile, docFile.text, { limit: 6000 });
ok('上下文带正文', /自变量/.test(docBlock));
ok('上下文带读法', /按段落读/.test(docBlock));
ok('标了字数', /字/.test(docBlock));

console.log('\n── 6. Excel / PPT 的读法（不塞正文也要教它怎么读）──');
ok('Excel：按行列、制表符', /制表符/.test(attach.readHint('xlsx')) && /表头/.test(attach.readHint('xlsx')));
ok('PPT：按页', /第 N 页/.test(attach.readHint('pptx')));
ok('未知类型不给瞎指导', attach.readHint('binary') === '');

console.log('\n── 7. 长文截断与失败说明 ──');
const long = '甲'.repeat(30000);
const cutBlock = attach.context(docFile, long, { limit: 1000 });
ok('超长会截断', /省略/.test(cutBlock), cutBlock.length);
ok('截断后仍比上限短', cutBlock.length < 4000, cutBlock.length);

const legacy = {
  id: 'file_doc', name: '旧讲义.doc', ext: '.doc', kind: 'legacy-office',
  label: '旧版 Office', bytes: 100, chars: 0, ok: false,
  note: '旧版 .doc/.xls/.ppt 是二进制格式，零依赖读不了。'
};
const legacyBlock = attach.context(legacy, '', {});
ok('读不出就直说', /没能读出正文/.test(legacyBlock));
ok('不假装看过', /不要假装看过/.test(legacyBlock));

console.log('\n── 8. 没配模型时：本地引擎怎么交代附件 ──');
ok('图片：说看不了图', /看不了图/.test(attach.localLine(imgFile, '')));
ok('图片：给了尺寸', /640×360/.test(attach.localLine(imgFile, '')));
ok('Word：给字数与开头', /读到了/.test(attach.localLine(docFile, docFile.text)) && /自变量/.test(attach.localLine(docFile, docFile.text)));
ok('失败：说没读出正文', /没读出正文/.test(attach.localLine(legacy, '')));
eq('没附件就什么都不说', attach.localLine(null, ''), '');

try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (_) { }

console.log('\n' + '─'.repeat(46));
console.log(fail ? '✗ 附件：' + pass + ' 过 / ' + fail + ' 挂' : '✓ 附件：' + pass + ' 项全部通过');
process.exit(fail ? 1 : 0);

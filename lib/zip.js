'use strict';
/**
 * 极简 zip 打包（只往外套，不往里解）
 *
 * Office 的 docx/xlsx/pptx 本质就是一个 zip 里塞几份 XML。
 * 我们不需要第三方库：deflate 用 Node 自带的 zlib，CRC32 自己算。
 *
 * 规矩：
 *   - [Content_Types].xml 排第一个（Office 的老习惯，排前面最不容易被挑刺）
 *   - 名字用 UTF-8 标位（通用标志位 0x0800），中文文件名不会变乱码
 *   - 压不小就用 store（方法 0），反正 Office 两种都认
 */
const zlib = require('zlib');

const TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function dosStamp(d) {
  const date = d || new Date();
  const time = ((date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1)) & 0xffff;
  const day = (((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()) & 0xffff;
  return { time, day };
}

/**
 * @param {Object} files  { 'word/document.xml': '<xml/>' | Buffer }
 * @param {Date}   [when] 打包时间（测试里好固定）
 * @returns {Buffer}
 */
function zip(files, when) {
  const names = Object.keys(files);
  const { time, day } = dosStamp(when);
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const name of names) {
    const raw = Buffer.isBuffer(files[name]) ? files[name] : Buffer.from(String(files[name]), 'utf8');
    const packed = zlib.deflateRawSync(raw, { level: 9 });
    const use = packed.length < raw.length;
    const body = use ? packed : raw;
    const method = use ? 8 : 0;
    const crc = crc32(raw);
    const nameBuf = Buffer.from(name, 'utf8');

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);        // 解压所需版本
    lh.writeUInt16LE(0x0800, 6);    // UTF-8 文件名
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(time, 10);
    lh.writeUInt16LE(day, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);        // 扩展字段长度
    locals.push(lh, nameBuf, body);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);        // 制作版本
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(time, 12);
    ch.writeUInt16LE(day, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);        // extra
    ch.writeUInt16LE(0, 32);        // comment
    ch.writeUInt16LE(0, 34);        // 起始磁盘
    ch.writeUInt16LE(0, 36);        // 内部属性
    ch.writeUInt32LE(0, 38);        // 外部属性
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);

    offset += 30 + nameBuf.length + body.length;
  }

  const local = Buffer.concat(locals);
  const central = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(names.length, 8);
  eocd.writeUInt16LE(names.length, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, central, eocd]);
}

module.exports = { zip, crc32 };

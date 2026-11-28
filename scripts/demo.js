'use strict';
/**
 * 演示模式：一份虚构档案 + 强制离线引擎
 *
 *   node scripts/demo.js              首次自动铺好演示档案，起在 7790
 *   node scripts/demo.js --reset      清空演示档案再铺一遍
 *   node scripts/demo.js --port 8080  换端口（其余参数原样传给 server.js）
 *
 * 两条硬规矩：
 *   1. 只认 data-demo（或你显式给的 SHERLOT_DATA），绝不允许指到真实档案 data/
 *   2. 强制 SHERLOT_OFFLINE=1：演示不依赖网络、不消耗 Key，断网也能跑完整条主线
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const REAL_DIR = path.join(ROOT, 'data');
const DEMO_DIR = path.join(ROOT, 'data-demo');

const RESET = process.argv.includes('--reset');
const dir = process.env.SHERLOT_DATA || DEMO_DIR;

if (path.resolve(dir) === path.resolve(REAL_DIR)) {
  console.error('');
  console.error('  [!] 演示模式不能用真实档案目录 data/。');
  console.error('      直接跑 node server.js 就是用真档案；演示请去掉 SHERLOT_DATA。');
  console.error('');
  process.exit(1);
}

// 必须在 require('../lib/store') 之前定好目录：store 在加载时就把 DATA_DIR 定死了
process.env.SHERLOT_DATA = dir;
process.env.SHERLOT_OFFLINE = '1';
const hasPort = process.argv.some(a => a === '--port' || a.startsWith('--port=')) || process.env.PORT;
if (!hasPort) process.env.PORT = '7790';

if (RESET) {
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('  已清空演示档案：' + dir);
}

const fresh = !fs.existsSync(path.join(dir, 'state.json'));
const store = require('../lib/store');

if (fresh) {
  require('./demo-seed').seed(store);
  console.log('  已铺好演示档案：虚构人物「林沐」，七条线索、三个情绪点、两份日程');
} else {
  console.log('  沿用已有演示档案：' + dir + '（想重来加 --reset）');
}

console.log('  演示模式：离线引擎 · 不联网 · 与真实档案 data/ 完全隔离');
console.log('');

require('../server');

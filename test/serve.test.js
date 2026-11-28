'use strict';
/**
 * 起服务那两件小事
 *
 * ① 端口被占：不该是一屏红色堆栈。占着就往后换一个，浏览器只在真起来了才打开。
 * ② JSON 压一压：/api/state 真档案 477KB，gzip 之后 94KB。
 *    小包不压（几十字节压完更大），客户没说要 gzip 也不压。
 *
 * 真起一个子进程，拿它的 stdout 和 HTTP 回包说话——这两件事都只在"真的跑起来"时才成立。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const zlib = require('zlib');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(os.tmpdir(), 'sherlot-serve-test-' + Date.now().toString(36));
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

function occupy(port) {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.once('error', rej);
    s.listen(port, '127.0.0.1', () => res(s));
  });
}

function get(port, p, headers) {
  return new Promise((res, rej) => {
    const req = http.get({ host: '127.0.0.1', port, path: p, headers: headers || {} }, r => {
      const chunks = [];
      r.on('data', d => chunks.push(d));
      r.on('end', () => res({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', rej);
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
  });
}

async function main() {
  console.log('\n起服务：端口被占 + JSON 压缩');

  const base = 8700 + Math.floor(Math.random() * 120);
  let blocker = null;
  try {
    blocker = await occupy(base);
  } catch (e) {
    console.log('  （跳过：' + base + ' 起不来监听，' + e.message + '）');
    process.exitCode = 0;
    return;
  }

  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(base),
      SHERLOT_HOST: '127.0.0.1',
      SHERLOT_DATA: DIR,
      SHERLOT_NO_OPEN: '1'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let out = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', d => { out += d; });
  let err = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', d => { err += d; });

  const deadline = Date.now() + 15000;
  while (Date.now() < deadline && !/地址\s+http/.test(out) && !/起不来|都占着/.test(out)) await sleep(80);

  ok('端口被占时说人话，不吐堆栈', /端口 \d+ 被占用了.*换成 \d+ 再试/.test(out), out.slice(0, 300));
  const m = /地址\s+http:\/\/127\.0\.0\.1:(\d+)/.exec(out);
  ok('换了个端口照样起来', !!m, out.slice(0, 300));
  ok('起来之后没有任何报错', !/起不来|都占着|Error:/.test(out), out.slice(0, 300));
  ok('stderr 是干净的（没把 EADDRINUSE 抛出来）', !/EADDRINUSE|throw/.test(err), err.slice(0, 300));

  const port = m ? Number(m[1]) : base + 1;
  ok('换的是下一个端口', port !== base, { base, port });

  /* ① gzip：说了 accept-encoding 就压，解开来还是原来那份 */
  const gz = await get(port, '/api/state', { 'accept-encoding': 'gzip' });
  ok('说了要 gzip 就压', gz.headers['content-encoding'] === 'gzip', gz.headers['content-encoding']);
  ok('带上 Vary，别让中间层串味', /accept-encoding/i.test(String(gz.headers.vary || '')), gz.headers.vary);
  let st = null;
  try { st = JSON.parse(zlib.gunzipSync(gz.body).toString('utf8')); } catch (e) { }
  ok('压过的解开还是完整的 state', !!(st && Array.isArray(st.clues) && st.dimensions), st && Object.keys(st).slice(0, 5));

  /* ② 没说要 gzip 就不压 */
  const raw = await get(port, '/api/state');
  ok('客户没说要 gzip 就不压', !raw.headers['content-encoding'], raw.headers['content-encoding']);
  let st2 = null;
  try { st2 = JSON.parse(raw.body.toString('utf8')); } catch (e) { }
  ok('不压也能直接解析', !!(st2 && st2.dimensions));

  /* ③ 小包不压：几十字节压完更大，纯亏 */
  const tiny = await get(port, '/api/health', { 'accept-encoding': 'gzip' });
  ok('小响应不压', !tiny.headers['content-encoding'], tiny.headers['content-encoding']);

  /* ④ Content-Length 得跟实际字节数对上，否则浏览器会等到超时 */
  ok('Content-Length 与实际一致', Number(gz.headers['content-length']) === gz.body.length,
    { head: gz.headers['content-length'], real: gz.body.length });

  try { child.kill(); } catch (e) { }
  blocker.close();
  await sleep(300);
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (e) { }

  console.log('\n起服务：' + pass + ' 项通过，' + fail + ' 项失败');
  if (fail) process.exitCode = 1;
}

main().catch(e => {
  console.log('  ✗ 测试本身出错：' + (e && e.message));
  process.exitCode = 1;
});

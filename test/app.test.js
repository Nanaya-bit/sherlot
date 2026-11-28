'use strict';
/**
 * 它是个应用，不是一个网页
 *
 * 这一层只做三件事，但三件都容易做错：
 *   ① 用 `--app` 开窗口：有 Chromium 就开成没有地址栏的应用窗口，没有就老实退回默认浏览器；
 *   ② 双击两次不能起两个进程：两份进程同时读写 state.json，后写的会把先写的盖掉；
 *   ③ 没有黑窗口可关的时候，得有个体面的出口（设置里的「退出程序」）。
 *
 * 真起服务、真发 HTTP、真点退出——只靠读代码看不出这些。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(os.tmpdir(), 'sherlot-app-test-' + Date.now().toString(36));

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

function get(port, p) {
  return new Promise((res, rej) => {
    const req = http.get({ host: '127.0.0.1', port, path: p }, r => {
      const chunks = [];
      r.on('data', d => chunks.push(d));
      r.on('end', () => res({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', rej);
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
  });
}

function post(port, p) {
  return new Promise((res, rej) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: { 'content-type': 'application/json' } }, r => {
      const chunks = [];
      r.on('data', d => chunks.push(d));
      r.on('end', () => res({ status: r.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', rej);
    req.end('{}');
  });
}

function boot(port, extraEnv) {
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port), SHERLOT_HOST: '127.0.0.1', SHERLOT_DATA: DIR, SHERLOT_NO_OPEN: '1'
    }, extraEnv || {}),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.out = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', d => { child.out += d; });
  child.err = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', d => { child.err += d; });
  child.exited = new Promise(res => child.on('exit', code => res(code)));
  return child;
}

async function waitListening(child, ms) {
  const deadline = Date.now() + (ms || 15000);
  while (Date.now() < deadline) {
    if (/地址\s+http/.test(child.out) || /已经在跑了/.test(child.out) || /起不来|都占着/.test(child.out)) return true;
    await sleep(60);
  }
  return false;
}

async function main() {
  console.log('\n应用形态：窗口 / 单实例 / 退出');
  fs.rmSync(DIR, { recursive: true, force: true });
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'state.json'), JSON.stringify({
    version: 1,
    messages: [], clues: [{ id: 'c1', dim: 'identity', kind: 'fact', title: '档案里的那条', confidence: 0.9 }], reminders: []
  }, null, 2), 'utf8');

  const shell = require('../lib/shell');

  /* ── ① 参数拼得对 ── */
  const args = shell.appArgs('http://127.0.0.1:7788');
  ok('用 --app 开，不是开一个标签页', args.includes('--app=http://127.0.0.1:7788'), args);
  ok('指定窗口大小，不用默认那一小条', args.some(a => /^--window-size=\d+,\d+$/.test(a)), args);
  ok('不给新用户弹欢迎页（会把应用窗口挡在后面）',
    args.includes('--no-first-run') && args.includes('--no-default-browser-check'), args);
  ok('候选浏览器里只有 Chromium 系（Firefox 没有 --app）',
    shell.chromiumList().every(p => !/firefox/i.test(p)), shell.chromiumList());

  /* ── ② 认人：是 Sherlot 才算 ── */
  const fakePort = 9300 + Math.floor(Math.random() * 40);
  const fake = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, engine: 'other' }));
  });
  await new Promise(r => fake.listen(fakePort, '127.0.0.1', r));
  ok('别的程序占着端口，不会认成自己', (await shell.probe(fakePort)) === null);
  fake.close();
  ok('端口上没人，也不会认成自己', (await shell.probe(fakePort)) === null);

  /* ── ③ 真起一份 ── */
  const port = 9100 + Math.floor(Math.random() * 60);
  const one = boot(port);
  const up = await waitListening(one);
  ok('服务起来了', up, one.out.slice(0, 300));

  const health = await get(port, '/api/health');
  let h = null;
  try { h = JSON.parse(health.body.toString('utf8')); } catch (e) { }
  ok('health 里报得出自己是 sherlot', !!(h && h.app === 'sherlot'), h);
  ok('health 说得清"是不是本机"（决定要不要显示退出按钮）', !!(h && h.local === true), h && h.local);
  ok('认得出自己：probe 命中', !!(await shell.probe(port)));

  /* ── ④ 装到桌面要的那份清单 ── */
  const man = await get(port, '/manifest.webmanifest');
  ok('清单能被取到', man.status === 200, man.status);
  ok('类型对（不对的话浏览器会当附件下载）',
    /application\/manifest\+json/.test(String(man.headers['content-type'])), man.headers['content-type']);
  let mj = null;
  try { mj = JSON.parse(man.body.toString('utf8')); } catch (e) { }
  ok('清单是合法 JSON，带名字与独立窗口', !!(mj && mj.name && mj.display === 'standalone'), mj && mj.display);
  ok('有 192 和 512 两个尺寸（缺一个就装不上）',
    !!(mj && ['192x192', '512x512'].every(s => (mj.icons || []).some(i => i.sizes === s))),
    mj && (mj.icons || []).map(i => i.sizes));
  const idx = await get(port, '/');
  const html = idx.body.toString('utf8');
  ok('首页挂上了这份清单', /rel="manifest"/.test(html) && /manifest\.webmanifest/.test(html));
  ok('手机加到主屏幕后是全屏（apple 那几个 meta 在）',
    /apple-mobile-web-app-capable/.test(html) && /apple-touch-icon/.test(html));
  const icon = await get(port, '/assets/icon-192.png');
  ok('图标真能取到，不是死链', icon.status === 200 && icon.body.length > 1000, icon.body.length);

  /* ── ⑤ 再双击一次：不许起第二份 ── */
  const before = fs.statSync(path.join(DIR, 'state.json'));
  const stateBefore = fs.readFileSync(path.join(DIR, 'state.json'), 'utf8');
  const two = boot(port);
  const done = await Promise.race([two.exited, sleep(6000).then(() => 'timeout')]);
  ok('第二份自己退了（不是抢端口，是让路）', done === 0, done);
  ok('它说清楚了为什么退', /已经在跑了/.test(two.out), two.out.slice(0, 300));
  ok('它没有动档案（一个字节都没写）',
    fs.readFileSync(path.join(DIR, 'state.json'), 'utf8') === stateBefore
    && fs.statSync(path.join(DIR, 'state.json')).mtimeMs === before.mtimeMs);
  ok('第一份还活着', (await get(port, '/api/health')).status === 200);

  /* ── ⑥ 体面的出口 ── */
  const q = await post(port, '/api/quit');
  ok('退出接口回 200', q.status === 200, q.status);
  ok('回的是"我这就退"，不是空响应', /"bye":\s*true/.test(q.body), q.body.slice(0, 120));
  const bye = await Promise.race([one.exited, sleep(4000).then(() => 'timeout')]);
  ok('进程真的退掉了（不是端口关了、进程还在）', bye === 0, bye);
  ok('退出前把档案写完了（没有只退不存）',
    JSON.parse(fs.readFileSync(path.join(DIR, 'state.json'), 'utf8')).clues.length === 1);

  try { one.kill(); } catch (e) { }
  await sleep(200);
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (e) { }

  console.log('\n应用形态：' + pass + ' 项通过，' + fail + ' 项失败');
  if (fail) process.exitCode = 1;
}

main().catch(e => {
  console.log('  ✗ 测试本身出错：' + (e && e.stack));
  process.exitCode = 1;
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (_) { }
});

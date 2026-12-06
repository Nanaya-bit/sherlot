'use strict';
/**
 * 局域网口令
 *
 * 这件事只有一个判据：**不是坐在这台机器前的人，打开那个地址能不能看见档案。**
 * 所以下面既测零件（生成 / 认 cookie / 连错锁定），也真起两个服务：
 *   · 单机模式：不该多一步输密码（一个人用的盒子，别给自己添堵）
 *   · 局域网模式：没口令连 /api/state 都拿不到；输一次之后 cookie 记得住
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const lan = require('../lib/lan');

const ROOT = path.join(__dirname, '..');
const BASE = path.join(os.tmpdir(), 'sherlot-lan-test-' + Date.now().toString(36));
fs.rmSync(BASE, { recursive: true, force: true });

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

function req(port, opt) {
  const o = Object.assign({ method: 'GET', path: '/', headers: {} }, opt || {});
  const body = o.body == null ? null : Buffer.from(o.body);
  const headers = Object.assign({}, o.headers);
  if (body) headers['content-length'] = body.length;
  return new Promise((res, rej) => {
    const r = http.request({ host: '127.0.0.1', port, path: o.path, method: o.method, headers }, x => {
      const chunks = [];
      x.on('data', d => chunks.push(d));
      x.on('end', () => res({
        status: x.statusCode, headers: x.headers, text: Buffer.concat(chunks).toString('utf8')
      }));
    });
    r.on('error', rej);
    r.setTimeout(5000, () => r.destroy(new Error('timeout')));
    if (body) r.write(body);
    r.end();
  });
}

async function boot(args, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')].concat(args), {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(8900 + Math.floor(Math.random() * 90)),
      SHERLOT_DATA: dir,
      SHERLOT_NO_OPEN: '1',
      SHERLOT_OFFLINE: '1'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', d => { out += d; });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', () => { });
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline && !/地址\s+http:\/\/(127\.0\.0\.1|[\d.]+):(\d+)/.test(out)) await sleep(80);
  /*
   * 输出是分块到的：看到"地址"那一行，说明它已经在打印启动信息了，
   * 但紧跟其后的"口令"经常在下一块里——那时就读，会偶发扑空（同一份代码四次错一次）。
   * 所以等到它不再增长为止，再交给断言。
   */
  let last = '', still = Date.now();
  while (Date.now() < deadline) {
    await sleep(40);
    if (out !== last) { last = out; still = Date.now(); continue; }
    if (Date.now() - still >= 150) break;
  }
  const m = /地址\s+http:\/\/(?:127\.0\.0\.1|[\d.]+):(\d+)/.exec(out);
  return { child, out: () => out, port: m ? Number(m[1]) : 0 };
}

function stop(child) {
  try { child.kill(); } catch (e) { }
}

async function main() {
  console.log('\n局域网口令');

  /* ── 零件 ── */
  ok('口令是八位、一个横杠、不带 0/O/1/I', /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/.test(lan.make()),
    lan.make());
  ok('小写、空格、缺横杠都算同一个', lan.same('abcd 2345', 'ABCD-2345') && lan.same('abcd2345', 'ABCD-2345'));
  ok('少一位就是不认', !lan.same('abcd-234', 'ABCD-2345'));
  ok('空口令不会跟空口令对上', !lan.same('', '') && !lan.same('---', ''));

  const saved = {};
  const store = { get: () => ({ config: saved }), save: () => { saved.saved = true; } };
  const first = lan.tokenOf(store, '');
  ok('第一次用：生成并写进 config', first.from === 'new' && saved.lanKey === first.token, first);
  ok('第二次用：还是同一个，不换', lan.tokenOf(store, '').token === first.token);
  ok('指定了口令就用指定的（不落盘）', lan.tokenOf(store, 'zz11-zz22').token === 'zz11-zz22');

  const rq = (h, ip) => ({ headers: h || {}, socket: { remoteAddress: ip || '192.168.1.9' } });
  ok('认 cookie', lan.from(rq({ cookie: 'a=1; sherlot_key=' + first.token + '; b=2' }), null, first.token).ok);
  ok('认请求头（脚本用）', lan.from(rq({ 'x-sherlot-key': first.token }), null, first.token).ok);
  ok('认 ?k=（复制链接用）', lan.from(rq({}), new URL('http://x/?k=' + first.token), first.token).ok);
  ok('什么都没有就是不认', !lan.from(rq({}), new URL('http://x/'), first.token).ok);
  ok('cookie 名不对不算', !lan.from(rq({ cookie: 'sherlot= ' + first.token }), null, first.token).ok);

  ok('本机认得出', lan.isLocal(rq({}, '127.0.0.1')) && lan.isLocal(rq({}, '::ffff:127.0.0.1')));
  ok('手机不是本机', !lan.isLocal(rq({}, '192.168.1.7')));
  ok('伪造 X-Forwarded-For 骗不过本机判定',
    !lan.isLocal({ headers: { 'x-forwarded-for': '127.0.0.1' }, socket: { remoteAddress: '192.168.1.7' } }));

  ok('跳转只往本站去（//evil.com 打回来）', lan.safeTo('//evil.com') === '/', lan.safeTo('//evil.com'));
  ok('正常路径照留', lan.safeTo('/api/state?a=1') === '/api/state?a=1');

  const html = lan.page({ to: '/x', bad: '口令不对' });
  ok('输口令那页有输入框、把来路带上', /name="k"/.test(html) && /value="\/x"/.test(html), html.slice(0, 60));
  ok('那页不夹带口令', !html.includes(first.token));
  ok('那页不靠外部 css/js（此时静态资源也要口令）', !/<link[^>]+href="\/css/.test(html) && !/<script[^>]+src=/.test(html));

  /* ── 局域网模式：真起服务 ── */
  const dA = path.join(BASE, 'lan');
  const A = await boot(['--lan', '--key-all', '--key', 'TEST-2345'], dA);
  ok('局域网模式起得来', A.port > 0, A.out().slice(0, 300));
  if (A.port) {
    const P = A.port;
    const health = await req(P, { path: '/api/health' });
    ok('/api/health 放行（先分得清是网络还是口令）', health.status === 200 && /ok/.test(health.text), health.status);

    const home = await req(P, { path: '/' });
    ok('没口令打开首页 → 输口令那页', home.status === 200 && /SHERLOT · LAN/.test(home.text), home.status);
    ok('……页面上看不到界面（也没机会看到档案）', !/case-no|实时推理/.test(home.text));

    const st0 = await req(P, { path: '/api/state' });
    ok('没口令拿 /api/state → 401', st0.status === 401, st0.status);
    ok('401 里说了要什么，前端好提示', /needKey/.test(st0.text), st0.text.slice(0, 120));
    ok('401 里没有档案', !/clues/.test(st0.text));

    const bad = await req(P, { method: 'POST', path: '/__key', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'k=WRONG-999&to=/' });
    ok('口令错了还是那页 + 一行红字', bad.status === 403 && /口令不对/.test(bad.text), bad.status);
    const still = await req(P, { path: '/api/state' });
    ok('错了之后照样进不去（没有偷偷给个 cookie）', still.status === 401 && !/set-cookie/i.test(JSON.stringify(still.headers)));

    const good = await req(P, { method: 'POST', path: '/__key', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'k=test-2345&to=%2F' });
    const ck = String(good.headers['set-cookie'] || '');
    ok('口令对了 → 303 跳回去', good.status === 303 && good.headers.location === '/', good.status);
    ok('种了 cookie，且 HttpOnly', /sherlot_key=TEST-2345/.test(ck) && /HttpOnly/i.test(ck), ck);
    ok('cookie 有期限（不用每次都输）', /Max-Age=\d{6,}/.test(ck), ck);

    const cookie = ck.split(';')[0];
    const st1 = await req(P, { path: '/api/state', headers: { cookie } });
    ok('带上 cookie 就能拿到档案了', st1.status === 200 && /"clues"/.test(st1.text), st1.status);

    const st2 = await req(P, { path: '/api/state', headers: { 'x-sherlot-key': 'TEST-2345' } });
    ok('脚本用请求头也进得来', st2.status === 200, st2.status);

    const viaUrl = await req(P, { path: '/?k=TEST-2345' });
    ok('?k= 进来 → 收下 cookie 再跳', viaUrl.status === 303 && /sherlot_key=TEST-2345/.test(String(viaUrl.headers['set-cookie'])));
    ok('跳过去的地址里没有口令了（不进历史记录）', viaUrl.headers.location === '/', viaUrl.headers.location);

    const sub = await req(P, { path: '/api/state', headers: { cookie: 'sherlot_key=TEST-2345' } });
    ok('子路径 / 接口一律认这个 cookie', sub.status === 200);

    // 连错锁定：连续错 5 次，第 6 次直接 429
    let codes = [];
    for (let i = 0; i < 6; i++) {
      const r = await req(P, { method: 'POST', path: '/__key', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'k=TRY-' + i });
      codes.push(r.status);
    }
    ok('连错五次要慢下来（第 6 次 429）', codes.slice(0, 5).every(c => c === 403) && codes[5] === 429, codes);
    const cooled = await req(P, { method: 'POST', path: '/__key', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'k=TEST-2345' });
    ok('锁着的时候连正确的口令也不放（别给人试的余地）', cooled.status === 429, cooled.status);
  }
  stop(A.child);
  await sleep(250);

  /* ── 单机模式：不该多这一步 ── */
  const dB = path.join(BASE, 'solo');
  const B = await boot([], dB);
  if (B.port) {
    const st = await req(B.port, { path: '/api/state' });
    ok('单机模式不需要口令，直接给档案', st.status === 200 && /"clues"/.test(st.text), st.status);
    const home = await req(B.port, { path: '/' });
    ok('单机模式首页照旧是界面', /case-no|实时推理/.test(home.text));
  } else {
    ok('单机模式起得来', false, B.out().slice(0, 200));
  }
  ok('单机模式不打印口令', !/口令/.test(B.out()), B.out().slice(0, 200));
  stop(B.child);
  await sleep(250);

  /* ── 不指定口令：自己生成、写进 config、打在窗口里 ── */
  const dC = path.join(BASE, 'auto');
  const C = await boot(['--lan', '--key-all'], dC);
  const line = /口令\s+([2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4})/.exec(C.out());
  ok('没指定就自己生成一个，并打在启动窗口里', !!line, C.out().split('\n').filter(l => /口令/.test(l)));
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(path.join(dC, 'config.json'), 'utf8')); } catch (e) { }
  ok('生成的口令记进了 config.json（重启不变）', !!line && cfg.lanKey === line[1], { got: cfg.lanKey, want: line && line[1] });
  ok('窗口里说了"新生成"', /新生成/.test(C.out()));
  if (C.port && line) {
    const st = await req(C.port, { path: '/api/state', headers: { 'x-sherlot-key': line[1] } });
    ok('生成的那个能直接用', st.status === 200, st.status);
  } else if (C.port) {
    ok('生成的那个能直接用', false);
  }
  stop(C.child);

  await sleep(300);
  try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (e) { }

  console.log('\n局域网口令：' + pass + ' 项通过，' + fail + ' 项失败');
  if (fail) process.exitCode = 1;
}

main().catch(e => {
  console.log('  ✗ 测试本身出错：' + (e && e.message));
  try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { }
  process.exitCode = 1;
});

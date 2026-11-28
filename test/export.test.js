'use strict';
/**
 * 一键导出：赛前按一下，拿到的东西能不能信
 *
 * 这条链路只有一句话的需求——"把 data/ 打包给我"，但错了就是灾难：
 *   ① 包里少一份档案      → 恢复时正好缺评委要看的那条线索
 *   ② 包里有 Key          → 发给别人看一次，账号就漏了
 *   ③ 点下去没反应        → 现场最怕这个
 *
 * 所以这里分两段验：先验模块本身（包里有什么、没了什么），
 * 再真起一个服务点一下按钮背后那个地址（200、zip、文件名、长度对得上）。
 *
 * 全跑在临时目录里，绝不碰真档案。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(os.tmpdir(), 'sherlot-export-test-' + Date.now().toString(36));

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** 解 zip：只认得 lib/zip.js 写出来的那种（本地头 + 方法 0/8） */
function unzip(buf) {
  const out = new Map();
  let i = 0;
  while (i + 30 <= buf.length && buf.readUInt32LE(i) === 0x04034b50) {
    const method = buf.readUInt16LE(i + 8);
    const csize = buf.readUInt32LE(i + 18);
    const nlen = buf.readUInt16LE(i + 26);
    const elen = buf.readUInt16LE(i + 28);
    const name = buf.slice(i + 30, i + 30 + nlen).toString('utf8');
    const start = i + 30 + nlen + elen;
    const body = buf.slice(start, start + csize);
    out.set(name, method === 8 ? zlib.inflateRawSync(body) : body);
    i = start + csize;
  }
  return out;
}

function textOf(map, name) {
  const b = map.get(name);
  return b ? b.toString('utf8') : null;
}

function jsonOf(map, name) {
  try { return JSON.parse(textOf(map, name)); } catch (e) { return null; }
}

function seed() {
  fs.rmSync(DIR, { recursive: true, force: true });
  const w = (rel, body) => {
    const full = path.join(DIR, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
  };
  w('state.json', JSON.stringify({
    version: 1,
    config: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'sk-MAIN-SECRET', searchKey: 'tvly-MAIN' },
    messages: [{ id: 'm1', role: 'user', text: '我最近总分不清主次' }],
    clues: [
      { id: 'c1', dim: 'identity', kind: 'fact', title: '大二在读', confidence: 0.92, at: '2026-11-27T10:00:00.000Z' },
      { id: 'c2', dim: 'habit', title: '凌晨才睡', confidence: 0.7, at: '2026-11-27T10:01:00.000Z' }
    ],
    reminders: [{ id: 'r1', title: '交报名表', dueAt: '2026-11-29T15:00:00.000Z' }]
  }, null, 2));
  w('assistants.json', JSON.stringify({ activeId: 'default', list: [{ id: 'default' }, { id: 'a2' }] }));
  w('config.json', JSON.stringify({ model: 'deepseek-chat', apiKey: 'sk-CFG-SECRET', lanKey: 'ABCD-2345' }));
  w('backups/state-2026-11-27.json', JSON.stringify({ clues: [{ title: '昨天那条' }], config: { apiKey: 'sk-OLD-SECRET' } }));
  w('assistants/a2/state.json', JSON.stringify({ clues: [], messages: [], config: { apiKey: 'sk-A2-SECRET' } }));
  w('docs/报告.docx', 'not-really-a-docx');
  w('files/note.txt', '附件正文');
  w('wallpaper.jpg', Buffer.alloc(2048, 7));
  w('.trash/old.json', '{"deleted":true}');
  w('state.json.bak-111111', '{"legacy":true}');
  w('state.json.tmp', '{"partial":true}');
}

function get(port, p) {
  return new Promise((res, rej) => {
    const req = http.get({ host: '127.0.0.1', port, path: p }, r => {
      const chunks = [];
      r.on('data', d => chunks.push(d));
      r.on('end', () => res({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', rej);
    req.setTimeout(8000, () => req.destroy(new Error('timeout')));
  });
}

async function main() {
  console.log('\n一键导出');
  seed();

  const backup = require('../lib/backup');

  /* ── ① 包里有什么 ── */
  const pack = backup.make({ dir: DIR, now: new Date('2026-11-28T16:10:00') });
  ok('文件名带日期时间，一眼知道是哪天导的', pack.name === 'sherlot-data-20261128-1610.zip', pack.name);

  const map = unzip(pack.buffer);
  ok('是能解开的 zip（中央目录在最后）', pack.buffer.readUInt32LE(pack.buffer.length - 22) === 0x06054b50);
  ok('说明排在最前面，解开先看到怎么用', Array.from(map.keys())[0] === 'README.txt', Array.from(map.keys()));

  const want = ['README.txt', 'manifest.json', 'state.json', 'assistants.json', 'config.redacted.json',
    'backups/state-2026-11-27.json', 'assistants/a2/state.json'];
  ok('该带的档案一份不少', want.every(n => map.has(n)), Array.from(map.keys()));

  const st = jsonOf(map, 'state.json');
  ok('主档案原样带出来（线索/消息/日程都在）',
    !!(st && st.clues.length === 2 && st.messages.length === 1 && st.reminders.length === 1),
    st && { c: (st.clues || []).length, m: (st.messages || []).length });

  const a2 = jsonOf(map, 'assistants/a2/state.json');
  ok('别的助手那一格也带着', !!a2);
  ok('按天留底也带着（回退要用）', map.has('backups/state-2026-11-27.json'));

  /* ── ② 包里没有什么（Key / 临时 / 大件） ── */
  let all = '';
  for (const [, b] of map) all += b.toString('latin1');
  ok('主档案里的 Key 没出去', !all.includes('sk-MAIN-SECRET'));
  ok('搜索 Key 没出去', !all.includes('tvly-MAIN'));
  ok('留底里的旧 Key 没出去', !all.includes('sk-OLD-SECRET'));
  ok('别的助手那格的 Key 没出去', !all.includes('sk-A2-SECRET'));
  ok('局域网口令没出去', !all.includes('ABCD-2345'));

  const cfg = jsonOf(map, 'config.redacted.json');
  ok('配置改名成 redacted，解开不会顺手盖掉真配置', !map.has('config.json') && !!cfg);
  ok('字段留着、值抹了：恢复后知道缺哪个', !!(cfg && cfg.apiKey === '' && cfg.lanKey === '' && cfg.model === 'deepseek-chat'), cfg);
  ok('抹掉的 Key 记进了清单', (pack.manifest.redacted || []).length >= 3, pack.manifest.redacted);

  ok('默认不带成品（docs/）', !map.has('docs/报告.docx'));
  ok('默认不带附件（files/）', !map.has('files/note.txt'));
  ok('默认不带背景图', !map.has('wallpaper.jpg'));
  ok('回收站不带', !map.has('.trash/old.json'));
  ok('旧版散备份、写了一半的 tmp 不带',
    !map.has('state.json.bak-111111') && !map.has('state.json.tmp'));

  /* ── ③ 说明与清单 ── */
  const readme = textOf(map, 'README.txt') || '';
  ok('说明里写了怎么恢复', readme.includes('data/') && readme.includes('Ctrl+C'));
  ok('说明里讲了 Key 已抹掉', /重填/.test(readme) && /Key/.test(readme));
  ok('说明里列出了没带的东西', readme.includes('docs/'));

  const man = jsonOf(map, 'manifest.json');
  ok('清单数得出条数', !!(man && man.counts.clues === 2 && man.counts.messages === 1 && man.counts.reminders === 1));
  ok('清单认得出有几个助手', !!(man && man.counts.assistants === 2), man && man.counts);
  ok('说明里也写了这份档案有多少东西', readme.includes('2 条线索') && readme.includes('1 条日程'));

  /* ── ④ 勾了"连附件一起"就真带上 ── */
  const full = backup.make({ dir: DIR, includeFiles: true, now: new Date('2026-11-28T16:20:00') });
  const fmap = unzip(full.buffer);
  ok('带上成品与附件', fmap.has('docs/报告.docx') && fmap.has('files/note.txt') && fmap.has('wallpaper.jpg'));
  ok('带附件时 Key 照样抹掉', !Array.from(fmap.values()).some(b => b.toString('latin1').includes('sk-MAIN-SECRET')));
  ok('带附件时 zip 明显更大', full.buffer.length > pack.buffer.length);

  /* ── ⑤ 设置面板先问的那句"要装多少" ── */
  const info = backup.info({ dir: DIR });
  ok('info 说得出几个文件、多大', info.files === 5 && info.bytes > 0, info.files);
  ok('info 和真包里的文件数对得上', info.files === map.size - 2, { info: info.files, zip: map.size });
  ok('info 说得出跳过几项', info.skipped.length >= 5, info.skipped.map(s => s.name));

  /* ── ⑥ 真点一下：地址通不通 ── */
  const port = 8900 + Math.floor(Math.random() * 90);
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port), SHERLOT_HOST: '127.0.0.1', SHERLOT_DATA: DIR, SHERLOT_NO_OPEN: '1'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', d => { out += d; });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', () => { });

  const deadline = Date.now() + 15000;
  while (Date.now() < deadline && !/地址\s+http/.test(out)) await sleep(80);
  const m = /地址\s+http:\/\/127\.0\.0\.1:(\d+)/.exec(out);
  const real = m ? Number(m[1]) : port;

  if (!m) {
    ok('服务起来了（后面几项才有意义）', false, out.slice(0, 300));
  } else {
    const r = await get(real, '/api/backup');
    ok('导出地址回 200', r.status === 200, r.status);
    ok('回的是 zip', /application\/zip/.test(String(r.headers['content-type'])), r.headers['content-type']);
    ok('浏览器拿到的是附件、带文件名',
      /attachment/.test(String(r.headers['content-disposition'])) && /\.zip"/.test(String(r.headers['content-disposition'])),
      r.headers['content-disposition']);
    ok('Content-Length 与字节数一致（不然浏览器等到超时）',
      Number(r.headers['content-length']) === r.body.length, { head: r.headers['content-length'], real: r.body.length });

    const live = unzip(r.body);
    ok('点一下真能拿到完整档案', live.has('state.json') && live.has('README.txt'), Array.from(live.keys()));
    ok('服务端导出的包也没有 Key',
      !Array.from(live.values()).some(b => b.toString('latin1').includes('sk-MAIN-SECRET')));

    const r2 = await get(real, '/api/backup/info');
    let j2 = null;
    try { j2 = JSON.parse(r2.body.toString('utf8')); } catch (e) { }
    ok('info 地址回的是能用的 JSON', r2.status === 200 && !!(j2 && j2.files > 0), j2 && j2.files);

    const r3 = await get(real, '/api/backup/info?files=1');
    let j3 = null;
    try { j3 = JSON.parse(r3.body.toString('utf8')); } catch (e) { }
    ok('勾了附件，info 的字节数跟着变大', !!(j3 && j2 && j3.bytes > j2.bytes), { slim: j2 && j2.bytes, full: j3 && j3.bytes });
  }

  try { child.kill(); } catch (e) { }
  await sleep(250);
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (e) { }

  console.log('\n一键导出：' + pass + ' 项通过，' + fail + ' 项失败');
  if (fail) process.exitCode = 1;
}

main().catch(e => {
  console.log('  ✗ 测试本身出错：' + (e && e.stack));
  process.exitCode = 1;
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (_) { }
});

'use strict';
/**
 * 跨平台底座自测
 *
 * 目标不是"证明 Windows 能用"（那台机器上就在用），而是：
 *   ① 三个系统的解析器都认得对（df / pmset / ps / 电池 sysfs）；
 *   ② 应用白名单在每个系统都有落点，不会点一下就"Windows 专属"；
 *   ③ 便携包与三个启动器真的在仓库里，且指向正确的运行时路径；
 *   ④ 做不到的事要诚实报错（没剪贴板工具、没 PDF 能力），不能假成功。
 *
 * 所以这份测试在 Windows / macOS / Linux 上都应该全绿。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

// 先把档案目录指到临时目录，再 require 任何会碰档案的模块：
// 这份测试只验证平台能力，不该读到真实档案，也不该往里写。
const TMP_DATA = path.join(os.tmpdir(), 'sherlot-platform-test-' + process.pid);
process.env.SHERLOT_DATA = TMP_DATA;
process.env.SHERLOT_NO_OPEN = '1';

const P = require('../lib/platform');
const O = require('../lib/office');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label, got === want, { got, want });
}

(async () => {
  console.log('── 1. 这台机器是什么 ──');
  ok('系统只有三种之一', ['win', 'mac', 'linux'].includes(P.OS), P.OS);
  ok('label 说得清是哪家', /Windows|macOS|Linux/.test(P.label()), P.label());
  ok('info 里带平台与架构', P.info().platform === P.OS && !!P.info().arch);
  const caps = P.caps();
  eq('Office 自动化只在 Windows', caps.officeAuto, P.IS_WIN);
  eq('PDF 能力：Windows 走 Office', P.IS_WIN ? caps.pdf : 'skip', P.IS_WIN ? 'office' : 'skip');
  if (!P.IS_WIN) ok('非 Windows：没装 LibreOffice 时如实为空', caps.pdf === '' || caps.pdf === 'soffice', caps.pdf);
  ok('能打开文件的能力位是布尔值', typeof caps.open === 'boolean');
  if (P.IS_WIN || P.IS_MAC) ok('有桌面的系统一定能打开', caps.open === true);

  console.log('\n── 2. df 解析（Linux）──');
  const linuxDf = [
    'Filesystem     1024-blocks      Used Available Capacity Mounted on',
    '/dev/nvme0n1p2   491066944 201326592 289740352      41% /',
    'tmpfs              8123456         0   8123456       0% /dev/shm',
    '/dev/nvme0n1p1      523248      6220    517028       2% /boot/efi',
    '/dev/loop3           128000    128000         0     100% /snap/core/123'
  ].join('\n');
  const lx = P.parseDf(linuxDf, 'linux');
  eq('只留真实磁盘（去掉 tmpfs / 快照）', lx.length, 1);
  eq('挂载点认得 /', lx[0].drive, '/');
  eq('系统盘标出来', lx[0].primary, true);
  eq('容量换算成 GB', lx[0].totalGB, Math.round((491066944 * 1024 / 1024 ** 3) * 10) / 10);
  ok('使用率取 df 的 Capacity', lx[0].usedPct === 41, lx[0].usedPct);

  console.log('\n── 3. df 解析（macOS，APFS 会重复报同一块盘）──');
  const macDf = [
    'Filesystem     1024-blocks      Used Available Capacity  Mounted on',
    '/dev/disk3s1s1   971350180  20132659 749217521      3%    /',
    'devfs                  197         197         0    100%    /dev',
    '/dev/disk3s5     971350180 631056220 749217521     46%    /System/Volumes/Data',
    '/dev/disk4s1      62451200  12000000  50451200     20%    /Volumes/外置硬盘'
  ].join('\n');
  const mac = P.parseDf(macDf, 'mac');
  eq('mac 只留 / 与 /Volumes（devfs、Data 卷不要）', mac.length, 2);
  eq('根卷', mac[0].drive, '/');
  eq('外置盘显示成名字', mac[1].short, '外置硬盘');

  console.log('\n── 4. 版本映射与电池解析 ──');
  eq('Darwin 23 是 macOS 14', P.macVersion('23.5.0'), '14');
  eq('Darwin 19 是 macOS 10.15', P.macVersion('19.6.0'), '10.15');
  eq('认不出来的版本原样返回', P.macVersion('99.1.0'), '99.1.0');
  const dis = P.parsePmset("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1234567)\t72%; discharging; 3:41 remaining present: true");
  ok('掉电中', dis.present && dis.percent === 72 && dis.charging === false, dis);
  const chg = P.parsePmset("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t85%; charging; 0:32 remaining present: true");
  ok('充电中', chg.charging === true && chg.percent === 85, chg);
  ok('没有电池就是没有', P.parsePmset('Now drawing from AC Power').present === false);
  ok('Linux sysfs 满电算充电', P.parseBatterySys('100', 'Full').charging === true);
  ok('Linux sysfs 掉电', P.parseBatterySys('38', 'Discharging').percent === 38);
  ok('读不到容量就认没有', P.parseBatterySys('', '').present === false);

  console.log('\n── 5. ps 解析 ──');
  const ps = P.parsePs([
    '  672     51200 /usr/libexec/WindowServer',
    ' 1120    204800 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '  980     10240 node'
  ].join('\n'));
  eq('三行都收下', ps.length, 3);
  eq('rss KB 换算成 MB', ps[1].memMB, 200);
  eq('进程名取 basename', ps[0].name, 'WindowServer');

  console.log('\n── 6. 应用白名单：三个系统都有落点 ──');
  ok('白名单不是空表', P.APP_DEFS.length >= 8);
  ok('每一类都给了 win / mac / linux', P.APP_DEFS.every(d => d.win && d.mac && Array.isArray(d.linux) && d.linux.length));
  const notepad = P.APPS['记事本'];
  ok('中文名与英文名指向同一份定义', P.APPS.notepad === notepad);
  eq('记事本在 Windows 是 notepad.exe', notepad.win, 'notepad.exe');
  eq('记事本在 mac 是 TextEdit', notepad.mac, 'TextEdit');
  ok('记事本在 Linux 有候选命令', notepad.linux.includes('gedit'));
  let threw = '';
  try { P.openApp('不存在的应用'); } catch (e) { threw = e.message; }
  ok('不在白名单里就直说', /不在白名单/.test(threw), threw);

  console.log('\n── 7. 诚实报错（不是"Windows 专属"）──');
  const old = P.caps;
  let msg = '';
  try { await P.clipboardWrite(''); } catch (e) { msg = e.message; }
  ok('空内容不写剪贴板', /没有要复制的内容/.test(msg), msg);
  msg = '';
  try { await P.clipboardWrite('x'.repeat(20001)); } catch (e) { msg = e.message; }
  ok('超长不写剪贴板', /上限 2 万字/.test(msg), msg);
  ok('caps 不带"Windows 专属"这句', !/Windows 专属/.test(JSON.stringify(P.caps())));
  P.caps = old;

  console.log('\n── 8. Office 层：能生成、能打开、能力位对得上 ──');
  const oc = O.caps();
  eq('文件生成永远可用', oc.generated, true);
  eq('officeAuto 与平台一致', oc.officeAuto, P.IS_WIN);
  eq('pdf 能力与平台层一致', oc.pdf, P.caps().pdf);
  const missing = await O.openFile(path.join(__dirname, 'no-such-file.docx'), 'word');
  eq('文件不存在时 ok=false', missing.ok, false);
  ok('并且说清楚是文件不见了', /文件不见了/.test(missing.note), missing.note);
  const det = await O.detect(true);
  eq('非 Windows 的 detect 标记为 system', det.mode, P.IS_WIN ? 'office' : 'system');
  ok('non-Windows 不再说"只有 Windows 支持"', P.IS_WIN || !/只有 Windows 支持/.test(det.note), det.note);

  console.log('\n── 9. 启动器与便携包 ──');
  const root = path.join(__dirname, '..');
  ok('start.bat 在', fs.existsSync(path.join(root, 'start.bat')));
  ok('start.sh 在', fs.existsSync(path.join(root, 'start.sh')));
  ok('start.command 在', fs.existsSync(path.join(root, 'start.command')));
  ok('start-lan.bat 在', fs.existsSync(path.join(root, 'start-lan.bat')));
  ok('pack.js 在', fs.existsSync(path.join(root, 'scripts', 'pack.js')));
  const bat = fs.readFileSync(path.join(root, 'start.bat'), 'utf8');
  ok('Windows 启动器优先找随包运行时', /runtime\\node\.exe/.test(bat));
  ok('Windows 启动器会退回 PATH 里的 node', /where node/.test(bat));
  const sh = fs.readFileSync(path.join(root, 'start.sh'), 'utf8');
  ok('Unix 启动器优先找 runtime/bin/node', /runtime\/bin\/node/.test(sh));
  ok('Unix 启动器会退回 PATH 里的 node', /command -v node/.test(sh));
  const cmd = fs.readFileSync(path.join(root, 'start.command'), 'utf8');
  ok('mac 双击件转给 start.sh', /start\.sh/.test(cmd));
  const pack = fs.readFileSync(path.join(root, 'scripts', 'pack.js'), 'utf8');
  ok('打包脚本会带上运行时', /process\.execPath/.test(pack));
  ok('打包脚本不打包 data', !/COPY_DIRS\s*=\s*\[[^\]]*'data'/.test(pack));

  console.log('\n── 10. 局域网地址 ──');
  const nets = P.netAddrs();
  ok('返回数组', Array.isArray(nets));
  ok('不报 169.254 自动地址', nets.every(n => !n.address.startsWith('169.254.')), nets);
  ok('内网地址排前面', nets.length < 2 || nets[0].private === true || nets.every(n => !n.private));

  console.log('\n── 11. 打开网址 / 文件：多试几条，别静默失败 ──');
  const plan = P.winOpenPlan('http://127.0.0.1:7788');
  eq('四个候选（powershell / rundll32 / cmd / explorer）', plan.length, 4);
  ok('第一条是 powershell', plan[0].name === 'powershell');
  ok('都写绝对路径（PATH 少一条也不会静默失败）', plan.every(c => path.isAbsolute(c.file)));
  ok('绝对路径落在系统盘上', plan.every(c => /^[A-Za-z]:[\\/]/.test(c.file)));
  ok('powershell 走 Start-Process，且明确要正常窗口', /Start-Process/.test(plan[0].args.join(' ')) && /-WindowStyle Normal/.test(plan[0].args.join(' ')));
  ok('powershell 是非交互的（不会卡在提示上）', plan[0].args.includes('-NoProfile') && plan[0].args.includes('-NonInteractive'));
  ok('网址原样带过去', plan[0].args.join(' ').includes('http://127.0.0.1:7788'));
  const cmdStep = plan.find(c => c.name === 'cmd start');
  eq('cmd 兜底必须允许窗口出现（不然浏览器起了却看不见）', cmdStep.show, true);
  eq('cmd 兜底带标题空串，网址不被当标题', cmdStep.args[2], '');
  ok('rundll32 走 FileProtocolHandler', /FileProtocolHandler/.test(plan[1].args[0]));
  const quoted = P.winOpenPlan("C:\\a b\\it's.txt")[0].args.join(' ');
  ok('路径里有单引号也不会把 PowerShell 语句弄断', quoted.includes("it''s.txt"), quoted);
  eq('file:/// 还原成盘符路径', P.winTarget('file:///C:/x/y.html').replace(/\\/g, '/'), 'C:/x/y.html');
  eq('本来就不是 file:// 的原样返回', P.winTarget('http://a/b'), 'http://a/b');
  const exes = P.browserExes();
  ok('列了常见浏览器的绝对路径', exes.length >= 4 && exes.every(e => path.isAbsolute(e)), exes);
  ok('Edge 排在前面（Windows 一定有）', /msedge\.exe$/i.test(exes[0]), exes[0]);
  ok('也认 Chrome 与 Firefox', exes.some(e => /chrome\.exe$/i.test(e)) && exes.some(e => /firefox\.exe$/i.test(e)));
  let emptyMsg = '';
  try { P.openExternal(''); } catch (e) { emptyMsg = e.message; }
  ok('空目标直接报错', /没有要打开的目标/.test(emptyMsg), emptyMsg);

  console.log('\n── 12. 前端拿得到的平台信息 ──');  const store = require('../lib/store');
  const st = store.publicState();
  ok('state 里带 platform', !!st.platform, st.platform);
  eq('os 与平台层一致', st.platform.os, P.OS);
  eq('pdf 能力与平台层一致', st.platform.pdf, P.caps().pdf);
  ok('officeAuto 与平台层一致', st.platform.officeAuto === P.caps().officeAuto);

  console.log('\n' + '─'.repeat(46));
  console.log(fail ? '✗ 平台：' + pass + ' 过 / ' + fail + ' 挂' : '✓ 平台：' + pass + ' 项全部通过');
  try { fs.rmSync(TMP_DATA, { recursive: true, force: true }); } catch (_) { }
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('测试自身炸了：', e);
  process.exit(1);
});

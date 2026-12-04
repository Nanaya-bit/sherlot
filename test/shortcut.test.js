'use strict';
/**
 * 桌面快捷方式
 *
 * 这件事看着简单，坏起来都是"看着建好了、双击没反应"：
 *   · .lnk 里存绝对路径 → 换台机器就是死链（所以每次现做，不往仓库塞 .lnk）
 *   · 目标直接指 .vbs → 策略拦下时报"找不到文件"，指 wscript.exe 才看得出哪步没成
 *   · 图标指 .ico 而 .ico 不存在 → 桌面显示一张白纸
 *   · 中文描述没按 UTF-16 写 → 提示里是乱码
 *
 * 所以这里真建一个（建到临时目录，不碰用户桌面），再回读比对。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(os.tmpdir(), 'sherlot-lnk-test-' + Date.now().toString(36));
const sc = require('../scripts/shortcut');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}

/** 回读一个 .lnk（走一次 PowerShell，读的是文件本身，不是我们刚才写的变量） */
function readBack(link) {
  const lines = [
    // 系统代码页（936）输出的字节按 UTF-8 解码，中文路径会成了乱码字符串，
    // 那样"回读一致"永远是假失败——这里先把输出钉成 UTF-8。
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$ws = New-Object -ComObject WScript.Shell',
    '$l = $ws.CreateShortcut(' + "'" + link.replace(/'/g, "''") + "'" + ')',
    '[Console]::Out.WriteLine("T|" + $l.TargetPath)',
    '[Console]::Out.WriteLine("A|" + $l.Arguments)',
    '[Console]::Out.WriteLine("W|" + $l.WorkingDirectory)',
    '[Console]::Out.WriteLine("I|" + $l.IconLocation)'
  ];
  const tmp = path.join(DIR, 'read.ps1');
  fs.writeFileSync(tmp, '\ufeff' + lines.join('\r\n'), 'utf8');
  const out = execFileSync('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmp],
    { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  const map = {};
  String(out).split(/\r?\n/).forEach(l => {
    const i = l.indexOf('|');
    if (i === 1) map[l[0]] = l.slice(2).trim();
  });
  return map;
}

/** 读 ICO 头，列出每张图的尺寸（0 在字节里表示 256） */
function icoEntries(file) {
  const b = fs.readFileSync(file);
  const head = { reserved: b.readUInt16LE(0), type: b.readUInt16LE(2), count: b.readUInt16LE(4) };
  const items = [];
  for (let i = 0; i < head.count; i++) {
    const o = 6 + i * 16;
    const w = b[o] || 256;
    const h = b[o + 1] || 256;
    const bytes = b.readUInt32LE(o + 8);
    const off = b.readUInt32LE(o + 12);
    const png = off + 8 <= b.length && b.slice(off + 1, off + 4).toString('latin1') === 'PNG';
    items.push({ w, h, bytes, off, png, inside: off + bytes <= b.length });
  }
  return { head, items, size: b.length };
}

function main() {
  fs.mkdirSync(DIR, { recursive: true });

  /* ── ① 这个快捷方式该长什么样（纯算，不碰磁盘） ── */
  const s = sc.spec({ root: ROOT, desktop: DIR, windowsDir: 'C:\\Windows' });
  ok('目标是 wscript.exe，不是 .vbs 本身', /System32[\\/]wscript\.exe$/i.test(s.target), s.target);
  ok('参数是那个 vbs 的绝对路径（带引号）', s.args === '"' + path.join(ROOT, 'Sherlot.vbs') + '"', s.args);
  ok('工作目录是项目根（vbs 里也算，但这里也写，双保险）', s.workdir === path.resolve(ROOT), s.workdir);
  ok('名字是 Sherlot，落在桌面上', path.basename(s.link) === 'Sherlot.lnk', s.link);
  ok('图标用仓库里那张 .ico，不是系统默认的白纸',
    s.icon === path.join(path.resolve(ROOT), 'public', 'assets', 'sherlot.ico'), s.icon);
  ok('图标文件真的在', fs.existsSync(s.icon));
  ok('描述是把名字说全的那句', /兼职侦探/.test(s.desc), s.desc);

  const named = sc.spec({ root: ROOT, desktop: DIR, name: '夏洛特' });
  ok('换名字就换文件名', path.basename(named.link) === '夏洛特.lnk', named.link);

  /* ── ② 生成的 PowerShell 不会因为引号炸掉 ── */
  const tricky = sc.spec({ root: ROOT, desktop: DIR, name: "Bob's 小盒" });
  const ps = sc.psSource(tricky);
  ok('名字里的单引号被转义成两个', ps.includes("Bob''s"), ps.split('\r\n').slice(0, 3).join(' / '));
  ok('四样都写进去了：目标 / 参数 / 工作目录 / 图标',
    /\.TargetPath/.test(ps) && /\.Arguments/.test(ps) && /\.WorkingDirectory/.test(ps) && /\.IconLocation/.test(ps));
  ok('写完回读一遍才算数（Save 不报错不等于写对）', /\$back = \$ws\.CreateShortcut/.test(ps));
  ok('生成的是 CRLF（PowerShell 5.1 读 LF 没问题，但混着容易出怪事）', !/[^\r]\n/.test(ps));

  /* ── ③ 图标本身是能用的 ico ── */
  const ico = icoEntries(s.icon);
  ok('ico 头对得上（0 保留字 / 1 表示图标）', ico.head.reserved === 0 && ico.head.type === 1, ico.head);
  ok('一张图不够用：至少四个尺寸（任务栏 / 桌面 / 列表各要一张）', ico.head.count >= 4, ico.head.count);
  ok('有 256 那张（高分屏用）', ico.items.some(i => i.w === 256 && i.h === 256));
  ok('有 16 那张（列表和标题栏用）', ico.items.some(i => i.w === 16 && i.h === 16));
  ok('每张图的数据都落在文件里（偏移没算错不然显示空白）', ico.items.every(i => i.inside));
  ok('256 那张是 PNG 压的且有内容（不是空壳）',
    (() => { const big = ico.items.find(i => i.w === 256); return big && big.png && big.bytes > 5000; })(),
    ico.items.map(i => i.w + ':' + i.bytes).join(' '));

  /* ── ④ 启动器约定没被改坏 ── */
  const vbs = fs.readFileSync(path.join(ROOT, 'Sherlot.vbs'));
  ok('Sherlot.vbs 是纯 ASCII（不然 wscript 按 ANSI 读会乱码）', vbs.every(x => x < 128));
  ok('Sherlot.vbs 是 CRLF', vbs.includes('\r\n') && !/[^\r]\n/.test(vbs.toString('latin1')));
  ok('vbs 按自己所在目录找 server.js（快捷方式换了工作目录也不影响）',
    /GetParentFolderName\(WScript\.ScriptFullName\)/.test(vbs.toString('latin1')));
  // 有人会把 .vbs 单独拷到桌面当"快捷方式"。那份拷贝旁边没有 server.js，
  // 以前会以隐藏窗口跑一条注定失败的命令——看着就是"点了没反应"。
  const v = vbs.toString('latin1');
  ok('.vbs 先确认旁边有 server.js 才往下走', /FileExists\(here & "\\server\.js"\)/.test(v));
  ok('缺了就写一份 Sherlot-error.txt（不靠脚本宿主的弹框，策略会把它吞掉）',
    v.includes('Sherlot-error.txt') && /f\.Write msg/.test(v));
  ok('用记事本把这份说明打开给人看', v.includes('notepad.exe'));
  ok('说明里点名 make-shortcut.bat（告诉人正确的做法）', v.includes('make-shortcut.bat'));
  ok('写完就 WScript.Quit 1，不会带着错误路径继续跑 node',
    /WScript\.Quit 1/.test(v) && v.indexOf('WScript.Quit 1') < v.indexOf('cmd = node'));
  ok('写不进文件夹就退到 %TEMP%，记事本也起不来就打开文件夹（两级兜底）',
    v.includes('%TEMP%') && v.includes('explorer.exe /select'));

  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'shortcut.js'), 'utf8');
  ok('脚本里没写死盘符（换机器、换盘符都能用）', !/[A-Za-z]:\\\\?(Competition|Users|Sherlot)/.test(src) && !/F:\\\\Competition/.test(src));
  ok('桌面位置是问系统的，不是拼 ~/Desktop（OneDrive 会重定向）',
    /GetFolderPath\('Desktop'\)/.test(src));

  /* ── ⑤ 真建一个，再回读比对 ── */
  const made = sc.make({ root: ROOT, desktop: DIR, name: 'SherlotTest' });
  ok('建成了', made.ok === true, made.error || made.why);
  ok('文件真在磁盘上', made.ok && fs.existsSync(made.link), made.link);
  const back = readBack(made.link);
  ok('回读：目标一致', path.normalize(back.T).toLowerCase() === path.normalize(s.target).toLowerCase(), back.T);
  ok('回读：参数一致', back.A === s.args, back.A);
  ok('回读：工作目录一致', path.normalize(back.W).toLowerCase() === path.normalize(s.workdir).toLowerCase(), back.W);
  ok('回读：图标指向我们的 ico', back.I.indexOf('sherlot.ico') >= 0, back.I);
  ok('回读：目标文件真存在（不是一条死链）', fs.existsSync(back.T));

  const raw = fs.readFileSync(made.link);
  ok('描述按 UTF-16 写进去的（所以提示不是乱码）', raw.indexOf(Buffer.from('兼职侦探', 'utf16le')) >= 0);
  ok('快捷方式里不带"从网上下载"的标记（本地建的不该弹安全提示）',
    !raw.includes(Buffer.from('Zone.Identifier', 'latin1')));

  /* ── ⑥ 再按一次不出事，缺东西时说清楚 ── */
  const again = sc.make({ root: ROOT, desktop: DIR, name: 'SherlotTest' });
  ok('重复建同一个名字不会报错（覆盖即可）', again.ok === true, again.error);
  const deep = sc.make({ root: ROOT, desktop: path.join(DIR, 'a', 'b'), name: 'SherlotDeep' });
  ok('桌面目录不存在就自己建出来（不会静默失败）', deep.ok && fs.existsSync(deep.link), deep.link);

  let threw = '';
  try { sc.spec({ root: DIR, desktop: DIR }); } catch (e) { threw = e.message; }
  ok('找不到 Sherlot.vbs 就明说，而不是建一条死链', /找不到 Sherlot\.vbs/.test(threw), threw);

  /* ── ⑥ 脚本宿主被禁时的退路：直接叫 node ──
   * 有些机器（企业管控、杀软）把 wscript 整类禁了，双击 .lnk 一点反应都没有。
   * 那就把快捷方式直接指到 node.exe，窗口最小化——任务栏多一项，但能跑。
   */
  const d = sc.spec({ root: ROOT, desktop: DIR, direct: true });
  ok('直连模式指向 node.exe（就是跑这个脚本的那个 node）',
    path.basename(d.target).toLowerCase() === (process.platform === 'win32' ? 'node.exe' : 'node'), d.target);
  ok('直连模式参数是 server.js 的绝对路径', d.args === '"' + path.join(ROOT, 'server.js') + '"', d.args);
  ok('直连模式窗口最小化（不占着屏幕，但日志还在）', d.windowStyle === 7, d.windowStyle);
  ok('默认模式窗口正常（wscript 自己不显窗口）', s.windowStyle === 1, s.windowStyle);
  ok('WindowStyle 真的写进生成脚本了', /\.WindowStyle = 7/.test(sc.psSource(d)));
  ok('直连模式图标也还是我们那张', d.icon === s.icon);
  const madeDirect = sc.make({ root: ROOT, desktop: DIR, name: 'SherlotDirect', direct: true });
  ok('直连模式能建出来', madeDirect.ok === true, madeDirect.error);
  const backDirect = readBack(madeDirect.link);
  ok('回读：直连模式的目标就是 node', path.normalize(backDirect.T).toLowerCase() === path.normalize(d.target).toLowerCase(), backDirect.T);
  ok('回读：直连模式的参数是 server.js', /server\.js"$/.test(backDirect.A), backDirect.A);

  /* ── ⑦ 启动器们：.bat 里一个非 ASCII 字节都不许有 ──
   * 以前这几个 .bat 是 UTF-8 中文 + chcp 65001。cmd 读批处理用的是控制台
   * 码页，中文在字符中间被截断，剩下的半个字当命令执行——每开一次就冒几行
   * "不是内部或外部命令"。中文现在由 server.js / shortcut.js 打（Node 写
   * 控制台是 UTF-16，换哪个语言的 Windows 都对）。这条守着别再写回去。
   */
  const bats = ['start.bat', 'start-lan.bat', 'start-demo.bat', 'make-shortcut.bat'];
  bats.forEach(f => {
    const b = fs.readFileSync(path.join(ROOT, f));
    ok(f + ' 全是 ASCII（有中文就会被 cmd 截成半截命令）',
      b.every(x => x < 128), [...b].filter(x => x > 127).length + ' 个非 ASCII 字节');
    ok(f + ' 是 CRLF', b.includes('\r\n') && !/[^\r]\n/.test(b.toString('latin1')));
    ok(f + ' 没有 chcp 65001（不靠切码页绕，靠不写中文）',
      !/^[ \t]*chcp[ \t]+65001/im.test(b.toString('latin1')));
  });
  ok('start.bat 会让 server.js 打印"关窗即停"那两句（SHERLOT_FROM_BAT）',
    fs.readFileSync(path.join(ROOT, 'start.bat'), 'latin1').includes('SHERLOT_FROM_BAT=1'));
  ok('start-lan.bat 走的是同一个入口，不另开一套',
    fs.readFileSync(path.join(ROOT, 'start-lan.bat'), 'latin1').includes('call "%~dp0start.bat" --lan'));
  ok('make-shortcut.bat 调的是 scripts\\shortcut.js',
    fs.readFileSync(path.join(ROOT, 'make-shortcut.bat'), 'latin1').includes('scripts\\shortcut.js'));

  /* ── ⑧ 没有 Node 的那台机器：不能只甩一句英文就结束 ──
   * 真事：拷了一份源码目录到另一台电脑，点 start.bat 只看到
   * "No Node.js found"，人愣在那儿不知道该干什么。现在这条分支会把
   * no-node.txt 里的中文三步打出来（PowerShell 写控制台走 UTF-16，
   * 不受控制台码页影响），英文两行留着给 PowerShell 被禁的机器。
   */
  const st = fs.readFileSync(path.join(ROOT, 'start.bat'), 'latin1');
  const dm = fs.readFileSync(path.join(ROOT, 'start-demo.bat'), 'latin1');
  ok('start.bat 先用随包的 runtime（不依赖目标机装没装 Node）',
    /if exist "%~dp0runtime\\node\.exe" set "NODE=/.test(st));
  ok('start.bat 缺 Node 时把 no-node.txt 打出来', /no-node\.txt/.test(st) && /Get-Content/.test(st));
  ok('start.bat 还留着英文两行兜底（PowerShell 被禁的机器也有话说）',
    /Option 1:/.test(st) && /Option 2:/.test(st));
  ok('start-demo.bat 走同一套提示', /no-node\.txt/.test(dm) && /Option 1:/.test(dm));

  const guideRaw = fs.readFileSync(path.join(ROOT, 'no-node.txt'));
  ok('no-node.txt 是 UTF-8 带 BOM（PowerShell 读到才不会乱码）',
    guideRaw[0] === 0xEF && guideRaw[1] === 0xBB && guideRaw[2] === 0xBF);
  const guide = guideRaw.toString('utf8').replace(/^\uFEFF/, '');
  ok('提示是中文的，不是又一句英文', /找不到 Node\.js/.test(guide));
  ok('说清楚缺的是哪个文件', /runtime\\node\.exe/.test(guide));
  ok('给了能照做的三条路（拷 runtime / 装 Node / 做成绿色版）',
    /1\./.test(guide) && /2\./.test(guide) && /3\./.test(guide));
  ok('提到官方下载地址与版本下限', guide.includes('nodejs.org') && guide.includes('18'));

  const pk = fs.readFileSync(path.join(ROOT, 'scripts', 'pack.js'), 'utf8');
  ok('打包会把 no-node.txt 一起带走', /'no-node\.txt'/.test(pk));
  ok('打包优先用仓库里那份 runtime（手工验过的和发出去的同一个）',
    /ROOT, 'runtime'/.test(pk));
  ok('运行时拷不全就当场报错，不产出一个跑不起来的包',
    /20 \* 1024 \* 1024/.test(pk) && /throw new Error/.test(pk));

  console.log('\n快捷方式：' + pass + ' 项通过，' + fail + ' 项失败');
  if (fail) process.exitCode = 1;
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (e) { }
}

try { main(); } catch (e) {
  console.log('  ✗ 测试本身出错：' + (e && e.stack));
  process.exitCode = 1;
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (_) { }
}

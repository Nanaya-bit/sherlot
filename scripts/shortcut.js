/*
 * 在桌面上放一个 Sherlot 快捷方式。
 *
 * 为什么不是"拷一份 .lnk 到仓库里"：.lnk 里存的是绝对路径，换了机器、换个盘符
 * 就是一条死链接。所以这里每次现做——路径取自"现在这一份"在哪，图标取自
 * public/assets/sherlot.ico。
 *
 * 目标指向 wscript.exe 而不是直接指 .vbs：脚本被系统策略拦下时，直接指 .vbs
 * 报的是"找不到文件"，指 wscript 至少能看出是哪一步没成；顺带图标才归我们管。
 *
 * 用法：
 *   node scripts/shortcut.js                 放到桌面
 *   node scripts/shortcut.js --desktop D:\x  放到指定目录（测试用）
 *   node scripts/shortcut.js --name 夏洛特    换个名字
 *   node scripts/shortcut.js --direct        不经 wscript，直接叫 node（脚本宿主被禁时用）
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const NAME = 'Sherlot';
const DESC = 'Sherlot · 记事小盒与兼职侦探';

function rootDir() {
  return path.resolve(__dirname, '..');
}

/** 桌面真实位置：可能被 OneDrive 重定向，所以问系统，不拼 ~/Desktop */
function desktopDir() {
  if (process.platform !== 'win32') return path.join(os.homedir(), 'Desktop');
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "[Environment]::GetFolderPath('Desktop')"], { encoding: 'utf8', windowsHide: true });
    const p = String(out).trim();
    if (p) return p;
  } catch (_) { /* 落到下面 */ }
  return path.join(os.homedir(), 'Desktop');
}

/**
 * 纯函数：算出这个快捷方式该长什么样，不碰磁盘。
 *
 * 两种走法：
 *   vbs（默认）—— 指 wscript.exe + Sherlot.vbs，无黑窗口；
 *   direct     —— 直接指 node.exe + server.js，窗口最小化。有些机器上
 *                 "脚本宿主"整类被策略禁掉（企业管控 / 杀软），wscript 那条
 *                 双击毫无反应，这时用这个绕开 vbs，代价是任务栏多一个
 *                 最小化的控制台（点开还能看日志）。
 *
 * @returns {{name:string,target:string,args:string,workdir:string,icon:string,desc:string,link:string,mode:string,windowStyle:number}}
 */
function spec(opts) {
  const o = opts || {};
  const root = path.resolve(o.root || rootDir());
  const vbs = path.join(root, 'Sherlot.vbs');
  if (!fs.existsSync(vbs)) throw new Error('找不到 Sherlot.vbs：' + vbs);

  const sysRoot = o.windowsDir || process.env.SystemRoot || 'C:\\Windows';
  const wscript = path.join(sysRoot, 'System32', 'wscript.exe');

  const ico = path.join(root, 'public', 'assets', 'sherlot.ico');
  const desktop = path.resolve(o.desktop || desktopDir());
  const name = String(o.name || NAME);
  const direct = !!o.direct;
  const node = o.node || process.execPath;

  return {
    name,
    mode: direct ? 'direct' : 'vbs',
    target: direct ? node : wscript,
    // 带引号：路径里有空格也不会被拆开
    args: direct ? '"' + path.join(root, 'server.js') + '"' : '"' + vbs + '"',
    workdir: root,
    // 没有 ico 就退回系统图标，别指向一个不存在的文件（那样会显示白纸）
    icon: fs.existsSync(ico) ? ico : (direct ? node : wscript),
    desc: o.desc || DESC,
    link: path.join(desktop, name + '.lnk'),
    // 1 = 正常窗口（wscript 自己就不显窗口）；7 = 最小化（node 那个控制台缩到任务栏）
    windowStyle: direct ? 7 : 1
  };
}

/** PowerShell 单引号字符串：里面只有一个 ' 需要写成 '' */
function q(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

/** 纯函数：生成建快捷方式的 PowerShell 脚本（UTF-8 BOM 由调用方负责写） */
function psSource(s) {
  return [
    '$ErrorActionPreference = "Stop"',
    '$dir = ' + q(path.dirname(s.link)),
    'if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }',
    '$ws = New-Object -ComObject WScript.Shell',
    '$lnk = $ws.CreateShortcut(' + q(s.link) + ')',
    '$lnk.TargetPath = ' + q(s.target),
    '$lnk.Arguments = ' + q(s.args),
    '$lnk.WorkingDirectory = ' + q(s.workdir),
    '$lnk.IconLocation = ' + q(s.icon + ',0'),
    '$lnk.Description = ' + q(s.desc),
    '$lnk.WindowStyle = ' + Number(s.windowStyle || 1),
    '$lnk.Save()',
    // 回读一遍：Save 不报错不等于写对了
    '$back = $ws.CreateShortcut(' + q(s.link) + ')',
    // 不指定的话 PowerShell 按系统代码页（简中是 936）输出，Node 按 UTF-8 读，
    // 中文路径就变成 "SherlotӲ��"——校验等于没做，打印出来也是乱码。
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '[Console]::Out.WriteLine($back.TargetPath + "|" + $back.Arguments + "|" + $back.IconLocation)'
  ].join('\r\n');
}

function make(opts) {
  const o = opts || {};
  if (process.platform !== 'win32') {
    return { ok: false, why: 'only-windows', link: null };
  }
  const s = spec(o);
  const tmp = path.join(os.tmpdir(), 'sherlot-shortcut-' + process.pid + '.ps1');
  // BOM：没它 PowerShell 5.1 会按 GBK 读，中文名字变乱码
  fs.writeFileSync(tmp, '\ufeff' + psSource(s), 'utf8');
  try {
    const out = execFileSync('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmp],
      { encoding: 'utf8', windowsHide: true, timeout: 30000 });
    const lines = String(out).split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    const back = (lines[lines.length - 1] || '').split('|');
    return {
      ok: fs.existsSync(s.link),
      link: s.link,
      target: back[0] || '',
      args: back[1] || '',
      icon: back[2] || '',
      spec: s
    };
  } catch (e) {
    const msg = (e && (e.stderr || e.message)) || '未知原因';
    return { ok: false, why: 'powershell', link: s.link, error: String(msg).trim() };
  } finally {
    try { fs.unlinkSync(tmp); } catch (_) { }
  }
}

function main() {
  const argv = process.argv.slice(2);
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--desktop') opt.desktop = argv[++i];
    else if (a === '--name') opt.name = argv[++i];
    else if (a === '--direct') opt.direct = true;
    else if (a === '--quiet' || a === '-q') opt.quiet = true;
    else if (a === '--help' || a === '-h') {
      console.log('node scripts/shortcut.js [--desktop DIR] [--name NAME] [--direct]');
      console.log('  --direct  不经 wscript（脚本宿主被禁的机器用），直接叫 node，窗口最小化');
      return;
    }
  }

  if (process.platform !== 'win32') {
    console.log('这个脚本只做 Windows 的 .lnk。macOS 上把 Sherlot.vbs 换成 start.command，');
    console.log('在 Finder 里按住 option+command 把它拖到桌面，就是一个替身（alias）。');
    process.exit(1);
  }

  const r = make(opt);
  if (!r.ok) {
    console.log('');
    console.log('  没能建快捷方式（' + (r.why || '未知') + '）。');
    if (r.error) console.log('  ' + r.error.split('\n').slice(0, 4).join('\n  '));
    console.log('');
    console.log('  退路：把 Sherlot.vbs 用右键"发送到 → 桌面快捷方式"，效果一样。');
    console.log('');
    process.exit(1);
  }
  if (!opt.quiet) {
    console.log('');
    console.log('  好了：' + r.link);
    console.log('  指向：' + r.target);
    console.log('  参数：' + r.args);
    console.log('  图标：' + r.icon);
    console.log('  方式：' + (r.spec.mode === 'direct'
      ? '直接叫 node（窗口最小化在任务栏，点开能看日志）'
      : '经 wscript 起（没有黑窗口）'));
    console.log('');
    console.log('  双击它就行。删掉这个快捷方式不影响程序，随时可以再建一个。');
    if (r.spec.mode !== 'direct') {
      console.log('  万一双击没反应（有些机器禁掉了"脚本宿主"），跑一次：');
      console.log('      make-shortcut.bat --direct');
      console.log('  它会换成直接叫 node，绕开 vbs。');
    }
    console.log('');
  }
}

module.exports = { NAME, DESC, rootDir, desktopDir, spec, psSource, make };

if (require.main === module) main();

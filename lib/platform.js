'use strict';
/**
 * 平台底座：同一件事，三个系统各说各话，这里只对外说一种话
 *
 * 收进来的都是"跟系统打交道"的活：
 *   读  —— 系统版本、磁盘、电池、进程、本机地址
 *   做  —— 开应用、定位文件、写剪贴板、用默认程序打开
 *
 * 三件原则：
 *   ① 上层（tools / office / server）不再出现 win32 / darwin / cmd.exe；
 *   ② 每件事都必须有"做不到"的诚实答案（这台机器没电池、没装 xclip），
 *      而不是假成功，也不是一句"Windows 专属"把门关死；
 *   ③ 解析器单独导出（parseDf / parsePmset / parsePs …），能脱开系统单测。
 *
 * 不做的：执行任意命令、读剪贴板、删文件、改系统设置。
 */
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFile, spawn, spawnSync } = require('child_process');

const PLATFORM = process.platform;
const OS = PLATFORM === 'win32' ? 'win' : PLATFORM === 'darwin' ? 'mac' : 'linux';
const IS_WIN = OS === 'win';
const IS_MAC = OS === 'mac';
const IS_LINUX = OS === 'linux';
const NAME = { win: 'Windows', mac: 'macOS', linux: 'Linux' }[OS];

/* ---------------- 跑一条命令 ---------------- */

function run(file, args, timeout) {
  return new Promise((resolve, reject) => {
    execFile(file, args, {
      timeout: timeout || 8000,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
      encoding: 'utf8'
    }, (err, stdout, stderr) => {
      if (err && !stdout) {
        return reject(new Error(String(stderr || err.message || '执行失败').trim().slice(0, 200)));
      }
      resolve(String(stdout || '').trim());
    });
  });
}

/** 失败了就当没有，不往界面上喷 */
function quiet(file, args, timeout) {
  return run(file, args, timeout).then(s => s, () => '');
}

/** 起一个窗口就撒手，不等它 */
function detach(file, args) {
  const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => { });
  child.unref();
}

/** 把一段东西喂给命令的标准输入（pbcopy / xclip 这么用） */
function pipe(file, args, input, timeout) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true });
    let err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch (_) { } reject(new Error('写入超时')); }, timeout || 6000);
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.stderr.on('data', d => { err += String(d); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) return resolve(true);
      reject(new Error((err || ('退出码 ' + code)).trim().slice(0, 160)));
    });
    child.stdin.on('error', () => { }); // 命令提前退出时不要把整段流程炸掉
    child.stdin.end(String(input == null ? '' : input), 'utf8');
  });
}

/* ---------------- 在 PATH 里找一个命令 ---------------- */

const PATH_EXT = IS_WIN ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean) : [''];

/** 找到返回绝对路径，找不到返回 ''。只找，不执行。 */
function findCmd(name) {
  const raw = String(name || '').trim();
  if (!raw) return '';
  if (raw.includes('/') || raw.includes('\\')) {
    try { fs.accessSync(raw, fs.constants.X_OK); return raw; } catch (_) { return ''; }
  }
  const dirs = String(process.env.PATH || '').split(IS_WIN ? ';' : ':').filter(Boolean);
  for (const dir of dirs) {
    for (const ext of PATH_EXT) {
      const p = path.join(dir, raw + ext);
      try { fs.accessSync(p, fs.constants.X_OK); return p; } catch (_) { }
    }
  }
  return '';
}

const hasCmd = name => !!findCmd(name);

/* ---------------- 三个系统各叫什么 ---------------- */

function osReleaseName() {
  if (!IS_LINUX) return '';
  try {
    const txt = fs.readFileSync('/etc/os-release', 'utf8');
    const m = txt.match(/^PRETTY_NAME="?([^"\n]+)"?/m);
    return m ? m[1].trim() : '';
  } catch (_) { return ''; }
}

/** Darwin 内核版本 → macOS 版本（23.x 是 macOS 14，不是"23"） */
function macVersion(release) {
  const major = Number(String(release || '').split('.')[0]);
  const map = { 24: '15', 23: '14', 22: '13', 21: '12', 20: '11', 19: '10.15', 18: '10.14', 17: '10.13' };
  return map[major] || String(release || '');
}

function label() {
  if (IS_WIN) {
    // os.release() 是 10.0.22631 这种；11 和 10 靠 build 号区分
    const build = Number(String(os.release()).split('.')[2] || 0);
    return `Windows ${os.release()}${build >= 22000 ? '（Windows 11）' : ''}`;
  }
  if (IS_MAC) return `macOS ${macVersion(os.release())}（Darwin ${os.release()}）`;
  return `${osReleaseName() || 'Linux'}（内核 ${os.release()}）`;
}

/* ---------------- 读 ---------------- */

function info() {
  const cpus = os.cpus();
  const total = os.totalmem(), free = os.freemem();
  const up = os.uptime();
  return {
    os: label(),
    platform: OS,
    arch: os.arch(),
    cpu: cpus.length ? `${cpus[0].model.trim()} · ${cpus.length} 核` : '未知',
    memory: `${gb(total - free)} GB / ${gb(total)} GB（已用 ${Math.round((1 - free / total) * 100)}%）`,
    uptime: up > 86400 ? `${Math.floor(up / 86400)} 天 ${Math.floor((up % 86400) / 3600)} 小时`
      : up > 3600 ? `${Math.floor(up / 3600)} 小时 ${Math.floor((up % 3600) / 60)} 分`
        : `${Math.floor(up / 60)} 分钟`,
    node: process.version,
    raw: { cores: cpus.length, totalMem: total, freeMem: free, uptime: up, platform: PLATFORM, release: os.release() }
  };
}

function gb(n) {
  return Math.round((n / 1024 ** 3) * 10) / 10;
}

/** 解析 `df -kP` 的输出（mac / linux 共用；forOS 只影响过滤规则，方便脱机单测） */
function parseDf(text, forOS) {
  const target = forOS || OS;
  const rows = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || /^Filesystem\b/i.test(t)) continue;
    const parts = t.split(/\s+/);
    if (parts.length < 6) continue;
    const [fsName, blocks, , avail, cap] = parts;
    const mount = parts.slice(5).join(' ');
    const total = Number(blocks) * 1024;
    const free = Number(avail) * 1024;
    if (!total || Number.isNaN(total)) continue;

    // 只要真实磁盘：linux 看 /dev/ 开头；mac 看 / 与 /Volumes 下的挂载点
    if (target === 'mac') {
      const keep = mount === '/' || mount.startsWith('/Volumes/');
      if (!keep) continue;
      if (mount.startsWith('/Volumes/') && /(Time Machine|Backups)/i.test(mount)) continue;
    } else {
      if (!fsName.startsWith('/dev/')) continue;
      if (mount === '/boot/efi' || mount.startsWith('/snap/')) continue;
    }
    rows.push({
      drive: mount,
      short: mount === '/' ? '系统盘' : path.basename(mount),
      totalGB: gb(total),
      freeGB: gb(free),
      usedPct: Number(String(cap).replace('%', '')) || Math.round((1 - free / total) * 100),
      primary: mount === '/'
    });
  }
  // mac 上 / 和 /System/Volumes/Data 是同一块盘，只留一个
  const seen = new Set();
  return rows.filter(r => (seen.has(r.drive) ? false : (seen.add(r.drive), true)));
}

function disk() {
  if (!IS_WIN) {
    // df 是 POSIX 标配，不用猜发行版
    try {
      const out = require('child_process').execFileSync('df', ['-kP'], { encoding: 'utf8', timeout: 5000 });
      const drives = parseDf(out);
      return { drives, primary: drives.find(d => d.primary) || drives[0] || null };
    } catch (e) {
      return { drives: [], error: e.message.slice(0, 120) };
    }
  }
  const drives = [];
  for (let i = 67; i <= 90; i++) { // C..Z
    const root = String.fromCharCode(i) + ':\\';
    try {
      if (!fs.existsSync(root)) continue;
      const st = fs.statfsSync(root);
      const total = st.blocks * st.bsize;
      const free = st.bavail * st.bsize;
      if (!total) continue;
      drives.push({
        drive: root,
        short: String.fromCharCode(i),
        totalGB: gb(total),
        freeGB: gb(free),
        usedPct: Math.round((1 - free / total) * 100),
        primary: root === 'C:\\'
      });
    } catch (_) { }
  }
  return { drives, primary: drives.find(d => d.primary) || drives[0] || null };
}

/** 解析 `pmset -g batt`：`-InternalBattery-0 (id=…)	85%; discharging; 3:12 remaining` */
function parsePmset(text) {
  const t = String(text || '');
  const m = t.match(/(\d{1,3})%/);
  if (!m) return { present: false };
  const pct = Number(m[1]);
  const charging = /(charging|charged|AC attached)/i.test(t) && !/discharging/i.test(t);
  const left = t.match(/(\d{1,2}:\d{2})\s+remaining/);
  return { present: true, percent: pct, charging, remaining: left ? left[1] : '' };
}

/** 解析 /sys/class/power_supply 下的容量与状态 */
function parseBatterySys(capacity, status) {
  const raw = String(capacity == null ? '' : capacity).trim();
  if (!raw) return { present: false };
  const pct = Number(raw);
  if (!Number.isFinite(pct) || pct < 0) return { present: false };
  const st = String(status || '').trim();
  return { present: true, percent: pct, charging: /charg|full/i.test(st), status: st };
}

async function battery() {
  if (IS_WIN) {
    const out = await run('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand',
      Buffer.from('$b = Get-CimInstance Win32_Battery | Select-Object -First 1;' +
        'if ($b) { "$($b.EstimatedChargeRemaining)|$($b.BatteryStatus)" } else { "NONE" }', 'utf16le').toString('base64')
    ], 9000);
    if (!out || out === 'NONE') return { present: false };
    const [pct, status] = out.trim().split('|');
    const s = Number(status);
    return { present: true, percent: Number(pct), charging: s === 2 || s === 6 || s === 7 || s === 8 || s === 9, status: s };
  }
  if (IS_MAC) {
    try { return parsePmset(await run('pmset', ['-g', 'batt'], 5000)); } catch (_) { return { present: false }; }
  }
  // Linux：直接读 sysfs，不用装任何东西
  try {
    const base = '/sys/class/power_supply';
    const bat = fs.readdirSync(base).find(d => /^BAT/i.test(d));
    if (!bat) return { present: false };
    const read = f => { try { return fs.readFileSync(path.join(base, bat, f), 'utf8'); } catch (_) { return ''; } };
    return parseBatterySys(read('capacity'), read('status'));
  } catch (_) {
    return { present: false };
  }
}

/** 解析 `ps -axo pid=,rss=,comm=` */
function parsePs(text) {
  const rows = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!m) continue;
    rows.push({ name: path.basename(m[3].trim()), pid: Number(m[1]), memMB: Math.round(Number(m[2]) / 1024) });
  }
  return rows;
}

async function processes(limit) {
  let rows = [];
  if (IS_WIN) {
    const out = await run('tasklist', ['/FO', 'CSV', '/NH'], 8000);
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/^"([^"]+)","(\d+)","[^"]*","[^"]*","([\d,.]+)\s*K?"/);
      if (!m) continue;
      rows.push({ name: m[1], pid: Number(m[2]), memMB: Math.round(Number(m[3].replace(/[,.]/g, '')) / 1024) });
    }
  } else {
    const out = await run('ps', ['-axo', 'pid=,rss=,comm='], 8000);
    rows = parsePs(out);
  }
  rows.sort((a, b) => b.memMB - a.memMB);
  return { total: rows.length, top: rows.slice(0, Math.max(3, Math.min(15, limit || 6))) };
}

/* ---------------- 用默认程序打开 / 定位 ---------------- */

/**
 * Windows 上打开一个网址 / 文件：四条路依次试，第一条成功的就收。
 *
 * 为什么不是一句 `cmd /c start "" 网址` 完事：
 *   ① 命令只写 `cmd.exe`，就指望对方 PATH 里有 System32——别的机器上少一条，
 *      spawn 报的错被吞掉，表现就是"双击了，浏览器没动静"。一律用绝对路径。
 *   ② cmd 是控制台程序，为了不闪黑窗常给 windowsHide，可被 `start` 拉起来的
 *      程序会继承 SW_HIDE——浏览器确实起了，窗口却是藏着的。所以这条路必须放行窗口。
 *   ③ 真正常态的入口是 PowerShell 的 Start-Process（走 ShellExecute，URL / 协议 /
 *      文件都认，还能明确报错）和 rundll32 的 FileProtocolHandler（GUI 子系统，
 *      不起控制台）。这两个在前，cmd 与 explorer 只做兜底。
 *
 * 返回顺序就是尝试顺序；strict 表示"退出码不为 0 就算失败，接着试下一条"。
 */
function winOpenPlan(target) {
  const t = String(target || '');
  const root = process.env.SystemRoot || 'C:\\Windows';
  const sys32 = path.join(root, 'System32');
  // PowerShell 单引号字符串：里面再有单引号就写两遍
  const psq = "'" + t.replace(/'/g, "''") + "'";
  return [
    {
      name: 'powershell', strict: true, show: false,
      file: path.join(sys32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      args: ['-NoProfile', '-NonInteractive', '-Command',
        'Start-Process -FilePath ' + psq + ' -WindowStyle Normal']
    },
    {
      name: 'rundll32', strict: false, show: false,
      file: path.join(sys32, 'rundll32.exe'),
      args: ['url.dll,FileProtocolHandler', t]
    },
    {
      // 兜底：允许窗口出现。宁可闪一下黑框，也不要"打开了但看不见"
      name: 'cmd start', strict: true, show: true,
      file: path.join(sys32, 'cmd.exe'),
      args: ['/c', 'start', '', t]
    },
    {
      // explorer 走 shell 自己的打开方式；它常以 1 退出，不能拿退出码判生死
      name: 'explorer', strict: false, show: true, detach: true,
      file: path.join(root, 'explorer.exe'),
      args: [t]
    }
  ];
}

/** file:///C:/x.html 这种交给 ShellExecute 打不开，先还原成真实路径 */
function winTarget(target) {
  const t = String(target || '');
  if (!/^file:\/\//i.test(t)) return t;
  try { return require('url').fileURLToPath(t); } catch (_) { return t; }
}

/**
 * 系统里常见浏览器的绝对路径（按顺序）。
 * 最后一招用得上：有的机器"默认浏览器"这项关联坏了，ShellExecute 全程失败，
 * 但浏览器本体好好装着——那就绕过关联，直接把网址交给它。
 */
function browserExes() {
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  return [
    path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    local ? path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
    path.join(pf, 'Mozilla Firefox', 'firefox.exe'),
    path.join(pf86, 'Mozilla Firefox', 'firefox.exe')
  ].filter(Boolean);
}

function openWin(target) {
  const why = [];
  const t = winTarget(target);
  const plan = winOpenPlan(t);
  // 网址再补一条"绕过默认关联、直接叫浏览器"的兜底
  if (/^https?:\/\//i.test(t)) {
    for (const exe of browserExes()) {
      plan.push({ name: '直接开 ' + path.basename(exe), strict: false, show: true, file: exe, args: [t], detach: true });
    }
  }
  for (const c of plan) {
    if (!fs.existsSync(c.file)) { why.push(c.name + '：没有 ' + c.file); continue; }
    // 浏览器本体 / explorer 是要长期活着的，不能等它退出（等就会等成超时被杀）
    if (c.detach) {
      try {
        detach(c.file, c.args);
        return { ok: true, via: c.name };
      } catch (e) {
        why.push(c.name + '：' + (e.message || '起不来'));
        continue;
      }
    }
    let r = null;
    try {
      r = spawnSync(c.file, c.args, {
        timeout: c.name === 'powershell' ? 8000 : 3000,
        windowsHide: !c.show,
        stdio: ['ignore', 'ignore', 'pipe']
      });
    } catch (e) {
      why.push(c.name + '：' + (e.message || '起不来'));
      continue;
    }
    if (r && r.error) { why.push(c.name + '：' + (r.error.message || '起不来')); continue; }
    if (c.strict && r && r.status !== 0) {
      const msg = String((r.stderr || '').toString()).replace(/\s+/g, ' ').trim().slice(0, 120);
      why.push(c.name + '：退出码 ' + r.status + (msg ? '（' + msg + '）' : ''));
      continue;
    }
    return { ok: true, via: c.name };
  }
  const err = new Error('没有能用的打开方式（' + (why.join('；') || '系统里找不到') + '）');
  err.tries = why;
  throw err;
}

function openExternal(target) {
  const t = String(target || '');
  if (!t) throw new Error('没有要打开的目标');
  if (IS_WIN) return openWin(t);
  if (IS_MAC) {
    detach('open', [t]);
    return { ok: true, via: 'open' };
  }
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    // 服务器 / 容器里没有桌面：别假装打开了，文件本身是好的
    throw new Error('这台 Linux 没有图形界面（没有 DISPLAY），文件已经生成，去文件管理器里打开吧');
  }
  const xdg = findCmd('xdg-open');
  if (!xdg) throw new Error('这台 Linux 上没有 xdg-open，装一个 xdg-utils 就能打开文件');
  detach(xdg, [t]);
  return { ok: true, via: 'xdg-open' };
}

/** 在文件管理器里定位（选中文件，不是打开它） */
function revealPath(target) {
  const p = path.resolve(String(target || '').replace(/^["']|["']$/g, ''));
  if (!fs.existsSync(p)) throw new Error('这个路径不存在：' + p);
  const isDir = fs.statSync(p).isDirectory();
  if (IS_WIN) return detach('explorer.exe', [isDir ? p : '/select,' + p]);
  if (IS_MAC) return detach('open', isDir ? [p] : ['-R', p]);
  const xdg = findCmd('xdg-open');
  if (!xdg) throw new Error('这台 Linux 上没有 xdg-open，装一个 xdg-utils 就能定位文件');
  return detach(xdg, [isDir ? p : path.dirname(p)]);
}

/* ---------------- 开应用（白名单） ---------------- */

/**
 * 同一个意思，三个系统差得远：
 *   entries 里 win 是 exe/protocol，mac 是 .app 名，linux 是一串候选命令。
 * 键同时收中文和英文，用户怎么说都能认出来。
 */
const APP_DEFS = [
  { keys: ['记事本', 'notepad', '文本编辑'], win: 'notepad.exe', mac: 'TextEdit', linux: ['gedit', 'kate', 'gnome-text-editor', 'xed', 'mousepad'] },
  { keys: ['计算器', 'calculator', 'calc'], win: 'calc.exe', mac: 'Calculator', linux: ['gnome-calculator', 'kcalc', 'galculator'] },
  { keys: ['画图', 'paint', '预览'], win: 'mspaint.exe', mac: 'Preview', linux: ['eog', 'gwenview', 'shotwell'] },
  { keys: ['资源管理器', 'finder', '文件管理器', 'explorer'], win: 'explorer.exe', mac: 'Finder', linux: ['nautilus', 'dolphin', 'thunar', 'nemo'] },
  { keys: ['任务管理器', 'activity monitor', 'taskmgr', '系统监视器'], win: 'taskmgr.exe', mac: 'Activity Monitor', linux: ['gnome-system-monitor', 'ksysguard'] },
  { keys: ['命令提示符', '终端', 'terminal', 'cmd'], win: 'cmd.exe', mac: 'Terminal', linux: ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xterm'] },
  { keys: ['设置', 'settings', '系统设置'], win: 'ms-settings:', mac: 'System Settings', linux: ['gnome-control-center', 'systemsettings'] },
  { keys: ['截图工具', 'screenshot', 'snip'], win: 'snippingtool.exe', mac: 'Screenshot', linux: ['gnome-screenshot', 'spectacle'] }
];

const APPS = {};
for (const d of APP_DEFS) {
  // 同一份定义给所有别名，中文名与英文名指向同一个对象
  const entry = { win: d.win, mac: d.mac, linux: d.linux, label: d.keys[0], keys: d.keys };
  for (const k of d.keys) APPS[k] = entry;
}

/** mac 上先问 Launch Services 认不认识这个 App（不认识就别假装打开了） */
function macHasApp(app) {
  const r = spawnSync('open', ['-Ra', app], { encoding: 'utf8', timeout: 4000 });
  return r.status === 0;
}

function openApp(name) {
  const key = String(name || '').trim();
  const def = APPS[key] || APPS[key.toLowerCase()];
  if (!def) {
    const human = APP_DEFS.map(d => d.keys[0]);
    throw new Error('不在白名单里：' + key + '。能用的是 ' + human.join('、'));
  }
  if (IS_WIN) {
    detach('cmd.exe', ['/c', 'start', '', def.win]);
    return { app: def.label, exe: def.win, os: OS };
  }
  if (IS_MAC) {
    if (!macHasApp(def.mac)) throw new Error('这台 Mac 上没找到「' + def.mac + '」，换一个应用试试');
    detach('open', ['-a', def.mac]);
    return { app: def.label, exe: def.mac, os: OS };
  }
  for (const cand of def.linux) {
    const p = findCmd(cand);
    if (p) { detach(p, []); return { app: def.label, exe: p, os: OS }; }
  }
  throw new Error('这台 Linux 上没装对应的图形应用（试过 ' + def.linux.join(' / ') + '）');
}

/* ---------------- 写剪贴板（只写不读） ---------------- */

async function clipboardWrite(text) {
  const t = String(text || '');
  if (!t.trim()) throw new Error('没有要复制的内容');
  if (t.length > 20000) throw new Error('太长了，剪贴板放不下（上限 2 万字）');

  if (IS_WIN) {
    // 用文件中转，避免中文与引号在命令行里被吃掉
    const tmp = path.join(os.tmpdir(), 'sherlot-clip-' + Date.now() + '.txt');
    fs.writeFileSync(tmp, t, 'utf8');
    try {
      await run('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand',
        Buffer.from('Set-Clipboard -Value ([IO.File]::ReadAllText("' + tmp.replace(/"/g, '`"') + '", [Text.Encoding]::UTF8))', 'utf16le').toString('base64')
      ], 8000);
    } finally {
      try { fs.unlinkSync(tmp); } catch (_) { }
    }
    return { chars: t.length, via: 'Set-Clipboard' };
  }

  if (IS_MAC) {
    await pipe('pbcopy', [], t);
    return { chars: t.length, via: 'pbcopy' };
  }

  const tries = [
    ['wl-copy', []],
    ['xclip', ['-selection', 'clipboard']],
    ['xsel', ['--clipboard', '--input']]
  ];
  for (const [cmd, args] of tries) {
    if (!hasCmd(cmd)) continue;
    await pipe(cmd, args, t);
    return { chars: t.length, via: cmd };
  }
  throw new Error('这台 Linux 上没有剪贴板工具，装 xclip（或 wl-clipboard）就能用');
}

/* ---------------- 本机地址（局域网演示用） ---------------- */

/** 是不是内网地址（同网段演示时优先报这些） */
function isPrivate(ip) {
  if (/^10\./.test(ip)) return true;
  if (/^192\.168\./.test(ip)) return true;
  const m = ip.match(/^172\.(\d+)\./);
  return !!m && Number(m[1]) >= 16 && Number(m[1]) <= 31;
}

function netAddrs() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const n of nets[name] || []) {
      if (n.family !== 'IPv4' || n.internal) continue;
      if (n.address.startsWith('169.254.')) continue; // 没拿到 DHCP 时的自动地址，报了也没用
      const virtual = /(vpn|tun|tap|radmin|tailscale|zerotier|virtual|vmware|vbox)/i.test(name);
      out.push({ iface: name, address: n.address, private: isPrivate(n.address), virtual });
    }
  }
  // 排序：常见网卡 + 内网地址优先，VPN / 虚拟网卡往后放
  const score = a => {
    let s = 0;
    if (a.private) s += 2;
    if (/(wi-?fi|wlan|ethernet|以太网|无线|en0|eth|enp)/i.test(a.iface)) s += 2;
    if (/(vpn|tun|tap|radmin|tailscale|zerotier|virtual|vmware|vbox)/i.test(a.iface)) s -= 3;
    return s;
  };
  return out.sort((a, b) => score(b) - score(a));
}

/* ---------------- 能力位：这台机器能干什么 ---------------- */

/*
 * 这台机器能干什么，一个进程里答一次就够了。
 *
 * 底下是 findCmd：顺着 PATH 一个一个目录 fs.existsSync，还要乘上 PATHEXT 的
 * 五六个后缀。Windows 上量出来是 200 毫秒上下——每次 /api/state、每一轮对话
 * 收尾（done 里带 state）都要重算一遍，白等。装没装 LibreOffice 不会在一顿饭
 * 之内变，所以给 10 分钟缓存；真装上了，等十分钟或重启一次就到。
 */
let capsCache = null;
const CAPS_TTL = 10 * 60 * 1000;

function caps(fresh) {
  if (!fresh && capsCache && Date.now() - capsCache.at < CAPS_TTL) return capsCache.value;
  const value = computeCaps();
  capsCache = { at: Date.now(), value };
  return value;
}

function computeCaps() {
  // LibreOffice 在 mac 上不在 PATH 里，装完得按 .app 里的路径找
  const macSoffice = '/Applications/LibreOffice.app/Contents/MacOS/soffice';
  const soffice = findCmd('soffice') || findCmd('libreoffice')
    || (IS_MAC && fs.existsSync(macSoffice) ? macSoffice : '');
  return {
    os: OS,
    name: NAME,
    label: label(),
    // Office 自动化：只有 Windows 有 COM；别的系统用默认程序打开
    officeAuto: IS_WIN,
    open: IS_WIN || IS_MAC || !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY),
    // 导 PDF：Windows 走 Office；mac/Linux 有 LibreOffice 也行
    pdf: IS_WIN ? 'office' : (soffice ? 'soffice' : ''),
    soffice: soffice || '',
    // 工具里真正能用的能力
    battery: true,
    processes: true,
    clipboard: IS_WIN || IS_MAC || ['wl-copy', 'xclip', 'xsel'].some(hasCmd),
    lan: true
  };
}

/** 机器概况一句话，给模型当上下文 */
function digest() {
  try {
    const i = info();
    const d = disk();
    const main = d.primary || (d.drives || [])[0];
    return `${i.os}｜${i.cpu}｜内存 ${i.memory}` + (main ? `｜${main.drive} 剩 ${main.freeGB} GB / ${main.totalGB} GB` : '');
  } catch (e) {
    return '系统信息读取失败：' + e.message;
  }
}

module.exports = {
  OS, NAME, IS_WIN, IS_MAC, IS_LINUX,
  PLATFORM,
  run, quiet, detach, pipe, findCmd, hasCmd,
  label, info, disk, battery, processes, parseDf, parsePmset, parseBatterySys, parsePs, macVersion,
  openExternal, openWin, winOpenPlan, winTarget, browserExes, revealPath, openApp, clipboardWrite,
  netAddrs, caps, digest, APPS, APP_DEFS
};

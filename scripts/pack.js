'use strict';
/**
 * 打一个"拷到别人电脑就能用"的便携包
 *
 *   node scripts/pack.js            给当前这台机器的系统打包
 *   node scripts/pack.js --no-zip   只要文件夹，不压 zip
 *
 * 包里有什么：代码 + 前端 + 文档 + start 启动器 + 一份 Node 运行时。
 * 包里没有什么：data/（你的档案一条都不带走）、测试图、dist 自身。
 *
 * 为什么运行时直接抄 process.execPath：
 *   不联网、不挑版本、不依赖 npm；Windows 上就是 node.exe，mac/Linux 上
 *   是那个 node 可执行文件，拷进去就能跑。换系统就在那台机器上再跑一次这个脚本。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OS = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux';
const ARCH = process.arch; // x64 / arm64
const NAME = `sherlot-${OS}-${ARCH}`;
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(DIST, NAME);

const COPY = ['server.js', 'package.json', 'README.md', 'Sherlot.vbs', 'make-shortcut.bat', 'no-node.txt', 'start.bat', 'start.sh', 'start.command', 'start-lan.bat', 'start-demo.bat', 'start-demo.sh'];
const COPY_DIRS = ['lib', 'public', 'docs'];
// 演示模式的两个脚本要跟着包走：路演用的就是它
const COPY_FILES = ['scripts/demo.js', 'scripts/demo-seed.js', 'scripts/shortcut.js'];

function rm(p) {
  try { fs.rmSync(p, { recursive: true, force: true }); } catch (_) { }
}

function sizeOf(p) {
  let total = 0;
  const walk = q => {
    let st;
    try { st = fs.statSync(q); } catch (_) { return; }
    if (st.isDirectory()) { for (const f of fs.readdirSync(q)) walk(path.join(q, f)); }
    else total += st.size;
  };
  walk(p);
  return total;
}

const mb = n => (n / 1024 / 1024).toFixed(1) + ' MB';

function main() {
  console.log('');
  console.log('  打包 ' + NAME);
  console.log('  ' + '─'.repeat(46));

  rm(OUT);
  fs.mkdirSync(OUT, { recursive: true });

  // 1. 代码
  for (const f of COPY) {
    const src = path.join(ROOT, f);
    if (!fs.existsSync(src)) continue;
    fs.copyFileSync(src, path.join(OUT, f));
  }
  for (const d of COPY_DIRS) {
    const src = path.join(ROOT, d);
    if (!fs.existsSync(src)) continue;
    fs.cpSync(src, path.join(OUT, d), { recursive: true });
  }
  for (const f of COPY_FILES) {
    const src = path.join(ROOT, f);
    if (!fs.existsSync(src)) continue;
    fs.mkdirSync(path.dirname(path.join(OUT, f)), { recursive: true });
    fs.copyFileSync(src, path.join(OUT, f));
  }

  // 2. 运行时（这一份让目标机器不用装 Node）
  //
  // 这一步值得一道护栏：漏了它，包表面完整，到别人机器上双击才报
  // "找不到 Node"——那时候现场没有编译工具，也没法临时补。
  // 所以拷完量一下大小，太小就当场报错，不产出一个跑不起来的包。
  const bundled = path.join(ROOT, 'runtime', OS === 'win' ? 'node.exe' : 'node');
  const nodeSrc = fs.existsSync(bundled) ? bundled : fs.realpathSync(process.execPath);
  const rtDir = path.join(OUT, 'runtime', OS === 'win' ? '' : 'bin');
  fs.mkdirSync(rtDir, { recursive: true });
  const rtName = OS === 'win' ? 'node.exe' : 'node';
  const rtDst = path.join(rtDir, rtName);
  fs.copyFileSync(nodeSrc, rtDst);
  if (OS !== 'win') fs.chmodSync(rtDst, 0o755);
  const rtSize = fs.statSync(rtDst).size;
  if (rtSize < 20 * 1024 * 1024) {
    throw new Error('运行时没拷全：' + rtDst + ' 只有 ' + rtSize + ' 字节（应大于 20MB），这个包到别人机器上跑不起来');
  }
  console.log('  Node   ' + rtName + '  ' + mb(rtSize) + '  取自 ' + (nodeSrc === bundled ? '仓库 runtime/' : '本机 node'));
  if (OS === 'mac' && /\/Cellar\/|\/homebrew\//i.test(nodeBin)) {
    console.log('  ! 这台 Mac 的 Node 来自 Homebrew，单独拷走可能缺它依赖的库。');
    console.log('    要给别的 Mac 用，建议改用官网 .pkg / tar.gz 里的 node 再打一次包。');
  }

  // 3. 启动器可执行位（zip 里会保留；Windows 上无所谓）
  for (const f of ['start.sh', 'start.command', 'start-demo.sh']) {
    try { fs.chmodSync(path.join(OUT, f), 0o755); } catch (_) { }
  }

  // 4. 一句话说明
  const first = OS === 'win' ? '双击 Sherlot.vbs（没有黑窗口，直接出应用窗口；要看日志就用 start.bat）'
    : OS === 'mac' ? '双击 start.command（被系统拦下就右键 → 打开）'
      : '在终端里执行 ./start.sh';
  fs.writeFileSync(path.join(OUT, 'START-HERE.txt'),
    'Sherlot 便携版（' + NAME + '）\n\n'
    + '启动：' + first + '\n'
    + '演示：' + (OS === 'win' ? '双击 start-demo.bat' : './start-demo.sh') + '（虚构档案，不碰真档案，强制离线）\n'
    + '局域网：' + (OS === 'win' ? '双击 start-lan.bat' : './start.sh --lan') + '（同一个 Wi-Fi 下的手机也能打开）\n'
    + (OS === 'win' ? '桌面图标：双击 make-shortcut.bat（在桌面放一个 Sherlot，带图标，双击就开）\n' : '')
    + '停止：' + (OS === 'win' ? '在应用窗口里 设置 → 退出程序；或关掉 start.bat 的窗口' : '在终端里按 Ctrl+C') + '\n\n'
    + '一开始没有地址栏、没有标签页，那是对了：它用的是 Edge / Chrome 的应用模式。\n'
    + '这个包里不含任何档案（data/ 没有打进来）。第一次运行会在本目录新建 data/。\n'
    + '也不用装 Node：runtime\\ 里那份就是运行环境，和这个文件夹一起拷走即可。\n'
    + '没有配模型 Key 也能用：走本地推理，断网可演示。\n', 'utf8');

  // 5. 压 zip：用项目自带的极简 zip（lib/zip.js），不依赖 tar / zip 装没装
  let zipPath = '';
  if (!process.argv.includes('--no-zip')) {
    const out = path.join(DIST, NAME + '.zip');
    rm(out);
    try {
      const files = {};
      const walk = (dir, prefix) => {
        for (const f of fs.readdirSync(dir)) {
          const abs = path.join(dir, f);
          const rel = prefix ? prefix + '/' + f : f;
          const st = fs.statSync(abs);
          if (st.isDirectory()) walk(abs, rel);
          else files[rel] = fs.readFileSync(abs);
        }
      };
      walk(OUT, '');
      const t0 = Date.now();
      fs.writeFileSync(out, require('../lib/zip').zip(files));
      zipPath = out;
      console.log('  （压缩用了 ' + ((Date.now() - t0) / 1000).toFixed(1) + ' 秒）');
    } catch (e) {
      console.log('  （压缩失败，不影响文件夹直接用：' + e.message + '）');
    }
  }

  // 6. 报账
  const folderSize = sizeOf(OUT);
  console.log('');
  console.log('  目录   ' + path.relative(ROOT, OUT) + '   ' + mb(folderSize));
  console.log('  运行时 ' + path.relative(OUT, path.join(rtDir, rtName)) + '（' + mb(fs.statSync(path.join(rtDir, rtName)).size) + '）');
  if (zipPath) console.log('  压缩包 ' + path.relative(ROOT, zipPath) + '   ' + mb(fs.statSync(zipPath).size));
  console.log('');
  console.log('  不含 data/：别人的电脑上第一次运行会新建空档案。');
  console.log('  换系统打包：在那台机器上跑一次 node scripts/pack.js。');
  console.log('');
}

main();

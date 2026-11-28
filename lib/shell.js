'use strict';
/**
 * 把网页"开成一个应用窗口"
 *
 * 为什么需要这一层：
 *   现在双击启动之后，用户拿到的是一个带地址栏、带标签页、带书签栏的浏览器，
 *   背后还挂着一个黑窗口。看起来就是"一个网页"——哪怕数据全在本机、断网照跑。
 *   而 Edge / Chrome 有一个官方模式：`--app=<网址>`，开了之后没有地址栏、没有标签页，
 *   任务栏里是独立的一项，窗口标题和图标都是这个站点自己的。零依赖、零体积，
 *   开关就是这几个参数。Electron 能做到的"看着像应用"，这一步已经做到了八成。
 *
 * 三条不做的事：
 *   ① 不碰用户的默认浏览器设置，也不改注册表；
 *   ② 找不到 Chromium 系浏览器就老老实实回落默认浏览器——宁可像网页，不可打不开；
 *   ③ 不改任何业务代码：它只是决定"地址被谁打开"。
 *
 * 顺带管"是不是已经在跑"：双击两次不该起两个进程去抢同一份 state.json。
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const platform = require('./platform');

/** 窗口开多大：和界面设计稿的舒适宽度一致；用户拖过之后浏览器自己会记住 */
const WIN_SIZE = '1280,900';

/**
 * 系统里能开 `--app` 的浏览器（按顺序）。
 * 只列 Chromium 系：Firefox 没有 `--app`，塞参数进去只会多开一个普通标签页。
 */
function chromiumList() {
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  const home = process.env.HOME || '';
  if (process.platform === 'win32') {
    return [
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      local ? path.join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : '',
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      local ? path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
      path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')
    ].filter(Boolean);
  }
  if (process.platform === 'darwin') {
    return [
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      home ? path.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome') : '',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
    ].filter(Boolean);
  }
  // Linux：发行版各叫各的，交给 which 去找
  return ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge']
    .map(n => platform.findCmd(n))
    .filter(Boolean);
}

/** 第一个真存在的可执行文件；没有就 null */
function chromium() {
  for (const exe of chromiumList()) {
    try {
      if (path.isAbsolute(exe)) { if (fs.existsSync(exe)) return exe; }
      else return exe;         // findCmd 找到的就是命令名，交给 spawn 走 PATH
    } catch (_) { }
  }
  return null;
}

/**
 * `--app` 那串参数。
 * `--no-first-run` / `--no-default-browser-check` 是给"这台机器第一次开浏览器"用的：
 * 少了它们，某些新装环境会先弹一个欢迎页，应用窗口反而躲在后面。
 */
function appArgs(url) {
  return [
    '--app=' + url,
    '--window-size=' + WIN_SIZE,
    '--no-first-run',
    '--no-default-browser-check'
  ];
}

/**
 * 开一个应用窗口。
 * @returns {{ok:boolean, via:string, app:boolean}}
 */
function openWindow(url) {
  const exe = chromium();
  if (exe) {
    try {
      platform.detach(exe, appArgs(url));
      return { ok: true, via: path.basename(exe), app: true };
    } catch (e) {
      // 有浏览器但拉不起来（权限 / 被安全软件拦）：别停在这，退回默认浏览器
      console.log('   窗口   ' + path.basename(exe) + ' 拉不起来（' + e.message + '），改用默认浏览器。');
    }
  }
  const r = platform.openExternal(url);
  return { ok: !!(r && r.ok), via: (r && r.via) || '默认浏览器', app: false };
}

/**
 * 这个端口上是不是已经有一份 Sherlot 在跑？
 *
 * 只看 /api/health 里的 app 字段：别的程序占着 7788 也回 200、也可能回 {"ok":true}，
 * 认错人就会把用户带到一个不相干的页面上，比"没反应"更糟。
 *
 * @returns {Promise<Object|null>} 命中时回 health（含 engine / local），否则 null
 */
function probe(port, timeout) {
  return new Promise(resolve => {
    const req = http.get({
      host: '127.0.0.1',
      port,
      path: '/api/health',
      timeout: timeout || 800
    }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', d => { if (raw.length < 4096) raw += d; });
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(raw); } catch (_) { }
        resolve(j && j.ok === true && j.app === 'sherlot' ? j : null);
      });
    });
    req.on('timeout', () => { try { req.destroy(); } catch (_) { } resolve(null); });
    req.on('error', () => resolve(null));
  });
}

module.exports = { chromiumList, chromium, appArgs, openWindow, probe, WIN_SIZE };

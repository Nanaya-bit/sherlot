'use strict';
/**
 * 系统工具的入口（保留老名字，实现已经搬到 platform.js）
 *
 * 为什么还留着这个文件：
 *   tools.js / agent.js / server.js 都按 syswin.* 在调，接口别动，
 *   底下换成跨平台实现，Windows 的行为一个字不改，mac / Linux 也有对应做法。
 */
const platform = require('./platform');

const IS_WIN = platform.IS_WIN;

const info = platform.info;
const disk = platform.disk;
const battery = platform.battery;
const processes = platform.processes;
const openApp = platform.openApp;
const clipboardWrite = platform.clipboardWrite;
const digest = platform.digest;

/** 定位文件 / 打开文件夹：三个系统各自的文件管理器 */
function openPath(target) {
  platform.revealPath(target);
  let isDir = false;
  try {
    const fs = require('fs');
    const path = require('path');
    isDir = fs.statSync(path.resolve(String(target || ''))).isDirectory();
  } catch (_) { }
  return { path: String(target || ''), isDir };
}

module.exports = {
  IS_WIN, info, disk, battery, processes, openApp, openPath, clipboardWrite, digest,
  APPS: platform.APPS,
  openPathRaw: platform.revealPath,
  caps: platform.caps,
  label: platform.label
};

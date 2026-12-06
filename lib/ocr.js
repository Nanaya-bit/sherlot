'use strict';
/**
 * 本地读图：把图片里的文字认出来，不依赖任何模型。
 *
 * 为什么需要它：纯文本模型（DeepSeek、Kimi、qwen-plus 这类）收下图片照样回 200，
 * 心里却看不见——以前只有两条路，要么换个能看图的模型，要么配一个"看图模型"。
 * 两样都没有的时候，用户传了一张截图，它只能说"我读不到内容"。
 *
 * Windows 自带识别引擎（Windows.Media.Ocr）本身就认中文，还是离线的。
 * 这里在**上传那一刻**就把图里的字认出来，之后不管用哪个模型，拿到的都是文字。
 *
 * 认不出来（非 Windows、没装中文语言包、图太糊）就老实返回 ok:false，
 * 上层照旧走"看图模型"或"直说读不到"，绝不编。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const PS1 = path.join(__dirname, 'ocr.ps1');
const TIMEOUT = 25000;

/** 这一轮跑下来的能力结论：成功一次就一直用；明确没引擎就不再反复试 */
let cap = { tried: false, ok: false, lang: '', reason: '', at: '' };

function windows() {
  return process.platform === 'win32';
}

/**
 * Windows OCR 认中文时会把每个字当成一个"词"，行文本就变成「竞 赛 闭 幕 式」。
 * 数字和冒号之间也会被塞空格。这些空格对人没意义、对模型是噪音，按字符类型收掉：
 * 中文之间、中文与数字之间、数字之间、冒号两侧的空格都去掉，英文单词之间留着。
 */
function tidy(raw) {
  let t = String(raw || '').replace(/\r\n?/g, '\n').replace(/[ \t\u00a0]+/g, ' ');
  const CJK = '\\u4e00-\\u9fa5\\u3000-\\u303f\\uff00-\\uffef';
  t = t.replace(new RegExp('(?<=[' + CJK + ']) +(?=[' + CJK + '])', 'g'), '');
  t = t.replace(new RegExp('(?<=[' + CJK + ']) +(?=[0-9A-Za-z])', 'g'), '');
  t = t.replace(new RegExp('(?<=[0-9A-Za-z]) +(?=[' + CJK + '])', 'g'), '');
  t = t.replace(/(?<=\d) +(?=\d)/g, '');
  t = t.replace(/ *([:：]) */g, '$1');
  t = t.replace(/(?<=[\u4e00-\u9fa5]) +(?=[，。！？、；：）】」』])/g, '');
  t = t.replace(/(?<=[（【「『]) +(?=[\u4e00-\u9fa5])/g, '');
  return t.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 认一张图。
 * @returns {{ok:boolean,text:string,lang:string,reason:string,ms:number}}
 */
function read(imgPath) {
  const t0 = Date.now();
  const fail = reason => ({ ok: false, text: '', lang: '', reason, ms: Date.now() - t0 });

  if (!windows()) return fail('这台机器不是 Windows，用不了系统自带的识别引擎');
  if (cap.tried && !cap.ok) return fail(cap.reason || '上次没认出字来');
  if (!imgPath || !fs.existsSync(imgPath)) return fail('图片文件不在了');

  const out = path.join(os.tmpdir(), 'sherlot-ocr-' + process.pid + '-' + Date.now() + '.json');
  let r;
  try {
    /*
     * 参数走环境变量，不走 -Path/-Dest：这台机器上 PowerShell 5.1 用 -File 时
     * 命名参数绑不上（脚本里读到的是空串，写文件就报"路径不合法"）。
     */
    r = spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PS1
    ], {
      encoding: 'utf8',
      timeout: TIMEOUT,
      windowsHide: true,
      env: Object.assign({}, process.env, {
        SHERLOT_OCR_IN: path.resolve(imgPath),
        SHERLOT_OCR_OUT: out
      })
    });
  } catch (e) {
    cap = { tried: true, ok: false, lang: '', reason: e.message, at: new Date().toISOString() };
    return fail(e.message);
  }

  let data = null;
  try { data = JSON.parse(fs.readFileSync(out, 'utf8')); } catch (_) { data = null; }
  try { fs.unlinkSync(out); } catch (_) { }

  if (!data) {
    const why = (r && r.error && r.error.code === 'ETIMEDOUT')
      ? '识别超时（图太大或系统忙）'
      : '系统没给出识别结果';
    /* 超时是这张图的问题，不是引擎不在——下次还可以试；其余情况记下来别反复试 */
    if (!(r && r.error && r.error.code === 'ETIMEDOUT')) {
      cap = { tried: true, ok: false, lang: '', reason: why, at: new Date().toISOString() };
    }
    return fail(why);
  }

  if (!data.ok) {
    const why = data.reason === 'NO_ENGINE'
      ? '系统里没有可用的识别语言包（设置 → 时间和语言 → 语言 → 添加中文的"光学字符识别"）'
      : String(data.reason || '认不出来');
    cap = { tried: true, ok: false, lang: '', reason: why, at: new Date().toISOString() };
    return fail(why);
  }

  const text = tidy((data.lines || []).join('\n'));
  cap = { tried: true, ok: true, lang: data.lang || '', reason: '', at: new Date().toISOString() };
  if (!text) {
    /* 引擎在，但这张图里没有字（纯照片）。这不算失败，别写进"引擎不可用" */
    return { ok: false, text: '', lang: data.lang || '', reason: '这张图里没认出字来（可能是纯画面）', ms: Date.now() - t0 };
  }
  return { ok: true, text, lang: data.lang || '', reason: '', ms: Date.now() - t0 };
}

function summary() {
  return {
    platform: process.platform,
    ready: windows() && cap.tried ? cap.ok : (windows() ? null : false),
    tried: cap.tried,
    ok: cap.ok,
    lang: cap.lang,
    reason: cap.reason
  };
}

module.exports = { read, tidy, summary, windows };

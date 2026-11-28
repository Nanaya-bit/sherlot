'use strict';
/**
 * 语音输入的前端逻辑自测
 *
 * 这里不模拟浏览器，只验"判断"：
 *   有两条路时先信哪条、原生的半截和转写的整句怎么取舍、
 *   用户已经打了半句时语音接在哪、出错时那句人话是不是真能指路。
 * 真正开麦克风的部分在 CDP 里手动验（见 README 的验证记录）。
 */
const V = require('../public/js/voice');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

console.log('── 1. 两条腿怎么选 ──');
eq('都能用：一次说话两条一起走', V.pickEngine(true, true), 'both');
eq('只有原生识别', V.pickEngine(true, false), 'native');
eq('只有录音（Safari 常见）', V.pickEngine(false, true), 'recorder');
eq('都没有', V.pickEngine(false, false), 'none');

console.log('\n── 2. 接在已经打过的半句后面 ──');
eq('输入框是空的：只放语音', V.joinSpeech('', '明天开会'), '明天开会');
eq('中文直接接上，不硬塞空格', V.joinSpeech('帮我查一下', '明天天气'), '帮我查一下明天天气');
eq('英文之间留一个空格', V.joinSpeech('check', 'weather'), 'check weather');
eq('语音是空的不动原文本', V.joinSpeech('我打了一半', ''), '我打了一半');
eq('基线只有空格当没有', V.joinSpeech('   ', '你好'), '你好');

console.log('\n── 3. 什么才算"说了话" ──');
eq('汉字算', V.useful('提醒我'), true);
eq('字母算', V.useful('ok'), true);
eq('数字算', V.useful('3 点'), true);
eq('只有标点不算', V.useful('。。。'), false);
eq('只有空白不算', V.useful('   '), false);
eq('空值不算', V.useful(null), false);

console.log('\n── 4. 识别结果怎么收拾 ──');
eq('换行压成空格（不能发出去带换行的一声"嗯"）', V.cleanSpeech('提醒我\n明天\n开会'), '提醒我 明天 开会');
eq('去掉开头的标点', V.cleanSpeech('，提醒我开会'), '提醒我开会');
eq('中间的标点不动', V.cleanSpeech('提醒我，明天开会'), '提醒我，明天开会');
eq('两份结果取长的', V.betterText('提醒我', '提醒我明天下午三点交报告'), '提醒我明天下午三点交报告');
eq('一份是空的就取另一份', V.betterText('', '你好'), '你好');
eq('都是空的给空串', V.betterText('', ''), '');

console.log('\n── 5. 录音编码与计时 ──');
eq('都支持就选 opus（体积小）', V.chooseMime(() => true), 'audio/webm;codecs=opus');
eq('只支持 mp4（Safari）就用 mp4', V.chooseMime(m => m === 'audio/mp4'), 'audio/mp4');
eq('什么都不支持给空串，别硬开', V.chooseMime(() => false), '');
eq('0 秒', V.formatTime(0), '0:00');
eq('7.3 秒', V.formatTime(7300), '0:07');
eq('61 秒', V.formatTime(61000), '1:01');
eq('一次最多 60 秒', V.MAX_MS, 60000);

console.log('\n── 6. 出错时说人话 ──');
ok('权限被拒：指路去地址栏', /地址栏/.test(V.explainMicError('NotAllowedError')));
ok('没麦克风：说插一个', /麦克风/.test(V.explainMicError('NotFoundError')));
ok('被别的程序占着：说关掉它', /占着/.test(V.explainMicError('NotReadableError')));
ok('不认识的错误也带原始名字，方便搜', /XYZ/.test(V.explainMicError('XYZ')));
ok('网络错：说连不上语音服务', /连不上/.test(V.explainSpeechError('network')));
ok('没听到声音', /没听到/.test(V.explainSpeechError('no-speech')));
ok('识别被中断', /中断/.test(V.explainSpeechError('aborted')));

console.log('\n── 7. 收尾用哪份结果 ──');
eq('原生有字就用原生', V.chooseResult('提醒我开会', 5000, '').via, 'native');
eq('原生没字、录音够大：去转写', V.chooseResult('', 5000, 'network').via, 'blob');
eq('录音太小、原生又报错：报错', V.chooseResult('', 100, 'network').via, 'error');
eq('什么都没有：老实说没听到', V.chooseResult('', 0, '').via, 'empty');
eq('原生只给了标点等于没字', V.chooseResult('。。。', 5000, '').via, 'blob');
eq('原生结果顺手清洗过', V.chooseResult(' 提醒我\n开会 ', 5000, '').text, '提醒我 开会');

console.log('\n── 8. 挂载与偏好 ──');
eq('没给控件就不挂，不炸', V.mount({}), null);
eq('node 里没有 localStorage，默认"说完就发"', V.autoSendPref(), true);
ok('能力检测在 node 里也不炸', typeof V.supported().hasNative === 'boolean');
eq('阈值是 1.2KB（更小的录音不浪费一次请求）', V.MIN_BLOB, 1200);

console.log('\n' + '─'.repeat(46));
console.log(fail ? '✗ 语音输入：' + pass + ' 过 / ' + fail + ' 挂' : '✓ 语音输入：' + pass + ' 项全部通过');
process.exit(fail ? 1 : 0);

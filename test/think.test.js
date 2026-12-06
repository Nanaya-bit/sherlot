'use strict';
/**
 * 思考条：等的时候得看得见"等了多久、在等哪一步"
 *
 * 以前按下发送到看见第一个字，屏幕上只有一只闪的光标；判要不要动手、联网、
 * 模型开口，这几秒里没有任何东西告诉他还在动。现在：
 *   - 服务端报 stage（这一轮在干什么）+ 每条消息带 thinkMs（想了多久）；
 *   - 前端在他那边每 100ms 报一次秒数，说完留一行"思考 N 秒"，刷新回来还在；
 *   - 那一行不能抢正文：做完就不闪，断线就停。
 *
 * 这份测试是接线守卫：这几处只要有一处被改回去，他那边就又变成"卡住了"。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  fail++;
  console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : ''));
}

const SERVER = read('server.js');
const APP = read('public/js/app.js');
const CSS = read('public/css/style.css');
const STORE = read('lib/store.js');

console.log('\n── 1. 服务端：报"在干什么" ──');
{
  ok('有 stage 发送函数', /const stage = \(key, text\) =>/.test(SERVER));
  ok('开始判要不要动手时报一次', /stage\('plan',/.test(SERVER));
  ok('联网查之前报一次', /stage\('search',/.test(SERVER));
  ok('生成回复之前报一次', /stage\('think',/.test(SERVER));
  ok('收尾归档时报一次', /stage\('save',/.test(SERVER));
  ok('本地改写那一小段也有交代', /stage\('voice',/.test(SERVER));
  ok('包了一层 send 也把计时带下去（不然本地回复拿不到）', /sendTracked\.think = send\.think/.test(SERVER));
}

console.log('\n── 2. 时长跟着消息走，刷新回来还在 ──');
{
  ok('消息里带 thinkMs', /thinkMs: send\.think \? send\.think\(\) : null/.test(SERVER));
  ok('store 收下这个字段', /thinkMs: \(typeof m\.thinkMs === 'number'/.test(STORE));
  ok('老消息没有就是 null（不补假数）', /: null\s*\n\s*\};/.test(STORE) || /thinkMs:[\s\S]{0,80}: null/.test(STORE));
}

console.log('\n── 3. 前端：气泡下面那一行 ──');
{
  ok('气泡里带思考条', /class="think"/.test(APP));
  ok('每 100ms 报一次秒数', /setInterval\(\(\) => \{[\s\S]{0,120}?\}, 100\)/.test(APP));
  ok('stage 事件换文案', /case 'stage':/.test(APP) && /s\.stage\(d\.text/.test(APP));
  ok('出字之后不再说"正在想"', /'正在写'/.test(APP));
  ok('说完变成一行静态的"思考 N 秒"', /think' \+ secText|思考 ' \+ secText/.test(APP) || /'思考 ' \+ secText/.test(APP));
  ok('断线时把计时停掉', /abort\('没接上'\)/.test(APP) && /abort\(text\)\s*\{/.test(APP));
  ok('刷新回来的消息也显示时长', /m\.thinkMs/.test(APP));
}

console.log('\n── 4. 样式：看得见但不抢正文 ──');
{
  ok('有 .think 样式', /\.think\{/.test(CSS));
  ok('进行中有点在呼吸', /thinkPulse/.test(CSS));
  ok('做完就不闪、点也收掉', /\.think\.done \.think-dot\{display:none\}/.test(CSS));
  ok('断线用警示色', /\.think\.bad\{color:var\(--rose\)\}/.test(CSS));
  ok('减少动效偏好下不动', /prefers-reduced-motion[\s\S]{0,120}think/.test(CSS));
}

console.log('\n' + (fail ? '有失败：' + pass + ' 项通过，' + fail + ' 项失败' : '全部通过：' + pass + ' 项通过，0 项失败'));
process.exitCode = fail ? 1 : 0;

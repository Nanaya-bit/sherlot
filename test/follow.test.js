'use strict';
/**
 * 接话：他说的那句话里有东西，就着那个东西接过去
 *
 * 原来的兜底是「记下了。再给我两句，我好知道你是哪种人。」——
 * 他说「刚看完一部电影」，等的是一句关于电影的话，得到的是一张自报家门的表。
 * 于是只能反问一句"你在说什么"，我才改口。
 *
 * 这份测试钉五件事：
 *   ① 那句话不再出现（还有"查户口"式的地名/学校/年龄追问）；
 *   ② 有话题就按话题接：电影问哪部、歌问哪首、手机问预算、下雨提预报；
 *   ③ 句子里点了名字（在听坂本龙一 / 《年少日记》），就别再问"在听什么"；
 *   ④ 认不出话题时拿句子里的实词接住，不空手、不打探人；
 *   ⑤ 什么实词都没有的（"嗯""哈哈"）就一句短话，不追问。
 */
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), 'sherlot-follow-' + Date.now().toString(36));
process.env.SHERLOT_DATA = DIR;
const fs = require('fs');
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

const follow = require('../lib/follow');
const offline = require('../lib/offline');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  fail++;
  console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : ''));
}
function eq(name, got, want) {
  ok(name + '（得到 ' + JSON.stringify(got) + '）', JSON.stringify(got) === JSON.stringify(want), got);
}

const NOW = new Date(2026, 11, 5, 11, 0, 0);
const BASE = () => ({ reminders: [], clues: [], messages: [], persona: {}, moods: [], probes: [] });

/* 任何一句都不许出现的：把人挡在门外的查户口句 */
const BANNED = /再给我两句|你是哪种人|你是干什么的|多大了|做什么工作|在哪个城市|你是学生吗/;

console.log('\n── 1. 那句老兜底彻底没了 ──');
{
  const cases = [
    '刚看完一部电影',
    '我在考虑换个手机',
    '楼下新开了家店',
    '今天地铁上人特别多，挤得我鞋都掉了',
    '嗯',
    '哈哈'
  ];
  for (const t of cases) {
    const r = follow.reply(t, BASE(), { now: NOW });
    ok('「' + t + '」不再问' + '你是哪种人', r && !BANNED.test(r.line), r && r.line);
  }
}

console.log('\n── 2. 有话题就着话题接 ──');
{
  const film = follow.reply('刚看完一部电影', BASE(), { now: NOW });
  ok('电影：回的是电影的事', /片名|哪部|评分/.test(film.line), film.line);
  eq('电影：算问过话了（不再叠追问卡）', film.asked, true);
  eq('电影：认成了电影这一族', film.id, 'film');

  const titled = follow.reply('刚看完《年少日记》', BASE(), { now: NOW });
  ok('带了片名就用片名接', /年少日记/.test(titled.line), titled.line);

  const song = follow.reply('在听坂本龙一', BASE(), { now: NOW });
  ok('歌：点了名字就不再问"在听什么"', /坂本龙一/.test(song.line) && !/在听什么/.test(song.line), song.line);

  const phone = follow.reply('我在考虑换个手机', BASE(), { now: NOW });
  ok('手机：问用途和预算', /预算/.test(phone.line) && /干(?:什么|嘛)/.test(phone.line), phone.line);

  const rain = follow.reply('今天下雨了', BASE(), { now: NOW });
  ok('下雨：提预报，不说空话', /预报/.test(rain.line), rain.line);

  const roomie = follow.reply('室友又跟我吵', BASE(), { now: NOW });
  ok('人：问是一件事还是一阵子', /这一件事/.test(roomie.line), roomie.line);

  const crowd = follow.reply('今天地铁上人特别多，挤得我鞋都掉了', BASE(), { now: NOW });
  ok('路上受罪：给一个能落地的动作', /提醒/.test(crowd.line), crowd.line);
}

console.log('\n── 3. 认不出话题，就拿句子里的实词接住 ──');
{
  const r = follow.reply('那个投影仪支架我一直没弄明白', BASE(), { now: NOW });
  ok('有实词：把那个词拎出来', /投影仪|支架/.test(r.line), r.line);
  ok('有实词：给两条能办的路，不是"你多说两句"', /查|拆/.test(r.line), r.line);
  eq('有实词：算问过话了', r.asked, true);
}

console.log('\n── 4. 什么实词都没有：一句短话，不追问 ──');
{
  const m = follow.reply('嗯', BASE(), { now: NOW });
  ok('「嗯」：短', m.line.length <= 24, m.line);
  eq('「嗯」：不追问', m.asked, false);
  ok('「嗯」：不问查户口', !BANNED.test(m.line), m.line);

  const h = follow.reply('哈哈哈', BASE(), { now: NOW });
  ok('「哈哈」：顺着笑声问一句', /笑/.test(h.line), h.line);

  const sigh = follow.reply('唉', BASE(), { now: NOW });
  ok('「唉」：接住这口气', /怎么了|叹气/.test(sigh.line), sigh.line);
}

console.log('\n── 5. 接进本地回复以后，仍然是这样 ──');
{
  const st = BASE();
  const r = offline.respond('刚看完一部电影', st, { now: NOW });
  ok('回复里没有那句老兜底', !/再给我两句|你是哪种人/.test(r.text), r.text);
  ok('回复里问的是电影本身', /哪部|片名/.test(r.text), r.text);
  ok('不再叠一句"你在哪个城市"', !/哪个城市/.test(r.text), r.text);

  const st2 = BASE();
  const r2 = offline.respond('嗯', st2, { now: NOW });
  ok('「嗯」的回复短', r2.text.length <= 30, r2.text);
  ok('「嗯」不再"记下了"', !/记下了/.test(r2.text), r2.text);
}

console.log('\n── 6. 长度：接一句话不该写成一段话 ──');
{
  for (const t of ['刚看完一部电影', '我在考虑换个手机', '今天地铁上人特别多，挤得我鞋都掉了']) {
    const r = follow.reply(t, BASE(), { now: NOW });
    ok('「' + t.slice(0, 8) + '…」不超过 90 字', r.line.length <= 90, r.line.length);
  }
}

console.log('\n' + (fail ? '有失败：' + pass + ' 项通过，' + fail + ' 项失败' : '全部通过：' + pass + ' 项通过，0 项失败'));
process.exitCode = fail ? 1 : 0;

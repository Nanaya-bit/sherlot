'use strict';
/**
 * 情绪读数自测
 *
 * 这件事两侧都会伤人，所以两侧都得测：
 *   ① 该听见的没听见 —— 他说"撑不住了"，你回"记下了"，比不读还冷；
 *   ② 不该听见的乱听见 —— 他说"累死了"，你问"你是不是抑郁"，那叫冒犯。
 * 危机那一段单独加严：真阳性一个都不能漏，假阳性一个都不能有。
 */
const M = require('../lib/mood');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label, got === want, { got, want });
}
const read = t => M.read(t);

console.log('── 1. 听得出来是什么情绪 ──');
eq('累死了 → 疲惫', read('累死了，今天一点劲都没有').label, '疲惫');
eq('压力大睡不着 → 焦虑', read('最近压力好大，睡不着').label, '焦虑');
eq('提不起劲 → 低落', read('这几天什么都提不起劲').label, '低落');
eq('好烦 → 烦躁', read('好烦啊，静不下心').label, '烦躁');
eq('一个人扛 → 孤独', read('一个人扛着这些，连个说话的人都没有').label, '孤独');
eq('凭什么 → 委屈', read('凭什么都是我背锅').label, '委屈');
eq('撑不住 → 被压住', read('我真的撑不住了').label, '被压住');
eq('没用 → 自责', read('我真是没用，什么都做不好').label, '自责');
eq('麻了 → 麻木', read('现在什么都无所谓了').label, '麻木');
eq('交上去了 → 开心', read('论文终于交上去了').label, '开心');
eq('盼着 → 期待', read('就盼着放假那天').label, '期待');
eq('还行 → 平静', read('这两天还行').label, '平静');

console.log('\n── 2. 不该乱听：否定、闲聊、别人的话 ──');
ok('我不累 → 不算', !read('我不累').hit);
ok('我不焦虑 → 不算', !read('我不焦虑').hit);
ok('别想太多 → 不算（是在劝人）', !read('别想太多').hit);
ok('这题我不会做 → 不算', !read('这题我不会做').hit);
ok('积累了很多经验 → "累"是词里的字，不算', !read('积累了很多经验').hit);
ok('困难重重 → 不是"困"', !read('这个项目困难重重').hit);
ok('麻烦了 → 不是"烦"', !read('又要麻烦你了').hit);
ok('哭笑不得 → 不是"哭"', !read('我哭笑不得').hit);
ok('没事，还行 → 仍读得出"还行"', read('没事，还行').hit);
eq('"我还行"是平静不是疲惫', read('我还行').label, '平静');

console.log('\n── 3. 语气有多重 ──');
ok('"有点累" 比 "累" 轻', read('有点累').intensity < read('累').intensity,
  { light: read('有点累').intensity, plain: read('累').intensity });
ok('"累死了" 比 "累" 重', read('累死了').intensity > read('累').intensity);
ok('"特别累" 比 "累" 重', read('特别累').intensity > read('累').intensity);
ok('"有点累" 到不了"很重"', read('有点累').level !== 'heavy');
ok('"撑不住了" 是"很重"', read('撑不住了').level === 'heavy');
ok('两件事一起压 → 更重', read('论文没写完，还要交报告，烦死了').intensity >= 0.7);
ok('感叹号会加一点力道', read('好烦！！').intensity > read('好烦').intensity);
ok('强度封顶 0.95', read('累死了累死了累死了，撑不住了').intensity <= 0.95);

console.log('\n── 4. 冲着什么来的 ──');
eq('论文 → 学业', read('论文一个字没写，焦虑').about[0].label, '学业');
eq('加班 → 工作', read('天天加班，好累').about[0].label, '工作');
eq('我妈 → 家庭', read('我妈又催婚，烦死了').about[0].label, '家庭');
eq('室友 → 关系', read('室友半夜打游戏，烦').about[0].label, '关系');
eq('头疼 → 身体', read('头疼得厉害，还睡不着').about[0].label, '身体');
eq('三点睡 → 睡眠', read('昨晚三点才睡，累').about.some(a => a.id === 'sleep') ? '睡眠' : '无', '睡眠');
eq('房租 → 钱', read('房租又要交了，压力大').about.some(a => a.id === 'money') ? '钱' : '无', '钱');
ok('没有指向时也给空数组', Array.isArray(read('累').about) && read('累').about.length === 0);

console.log('\n── 5. 他要被听见，还是想要办法 ──');
eq('"怎么办" → 要方案', read('论文写不出来怎么办').need, 'solve');
eq('"该不该" → 要方案', read('我该不该退掉这门课').need, 'solve');
eq('只是说累 → 先听', read('今天好累').need, 'listen');
eq('"听我说" → 先听', read('你能不能听我说两句').need, 'listen');
eq('心情好 → 不用接', read('今天特别开心').need, 'none');

console.log('\n── 6. 危机：真的一个不漏 ──');
const crisisYes = [
  '我不想活了',
  '真的不想再活下去了',
  '我想自杀',
  '活着没意思',
  '不如死了算了',
  '我准备结束这一切',
  '我在这边割腕了',
  '活不下去了'
];
for (const t of crisisYes) ok('危机识别：' + t, read(t).crisis.hit === true && read(t).level === 'crisis');
ok('危机时强度顶格', read('我不想活了').intensity === 1);
ok('危机时 valence 取 -1', read('我不想活了').valence === -1);

console.log('\n── 7. 危机：夸张语一个都不许误报 ──');
const crisisNo = ['累死了', '笑死我了', '想死你了', '困死了', '气死我了', '热死了', '甜死了'];
for (const t of crisisNo) ok('不误报：' + t, read(t).crisis.hit === false);
ok('"作业多到想死"算极重，但不算轻生', read('作业多到想死').level === 'heavy' && read('作业多到想死').crisis.hit === false,
  { level: read('作业多到想死').level, crisis: read('作业多到想死').crisis.hit });

console.log('\n── 8. 说的是别人，还是自己 ──');
eq('朋友低落 → 别人', read('我朋友最近情绪很低落').subject, 'other');
eq('他睡不着 → 别人', read('他最近老是睡不着，很焦虑').subject, 'other');
eq('我妈催婚，烦的是我 → 自己', read('我妈又催婚，烦死了').subject, 'self');
eq('朋友的危机 → 别人', read('我朋友说他不想活了').subject, 'other');
eq('自己的危机 → 自己', read('我不想活了').subject, 'self');
ok('别人的危机也照样报危机', read('我室友说他想自杀').crisis.hit === true);

console.log('\n── 9. 这几天的走势 ──');
const at = d => new Date(Date.now() - d * 864e5).toISOString();
eq('没有历史 → new', M.trend([]).dir, 'new');
eq('一直很低 → worse', M.trend([
  { at: at(1), valence: -0.6 }, { at: at(2), valence: -0.5 }, { at: at(6), valence: 0.2 }
]).dir, 'worse');
eq('好转 → better', M.trend([
  { at: at(1), valence: 0.3 }, { at: at(2), valence: 0.2 }, { at: at(6), valence: -0.6 }
]).dir, 'better');
ok('持续低位会说出来', /低位/.test(M.trend([
  { at: at(1), valence: -0.6 }, { at: at(5), valence: 0.1 }
]).line));
ok('危机读数不参与走势（免得一条线被拉到底）', M.trend([
  { at: at(1), valence: -1, crisis: true }, { at: at(6), valence: 0.1 }
]).dir === 'new');

console.log('\n── 10. 从档案里取旧事 ──');
const state = {
  clues: [
    { dim: 'routine', title: '长期两点后入睡', confidence: 0.82, kind: 'fact' },
    { dim: 'social', title: '每周给家里打电话', confidence: 0.66, kind: 'inference' },
    { dim: 'identity', title: '本科在读', confidence: 0.9, kind: 'fact' },
    { dim: 'health', title: '有点驼背', confidence: 0.3, kind: 'inference' },
    { dim: 'environment', title: 'Chrome · Windows', confidence: 0.99, kind: 'fact' }
  ]
};
const f = M.facts(state, read('最近压力好大，论文没写完'));
eq('学习组取到身份类', f.study[0].title, '本科在读');
eq('生活组取到作息', f.life[0].title, '长期两点后入睡');
eq('家庭组取到关系', f.family[0].title, '每周给家里打电话');
ok('置信度太低的不进来', !JSON.stringify(f).includes('有点驼背'));
ok('设备不算旧事', !JSON.stringify(f).includes('Chrome'));
ok('身份类标成"不可执行"，不给建议用', f.study[0].actionable === false);
ok('作息类可执行', f.life[0].actionable === true);
ok('相关的维度排前面', M.facts(state, read('家里又催我')).family[0].title === '每周给家里打电话');

console.log('\n── 11. 给模型的这一段 ──');
const brief = M.brief(read('最近压力好大，论文一个字没写，睡不着'), state);
ok('写明情绪', /焦虑/.test(brief));
ok('写明冲着什么', /学业/.test(brief));
ok('写明他要什么', /先被听见/.test(brief));
ok('带上旧事', /长期两点后入睡|本科在读/.test(brief));
ok('给了禁令', /加油/.test(brief) && /想开点/.test(brief));
ok('明确不许诊断', /不诊断|不贴标签/.test(brief));
ok('没有情绪时不产出这一段', M.brief(read('帮我看下这段代码'), state) === '');
const cb = M.brief(read('我不想活了'), state);
ok('危机段：给热线', /12356/.test(cb));
ok('危机段：给急救', /120/.test(cb));
ok('危机段：不许保证', /不承诺/.test(cb));
ok('危机段：不带旧事（不拿档案说事）', !/长期两点后入睡/.test(cb));
const pb = M.brief(read('论文终于交上去了，太爽了'), state);
ok('好情绪段：不分析人', /别把好情绪当病例/.test(pb));

console.log('\n── 12. 没有模型时，说得出人话 ──');
const l1 = M.local(read('最近压力好大，论文一个字没写，睡不着'), state);
const forbidden = /加油|会好的|想开点|别想太多|我理解你|我懂你|根据你的档案|抑郁症|焦虑症|你这是/;
ok('接住了一句', /悬着|松不下来|压着/.test(l1.text), l1.text);
ok('给了一个今晚能做的动作', /写成一句话|半小时|关灯|放下/.test(l1.text), l1.text);
ok('带上了跨领域建议', l1.advice.length >= 1 && /学习|生活|家庭/.test(l1.advice.map(a => a.domain).join('')));
ok('没有禁语', !forbidden.test(l1.text), l1.text);
ok('没有把旧事当清单念', !/根据/.test(l1.text));
const l2 = M.local(read('有点累，还好'), state);
ok('轻的时候不跨领域说教', l2.advice.length === 0, l2.advice);
ok('轻的时候用轻的说法', /乏|耗得/.test(l2.text) && !/电真的用完了/.test(l2.text), l2.text);
const l3 = M.local(read('好烦啊，室友又在半夜打游戏'), state);
ok('冲着关系来的，先给关系那边的办法', /规矩|耳机|灯/.test(l3.text), l3.text);
const l4 = M.local(read('我妈又催婚，烦死了'), state);
ok('冲着家里来的，给的是边界不是"多沟通"', /晚两天|不必今晚/.test(l4.text) && !/多沟通|理解父母/.test(l4.text), l4.text);
const lc = M.local(read('我不想活了'), state);
ok('危机回复带热线', /12356/.test(lc.text));
ok('危机回复带急救', /120/.test(lc.text));
ok('危机回复不推方案', lc.advice.length === 0 && lc.acts.length === 0);
ok('危机回复不诊断', !/抑郁|焦虑症|你这是/.test(lc.text));
const lo = M.local(read('我朋友最近情绪很低落，不想活了'), state);
ok('别人的危机：教他怎么帮，而不是给那个人评估', /别一个人劝|接线员|别让他独处/.test(lo.text), lo.text);
ok('别人的危机：替他也卸一点责任', /不用把所有责任/.test(lo.text));
const lo2 = M.local(read('我朋友最近情绪很低落'), state);
ok('别人的低落：接的是"你也累"，不是替他分析那个人', /压在你身上|你也被/.test(lo2.text), lo2.text);
ok('别人的低落：给的是怎么问、怎么陪', /问一句|陪着/.test(lo2.text));
ok('别人的低落：不贴标签', !/他这是|他得了|抑郁了/.test(lo2.text));
ok('好情绪不硬上关怀', M.local(read('今天特别开心'), state) === null);

console.log('\n── 13. 锚点：最后那一行 ──');
ok('危机锚点要求放下风格', /放下风格/.test(M.anchorLine(read('我不想活了'))));
ok('很重的锚点要求话少', /话少/.test(M.anchorLine(read('我真的撑不住了'))));
ok('要方案的锚点允许给办法', /再接办法/.test(M.anchorLine(read('烦死了，论文写不出来怎么办'))));
ok('没有情绪就没有锚点', M.anchorLine(read('你好')) === '');

console.log('\n── 14. 求助渠道与兜底 ──');
ok('热线号码是 12356', M.SAFETY.hotline === '12356');
ok('模型漏了渠道就补上', /12356/.test(M.ensureSafety('我听见了。')));
ok('已经写了就不重复补', M.ensureSafety('可以打 12356。') === '可以打 12356。');
ok('补的时候不吞原话', M.ensureSafety('我听见了。').startsWith('我听见了。'));

console.log('\n' + '─'.repeat(46));
console.log(fail ? '✗ 情绪：' + pass + ' 过 / ' + fail + ' 挂' : '✓ 情绪：' + pass + ' 项全部通过');
process.exit(fail ? 1 : 0);

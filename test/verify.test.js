'use strict';
/**
 * verify 自测
 *
 * 复核这道关卡最容易出的两种错：
 *   ① 该抓的没抓住（放行错答案）——比不验更坏；
 *   ② 不该抓的乱抓（把"令 x=2"当算错）——用户就不信它了。
 * 所以这里两侧都要测。
 */
const V = require('../lib/verify');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label, got === want, { got, want });
}

console.log('── 1. 从回答里抽最终答案 ──');
eq('> 答案：-1053', V.extractAnswer('步骤略。\n\n> 答案：-1053').answer, '-1053');
eq('**答案**：25', V.extractAnswer('**答案**：25').answer, '25');
eq('最终答案：x>0', V.extractAnswer('最终答案：x>0。').answer, 'x>0');
eq('全角冒号也认', V.extractAnswer('答案：$\\frac{1}{2}$').answer, '\\frac{1}{2}');
eq('取最后一次（中途与定稿不同）', V.extractAnswer('答案是 12\n后来改口\n> 答案：15').answer, '15');
eq('没有标记取 boxed', V.extractAnswer('所以 \\boxed{25}').answer, '25');
eq('boxed 里嵌分式', V.extractAnswer('\\boxed{\\frac{-1}{2}}').answer, '\\frac{-1}{2}');
eq('boxed 里有大括号', V.extractAnswer('\\boxed{x^{2}+1}').answer, 'x^{2}+1');
eq('什么都没有就是空', V.extractAnswer('这题挺有意思。').answer, '');
eq('空输入不炸', V.extractAnswer('').answer, '');
eq('来源标清楚', V.extractAnswer('> 答案：3').from, 'mark');
eq('负数不被当列表符', V.extractAnswer('> 答案：-25').answer, '-25');

console.log('\n── 2. 两个答案是不是同一个 ──');
ok('25 与 25。', V.sameAnswer('25', '25。'));
ok('分式与小数', V.sameAnswer('\\frac{1}{2}', '0.5'));
ok('科学计数', V.sameAnswer('1.5\\times10^{3}', '1500'));
ok('符号相反不算同', !V.sameAnswer('25', '-25'));
ok('正负号一致才算', V.sameAnswer('-25', '-25'));
ok('空答案不相等', !V.sameAnswer('', '25'));
ok('不同值不相等', !V.sameAnswer('25', '26'));
ok('空格不影响', V.sameAnswer('x > 0', 'x>0'));

console.log('\n── 3. 本地算术审计 ──');
const a1 = V.audit('\\[ -6+3+2=-1,\\quad 2-9+2=-5 \\]');
eq('两条都对', a1.pass, 2);
eq('没有错项', a1.fail, 0);
const a2 = V.audit('\\[ -6+3+2=-2 \\]');
eq('算错能抓到', a2.fail, 1);
ok('错项带原始式子', a2.failures[0].eq.indexOf('-6+3+2') >= 0, a2.failures[0]);
const a3 = V.audit('\\[ |A|=6 \\]');
eq('待求值式不算失败', a3.fail, 0);
ok('记为 skip', a3.skip >= 1, a3);
ok('审计简报写清条数', /共查 \d+ 条/.test(V.auditBrief(a1)), V.auditBrief(a1));
ok('有错时列出错项', /确定算错/.test(V.auditBrief(a2)), V.auditBrief(a2));
ok('一条都没有时也不空着', V.auditBrief({ total: 0 }).length > 5);

console.log('\n── 4. 复核提示词 ──');
const rp = V.reviewPrompt({
  question: 'A 是 3 阶矩阵，特征值 1,2,-3，求 |A*+3A+2E|',
  draft: '> 答案：25',
  audit: a1
});
ok('带上了题目', /特征值 1,2,-3/.test(rp));
ok('带上了待复核的解答', /答案：25/.test(rp));
ok('带上了机器核算结论', /共查 2 条/.test(rp));
ok('要求先独立重算', /先别看解答/.test(rp));
ok('要求只输出 JSON', /只输出一个 JSON/.test(rp));
ok('给了 verdict 三种取值', /correct/.test(rp) && /wrong/.test(rp) && /uncertain/.test(rp));
ok('明确禁止照抄草稿答案', /不许照抄/.test(rp));
ok('说明机器也会错判记号', /machine_false_alarm/.test(rp));
ok('题目为空也不崩', V.reviewPrompt({}).length > 100);

console.log('\n── 5. 重写提示词 ──');
const wp = V.rewritePrompt({
  question: '求 |A*+3A+2E|',
  draft: '错稿内容',
  review: { answer: '25', issues: [{ where: '第3步', what: '特征值算错', fix: '应为 -1,5,-5' }] },
  audit: a2,
  format: '## 结论 / ## 条件 / ## 步骤 / ## 验算 / ## 答案'
});
ok('带上原稿', /错稿内容/.test(wp));
ok('逐条列出复核意见', /第3步/.test(wp) && /特征值算错/.test(wp));
ok('带上机器硬错误', /-6\+3\+2=-2/.test(wp));
ok('带上复核者的答案', /25/.test(wp));
ok('要求从头推、不打补丁', /不要在原稿上打补丁/.test(wp));
ok('强制答案行格式', /答案：<结果>/.test(wp));
ok('带上版式', /## 结论/.test(wp));
ok('不许提"复核"字样', /不要提“复核”|不要提"复核"/.test(wp));
ok('没有 issue 也能用', V.rewritePrompt({ question: 'q', draft: 'd' }).length > 100);

console.log('\n── 6. 解析复核结果 ──');
const r1 = V.parseReview('{"answer":"25","verdict":"correct","issues":[],"checks":[{"name":"代回","pass":true,"detail":"成立"}],"confidence":0.9}');
eq('答案取到', r1.answer, '25');
eq('verdict 正确', r1.verdict, 'correct');
eq('验算条目保留', r1.checks.length, 1);
ok('pass 不被当成失败', r1.checks[0].pass === true);
eq('confidence 夹在 0~1', r1.confidence, 0.9);
const r2 = V.parseReview('```json\n{"answer":"-3","verdict":"wrong","issues":[{"where":"第2步","what":"符号错","fix":"改成 +3"}]}\n```');
eq('带围栏也能解析', r2.verdict, 'wrong');
eq('issue 三段都在', r2.issues[0].where, '第2步');
eq('中文判决「错」', V.parseReview('{"answer":"1","verdict":"错"}').verdict, 'wrong');
eq('中文判决「正确」', V.parseReview('{"answer":"1","verdict":"正确"}').verdict, 'correct');
eq('没给判决就是不确定', V.parseReview('{"answer":"1"}').verdict, 'uncertain');
eq('乱码返回 null', V.parseReview('我觉得还行'), null);
eq('空返回 null', V.parseReview(''), null);
eq('confidence 越界被夹住', V.parseReview('{"answer":"1","confidence":9}').confidence, 1);
eq('假警报被标记', V.parseReview('{"answer":"1","verdict":"correct","issues":[{"what":"机器不认行列式符号","machine_false_alarm":true}]}').issues[0].falseAlarm, true);
ok('issue 缺字段不报错', V.parseReview('{"answer":"1","issues":[{}]}').issues.length === 0);

console.log('\n── 7. 三路证据合并 ──');
const clean = V.audit('\\[ 1+1=2 \\]');
const okReview = V.parseReview('{"answer":"25","verdict":"correct","confidence":0.9}');
eq('本地全过 + 复核说对 = ok', V.merge({ audit: clean, review: okReview, draftAnswer: '25' }).status, 'ok');
eq('答案不同 = bad', V.merge({ audit: clean, review: okReview, draftAnswer: '24' }).status, 'bad');
const wrongReview = V.parseReview('{"answer":"25","verdict":"wrong","issues":[{"where":"第3步","what":"漏了一个特征值"}]}');
eq('复核判错 = bad', V.merge({ audit: clean, review: wrongReview, draftAnswer: '25' }).status, 'bad');
eq('本地算错 = bad（复核说对也没用）', V.merge({ audit: V.audit('\\[ 1+1=3 \\]'), review: okReview, draftAnswer: '25' }).status, 'bad');
eq('没复核 = unsure', V.merge({ audit: clean, review: null, draftAnswer: '25' }).status, 'unsure');
eq('复核说拿不准 = unsure', V.merge({ audit: clean, review: V.parseReview('{"answer":"","verdict":"uncertain"}'), draftAnswer: '25' }).status, 'unsure');
const m = V.merge({ audit: clean, review: okReview, draftAnswer: '25' });
eq('合并后答案取自复核', m.answer, '25');
ok('合并不带假警报条目', V.merge({
  audit: clean,
  review: V.parseReview('{"answer":"25","verdict":"correct","issues":[{"what":"机器不认符号","machine_false_alarm":true}]}'),
  draftAnswer: '25'
}).issues.length === 0);

console.log('\n── 8. 给界面的一句话 ──');
ok('通过时报答案', /复核通过/.test(V.headline({ status: 'ok', answer: '25' })));
ok('答案不一致要说明', /不一致/.test(V.headline({ status: 'bad', answerMismatch: true })));
ok('错误时不硬说通过', !/通过/.test(V.headline({ status: 'bad', answerMismatch: false })));
ok('重写有单独说法', /重写/.test(V.headline({ status: 'fixed' })));
ok('拿不准就说拿不准', /未能/.test(V.headline({ status: 'unsure' })));
eq('空输入返回空串', V.headline(null), '');

console.log('\n── 9. 边界：别把正常推导当错误 ──');
const real = [
  '## 结论',
  '**25**',
  '## 条件',
  '已知 3 阶矩阵 A 的特征值 1, 2, -3',
  '## 步骤',
  '1. 求行列式：\\(|A|=1\\times2\\times(-3)=-6\\)',
  '2. 令 \\(\\lambda=2\\)，则 \\(A^*\\) 的特征值为 \\(-6/2=-3\\)',
  '3. 于是 \\(A^*+3A+2E\\) 的特征值是',
  '\\[ -6+3+2=-1,\\quad -3+6+2=5,\\quad 2-9+2=-5 \\]',
  '## 验算',
  '\\((-1)\\times5\\times(-5)=25\\)',
  '## 答案',
  '> 答案：25'
].join('\n');
const ar = V.audit(real);
eq('真实推导没有误报', ar.fail, 0);
ok('但确实验到了几条', ar.pass >= 4, ar);
eq('答案抽得到', V.extractAnswer(real).answer, '25');
ok('求值型等式不算失败', V.audit('其中 \\\\(|A|=-6\\\\)，\\\\(\\\\lambda_1=1\\\\)').fail === 0);

console.log('\n── 10. 硬错与存疑要分开 ──');
const sh = V.audit('\\[ -6+3+2=-2 \\]');
eq('纯数字算错记硬错', sh.hardFail, 1);
eq('硬错不计入存疑', sh.softFail, 0);
const sf = V.audit('\\[ |A|A^{-1}=-6A^{-1} \\]');
eq('代入式对不上只算存疑', sf.hardFail, 0);
eq('存疑单独计数', sf.softFail, 1);
eq('存疑不判 bad', V.merge({ audit: sf, review: null, draftAnswer: '1' }).status, 'unsure');
eq('硬错一定判 bad', V.merge({ audit: sh, review: null, draftAnswer: '1' }).status, 'bad');
eq('硬错即使复核说对也是 bad', V.merge({ audit: sh, review: V.parseReview('{"answer":"1","verdict":"correct"}'), draftAnswer: '1' }).status, 'bad');
ok('简报把两类分开说', /确定算错/.test(V.auditBrief(V.audit('\\[ 1+1=3 \\]'))));
ok('存疑单独说，不混进硬错', /对不上的代入式/.test(V.auditBrief(V.audit('\\[ |A|A^{-1}=-6A^{-1} \\]'))));
ok('合并结果带硬错计数', V.merge({ audit: sh, review: null, draftAnswer: '1' }).local.hardFail === 1);

console.log('\n── 11. 一份解答只能有一个答案 ──');

const stale = [
  '答案：**-1053**。',
  '',
  '**步骤**',
  '1. \\(|A|=1\\times2\\times(-3)=-6\\)',
  '4. \\(|A^*+3A+2E|=(-1)\\times5\\times(-5)=25\\)',
  '',
  '**易错点**',
  '- \\(A^*\\) 的特征值是 \\(|A|/\\lambda\\)。'
].join('\n');

const u1 = V.unifyAnswer(stale);
ok('开头报错、末尾改口：要动', u1.changed);
eq('以正文最后算出的为准', u1.value, '25');
eq('原值如实报出来', u1.from, '-1053');
ok('标成"改过值"，不假装本来就是这个数', u1.corrected);
eq('最后一行是唯一答案行', u1.text.trim().split('\n').pop(), '> 答案：25');
ok('开头那个数一个字都不留', !/-1053/.test(u1.text), u1.text);
eq('归位后抽答案，抽到的是 25', V.extractAnswer(u1.text).answer, '25');
eq('归位后只剩一条答案行', V.answerLines(u1.text).length, 1);

const good = '**步骤**\n1. \\(1+1=2\\)\n\n## 答案\n> 答案：2';
const u2 = V.unifyAnswer(good);
ok('本来就规规矩矩的，一个字不动', !u2.changed && u2.text === good, u2);

const multi = '（1）答案：3\n（2）答案：5';
const u3 = V.unifyAnswer(multi);
ok('小问各自一行答案：合法，不合并', !u3.changed && u3.multi, u3);
ok('也不判成打架', !V.conflictOf(multi).conflict);

const clash = '答案：-83\n算下来是 25\n> 答案：25';
const u4 = V.unifyAnswer(clash);
ok('同一题给了两个答案：收成一条', u4.changed);
eq('留最后一个', u4.value, '25');
eq('算成打架', V.conflictOf(clash).conflict, true);
eq('两个值都报出来', V.conflictOf(clash).values.join('/'), '-83/25');

const inSec = '## 答案\n> 答案：25\n\n## 易错点\n- \\(A^*\\) 不是 \\(|A|\\lambda\\)';
ok('正规「## 答案」段不搬家', !V.unifyAnswer(inSec).changed);

eq('正文里另说一个答案也算打架',
  V.conflictOf('答案：-83\n所以答案是 25').conflict, true);
eq('反问不算答案主张',
  V.conflictOf('这个答案是不是对的？我不知道').conflict, false);
eq('同一句话说两遍不算打架',
  V.conflictOf('答案：25\n所以答案是 25').conflict, false);

eq('没有答案行时，退到正文末尾那个数', V.extractAnswer('所以 \\(|A|=(-1)\\times5\\times(-5)=25\\)').answer, '25');
eq('\\mathbf{25} 也认', V.tailValue('乘积 \\(=(-1)\\times5\\times(-5)=\\mathbf{25}\\)。').value, '25');
eq('带单位的不敢替换', V.unifyAnswer('答案：25 元\n\n合计 \\(=5\\times5=25\\)').corrected, false);

const vc = V.merge({
  audit: V.audit('\\[ 1+1=2 \\]'),
  review: V.parseReview('{"answer":"25","verdict":"correct","confidence":0.9}'),
  draftAnswer: '25',
  conflict: V.conflictOf(clash)
});
eq('前后打架：复核说对也判 bad', vc.status, 'bad');
eq('点明是"两个答案"', V.headline(vc), '同一份解答里出现了不同答案');
ok('把打架写进 issues 交给重写', /不同的答案：-83 \/ 25/.test(vc.issues[0].what), vc.issues[0]);
ok('重写提示词要求只留一个答案行', /整份只能出现一个答案/.test(V.rewritePrompt({ question: 'q', draft: clash })));
ok('重写提示词要求把旧答案一起改掉', /不要用"修正为"的方式并排摆两个/.test(V.rewritePrompt({ question: 'q', draft: clash })));
ok('复核提示词要求查内部一致性', /两个不同的最终答案/.test(V.reviewPrompt({ question: 'q', draft: good })));

console.log('\n' + '─'.repeat(46));
console.log(fail ? '✗ 复核：' + pass + ' 过 / ' + fail + ' 挂' : '✓ 复核：' + pass + ' 项全部通过');
process.exit(fail ? 1 : 0);

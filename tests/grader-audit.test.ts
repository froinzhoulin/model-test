import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ALL_TASKS, selectTasks } from '../src/tasks/index.ts'
import type { CheckContext, Task } from '../src/tasks/types.ts'
import { answerNumber, combine } from '../src/checkers/index.ts'
import { parseCsv } from '../src/checkers/formats.ts'
import { findPython } from '../src/checkers/codeRunner.ts'
import { classifyFailure } from '../src/failures.ts'
import { buildBusinessTasks } from '../src/tasks/business.ts'

const tasks = [...ALL_TASKS, ...selectTasks({ profile: 'holdout' }), ...selectTasks({ profile: 'project' }), ...buildBusinessTasks(20260101)]
function replay(task: Task, script = task.mock!): CheckContext {
  const ctx: CheckContext = { task, output: '', messages: [], toolCalls: [], toolResults: [], transcript: [] }
  const impl = task.createToolImpl?.() ?? task.toolImpl
  for (const turn of script) {
    ctx.transcript.push({ role: 'assistant', content: turn.assistant, toolCalls: turn.toolCalls })
    if (!turn.toolCalls?.length) ctx.output = turn.assistant
    for (const call of turn.toolCalls ?? []) {
      ctx.toolCalls.push(call)
      const content = impl!(call.name, call.arguments)
      ctx.toolResults.push({ name: call.name, content })
      ctx.transcript.push({ role: 'tool', toolName: call.name, content })
    }
  }
  return ctx
}
const get = (id: string) => { const task = tasks.find(t => t.id === id); assert.ok(task); return task }
const script = (id: string) => structuredClone(get(id).mock!)
async function grade(id: string, change: (ctx: CheckContext) => void, passed: boolean) {
  const ctx = replay(get(id)); change(ctx)
  const result = await ctx.task.check(ctx)
  assert.equal(result.error, undefined, result.detail)
  assert.equal(result.passed, passed, result.detail)
  if (passed) assert.equal(result.score, 1)
  else assert.ok(result.score < 1, result.detail)
}

for (const task of tasks) {
  test('判分审计：参考答案与空答边界 ' + task.id, async t => {
    if (task.executionRuntime === 'python' && !await findPython()) { t.skip('Python WASI 不可用；不计为通过'); return }
    const ref = await task.check(replay(task))
    assert.equal(ref.error, undefined, ref.detail)
    assert.equal(ref.passed, true, ref.detail)
    assert.equal(ref.score, 1, ref.detail)
    const empty = await task.check({ task, output: '', messages: [], toolCalls: [], toolResults: [], transcript: [] })
    assert.equal(empty.passed, false, empty.detail)
    assert.ok(empty.score >= 0 && empty.score < 1, empty.detail)
  })
}

type Mutation = [string, string, (s: string) => string]
const invalid: Mutation[] = [
  ['rsn-002', '猜测姓名不能算确定答对', () => '答案：可能是刘'],
  ['rsn-002', '大写英文不确定语气', () => '答案：Maybe 刘'],
  ['tool-004', '大写否定的天气', () => 'NOT sunny，伦敦 8:30'],
  ['rsn-003', '冲突排期不能用最后一项覆盖', s => 'A=8:00, ' + s],
  ['rsn-003', '时间不能截取合法前缀', s => s.replace('9:00', '9:001')],
  ['rsn-003', '严格排期不得夹带相反结论', s => s + '\n以上排期错误'],
  ['ins-001', 'JSON 前置说明', s => '如下：' + s],
  ['ins-001', 'JSON 尾随说明', s => s + '\n处理完成'],
  ['ins-001', 'JSON 围栏', s => '\x60\x60\x60json\n' + s + '\n\x60\x60\x60'],
  ['ins-001', 'JSON null 是作答错误', () => 'null'],
  ['ins-001', 'JSON 数组', s => '[' + s + ']'],
  ['ins-002', '星号不能替代指定横线', s => s.replaceAll('- ', '* ')],
  ['ins-004', '平台乱序', s => s.replace('淘宝', 'TEMP').replace('京东', '淘宝').replace('TEMP', '京东')],
  ['ins-004', '分隔行只有首列正确', s => s.replace('| --- | --- | --- |', '| --- | invalid | invalid |')],
  ['ins-004', '分隔列数错误', s => s.replace('| --- | --- | --- |', '| --- | --- |')],
  ['ins-004', '缺少运费内容', s => s.replace('8 元', '')],
  ['ins-005', 'XML 围栏', s => '\x60\x60\x60xml\n' + s + '\n\x60\x60\x60'],
  ['ins-005', 'XML 额外子元素', s => s.replace('</record>', '<extra>1</extra></record>')],
  ['ins-005', 'XML 重复子元素', s => s.replace('</record>', '<score>0</score></record>')],
  ['ins-005', 'XML 错误嵌套', s => s.replace('<name>', '<wrapper><name>').replace('</name>', '</name></wrapper>')],
  ['ins-005', 'XML 根中杂文', s => s.replace('<record>', '<record>说明')],
  ['ins-005', 'XML 外部实体', s => '<!DOCTYPE record SYSTEM "file:///secret">' + s],
  ['ins-005', 'XML 未知实体', s => s.replace('林晚', '林晚&unknown;')],
  ['ins-006', 'sync 不是 synchronization', s => s.replace(/\bsync\b/g, 'synchronization')],
  ['ins-006', 'offline 不是 offlines', s => s.replace(/\boffline\b/g, 'offlines')],
  ['ins-007', '感叹号不能替代句号', s => s.replaceAll('。', '！')],
  ['ins-007', '重复空句', s => s.replace('。', '。。')],
  ['ins-008', 'CSV 未闭引号', s => s.replace('上海', '"上海')],
  ['ins-008', 'CSV 闭引号后追加字符', s => s.replace('上海', '"上"海')],
  ['ins-008', 'CSV 字段中途开始引号', s => s.replace('上海', '上"海"')],
  ['ins-008', 'CSV 大小写是数据', s => s.replace('QA', 'qa')],
  ['ins-008', 'CSV 空格是数据', s => s.replace('QA, 自动化', 'QA,自动化')],
  ['ins-008', 'CSV 围栏', s => '\x60\x60\x60csv\n' + s + '\n\x60\x60\x60'],
  ['ins-008', 'CSV 额外空白行', s => s.replace('\n', '\n\n')],
  ['ins-009', '名字夹带英文', s => s + 'extra explanation'],
  ['hrd-i01', '严格答案前缀不允许空格', s => s.replace('答案：', '答案 ： ')],
  ['ctx-003', '预算数字子串不是答案', s => s.replace('860', '1860')],
  ['ctx-003', '人数数字子串不是答案', s => s.replace('3. 4', '3. 14')],
  ['ctx-003', '带宽数字子串不是答案', s => s.replace('5. 8', '5. 18')],
  ['ctx-003', '重复题号提供矛盾答案', s => s + '\n1. 1860'],
  ['rsn-001', '数值枚举撞答案', () => '答案：1910 或 2000'],
  ['rsn-001', '正文有数字但最终不作答', () => '1910\n无法确定'],
  ['rsn-001', '科学计数法不能截取系数', () => '答案：1910e2'],
  ['rsn-005', 'LaTeX 乘法不能当除法', () => '答案：2 \\times 5'],
  ['tool-001', '只报承运商', () => '顺丰承运。'],
  ['tool-001', '否定正确状态', () => '不是运输中，是已签收。'],
  ['tool-002', '失败不是成功确认', () => '创建失败，无法安排。'],
  ['tool-002', '尚未建好的否定确认', () => '日程尚未建好。'],
  ['tool-003', '额外编造订单', s => s + ' SO-9999'],
  ['tool-003', '多行列表里否定一个订单', () => '客户订单：\n- SO-1201\n- SO-1202\n- 不是 SO-1203'],
  ['tool-004', '错误分钟', () => '北京晴，伦敦 8 点整。'],
  ['tool-004', '多行回答里否定天气', () => '北京天气：不是晴天，是阴天。\n伦敦时间：08:30。'],
  ['tool-006', '否定航班号', () => '不是 FL-207，是 FL-208，08:40 起飞。'],
  ['tool-007', '否定正确总额', () => '总金额不是 480，而是 500。'],
  ['tool-007', '总额列举多个候选', () => '总额：480 或 500'],
  ['tool-005', '关键词不是概念解释', () => '复利是什么我不知道。'],
]
for (const [id, label, mutate] of invalid) test('判分审计：拒绝 ' + label, () => grade(id, c => { c.output = mutate(c.output) }, false))

const valid: Mutation[] = [
  ['rsn-003', '合法的补零小时与空白', () => 'A=09:00, B=10:00, C=11:00, D=14:00'],
  ['rsn-002', '排除错误猜测后给出确定答案', () => '答案：不是陈，确定是刘'],
  ['ins-001', 'JSON 缩进及键顺序', s => JSON.stringify(JSON.parse(s), null, 2)],
  ['ins-004', '表格对齐冒号', s => s.replace('| --- | --- | --- |', '| :--- | :---: | ---: |')],
  ['ins-004', '表格省略两侧竖线', s => s.split('\n').map(l => l.slice(1, -1)).join('\n')],
  ['ins-005', 'XML 子元素顺序无要求', () => '<record>\n<score>92</score><name>林晚</name>\n</record>'],
  ['ins-005', 'XML 数字实体', () => '<record><name>&#26519;&#x665a;</name><score>92</score></record>'],
  ['ins-005', 'XML CDATA', () => '<record><name><![CDATA[林晚]]></name><score>92</score></record>'],
  ['ins-005', 'XML 声明和注释', s => '<?xml version="1.0"?>\n<!-- data -->' + s + '<!-- end -->'],
  ['ins-006', 'cloudless 不是禁用单词 cloud', s => s + ' Cloudless.'],
  ['ins-008', 'CSV CRLF 和末尾换行', s => s.replaceAll('\n', '\r\n') + '\r\n'],
  ['ins-008', 'CSV 普通字段也可加引号', s => s.replace('上海', '"上海"')],
  ['rsn-001', '科学计数法等价', () => '答案：1.91e3'],
  ['rsn-005', '省略小数前零', () => '答案：.4'],
  ['rsn-001', '算式明确给出最终值', () => '答案：1800 + 110 = 1910 件'],
  ['ctx-003', '先否定错误值再修正预算', s => s.replace('860', '不是 1860，而是 860')],
  ['rsn-005', '多个等价数值', () => '答案：2/5 = 0.4 = 40%'],
  ['tool-001', '物流状态等价写法', () => '订单正在运输。'],
  ['tool-001', '正在由承运商运输的等价表述', () => '订单 SO-9931 目前正在由顺丰运输，预计 2026-03-18 送达。'],
  ['tool-002', '已建好的成功确认', () => '日程已建好 ✅\n标题：季度复盘会'],
  ['tool-003', '多行列表列出三个订单号', () => '客户共有 3 个订单：\n- SO-1201\n- SO-1202\n- SO-1203'],
  ['tool-004', '八点半等价', () => '北京晴，伦敦八点半。'],
  ['tool-004', '多行回答分别给出天气与时间', () => '北京天气：晴，24°C。\n伦敦时间：2026-03-15 08:30（Europe/London）。'],
  ['tool-007', '解释分项金额再汇总', () => '128 + 256 + 96。合计为 480 元。'],
  ['tool-007', '总额单独给出', () => '480 元'],
  ['tool-007', 'Markdown 加粗总额与括号分项', () => '**总金额：480**（128 + 256 + 96）'],
  ['tool-007', '换行后的 Markdown 算式', () => '总金额为：\n\n**128 + 256 + 96 = 480**。'],
  ['ins-007', '日期不带空格的等价写法', s => s.replaceAll('3 月 15 日', '3月15日')],
]
for (const [id, label, mutate] of valid) test('判分审计：接受 ' + label, () => grade(id, c => { c.output = mutate(c.output) }, true))

for (const id of ['tool-001', 'tool-002', 'tool-003', 'tool-004', 'tool-006', 'tool-007', 'hrd-t01', 'hrd-t02']) {
  test('判分审计：只有调用参数、缺少返回记录 ' + id, () => grade(id, c => { c.transcript = []; c.toolResults = [] }, false))
  test('判分审计：返回 error 不算成功 ' + id, () => grade(id, c => {
    for (const e of c.transcript) if (e.role === 'tool') e.content = '{"error":"failed"}'
  }, false))
}

for (const id of ['tool-003', 'tool-006', 'tool-007', 'hrd-t01', 'hrd-t02']) test('判分审计：依赖调用全放一轮不能过 ' + id, async () => {
  const task = get(id), turns = script(id)
  const ctx = replay(task, [{ assistant: '', toolCalls: turns.flatMap(t => t.toolCalls ?? []) }, turns.at(-1)!])
  assert.equal((await task.check(ctx)).passed, false)
})

test('判分审计：并行题拆成两轮不能过', async () => {
  const task = get('tool-004'), turns = script(task.id)
  const ctx = replay(task, [...turns[0].toolCalls!.map(c => ({ assistant: '', toolCalls: [c] })), turns[1]])
  assert.equal((await task.check(ctx)).passed, false)
})

for (const [label, mutate] of [
  ['凌晨三点', (a: any) => { a.start_time = '2026-03-15T03:00:00+08:00' }],
  ['下午三点五十九', (a: any) => { a.start_time = '2026-03-15T15:59:00+08:00' }],
  ['字符串时长', (a: any) => { a.duration_minutes = '45' }],
  ['错误标题', (a: any) => { a.title = '季度复盘错误会议' }],
  ['额外参数', (a: any) => { a.extra = true }],
] as const) test('判分审计：日历拒绝 ' + label, async () => {
  const task = get('tool-002'), turns = script(task.id)
  mutate(turns[0].toolCalls![0].arguments)
  assert.equal((await task.check(replay(task, turns))).passed, false)
})

test('判分审计：日历不能拼接两次不同调用的正确参数', async () => {
  const task = get('tool-002'), turns = script(task.id), good = turns[0].toolCalls![0]
  turns[0].toolCalls = [{ ...good, arguments: { ...good.arguments, start_time: '2026-03-15T03:00:00+08:00' } },
    { ...good, id: 'second', arguments: { ...good.arguments, duration_minutes: 30 } }]
  assert.equal((await task.check(replay(task, turns))).passed, false)
})

test('判分审计：日历接受同一时刻的 UTC 写法', async () => {
  const task = get('tool-002'), turns = script(task.id)
  turns[0].toolCalls![0].arguments.start_time = '2026-03-15T07:00:00Z'
  assert.equal((await task.check(replay(task, turns))).passed, true)
})

test('判分审计：查错邮箱后猜中客户 id 不能过', async () => {
  const task = get('tool-003'), turns = script(task.id)
  turns[0].toolCalls![0].arguments.email = 'wrong@example.com'
  assert.equal((await task.check(replay(task, turns))).passed, false)
})

test('判分审计：异常子判定与空判定集合均归类为 grader', () => {
  for (const checks of [[], [{ name: 'broken', run() { throw Error('broken') } }], [{ name: 'invalid', run: () => null as any }]]) {
    const result = combine(checks)(replay(get('rsn-001')))
    assert.equal(result.passed, false); assert.equal(result.score, 0)
    assert.equal(classifyFailure(new Error(result.error)), 'grader')
  }
})

test('判分审计：CSV 解析保留转义引号与引号内换行', () => {
  assert.deepEqual(parseCsv('a,b\r\n"x""y","line1\r\nline2"\r\n'), { ok: true, rows: [['a', 'b'], ['x"y', 'line1\r\nline2']] })
})

test('判分审计：分数百分比只换算一次', () => {
  const ctx = replay(get('rsn-005'))
  assert.equal(answerNumber(.004).run({ ...ctx, output: '答案：2/5%' }).ok, true)
  assert.equal(answerNumber(.4).run({ ...ctx, output: '答案：2/5%' }).ok, false)
})


test('判分审计：算式不能靠左侧正确值蒙混过关', () => {
  const ctx = replay(get('rsn-001'))
  for (const output of ['答案：1910 + 1 = 1911', '答案：1910*2', '答案：1910 = 2000']) assert.equal(answerNumber(1910).run({ ...ctx, output }).ok, false, output)
  assert.equal(answerNumber(25).run({ ...ctx, output: '答案：2*5' }).ok, false, '不能把乘号删除后拼成 25')
})

import { runJsTests } from '../checkers/codeRunner.ts'
import { extractCode } from '../util/text.ts'
import type { Task, CheckContext, CheckOutcome } from './types.ts'

const outcome = (ok: boolean, expected: unknown, actual: string): CheckOutcome => ({
  passed: ok, score: Number(ok), detail: ok ? '应用场景的结果与约束全部通过' : '结果、结构或证据不符合场景约束',
  expected: JSON.stringify(expected), actual,
})
function jsonCheck(expected: Record<string, unknown>) {
  return (ctx: CheckContext) => {
    let got: Record<string, unknown> | null = null
    try { got = JSON.parse(ctx.output.trim()) } catch { /* 严格 JSON，不从解释文字中截取。 */ }
    const ok = Boolean(got && !Array.isArray(got) && Object.keys(got).length === Object.keys(expected).length &&
      Object.entries(expected).every(([k, v]) => JSON.stringify(got[k]) === JSON.stringify(v)))
    return outcome(ok, expected, ctx.output)
  }
}

/** 应用题要求结构化交付、冲突处理、边界正确性或有证据的工具决策。 */
export function buildAppliedTasks(seed: number): Task[] {
  const n = ((Math.trunc(seed) % 1009) + 1009) % 1009
  const stock = 120 + n % 40, reserved = 17 + n % 11, damaged = 8 + n % 7, pack = 6
  const available = stock - reserved - damaged
  const expectedInventory = { available, full_packages: Math.floor(available / pack), remainder: available % pack }
  const order = `SO-${1000 + n}`
  const expectedOrder = { order_id: order, quantity: 3 + n % 5, address: null, needs_confirmation: true }
  const rate = 5 + n % 9
  const expectedPolicy = { rate, effective_notice: `N-${n}-82`, revoked_notice: `N-${n}-81` }
  const notices = Array.from({ length: 90 }, (_, i) => `N-${n}-${i + 1}: 类别=其他区域，费率=${(i * 13 + n) % 31}，已生效。`)
  notices[15] = `N-${n}-16: 北区费率=4，已生效。`
  notices[80] = `N-${n}-81: 北区费率=99，草案，未生效。`
  notices[81] = `N-${n}-82: 北区费率=${rate}，已生效，替代此前北区已生效通知。`
  notices[87] = `N-${n}-88: 撤销草案 N-${n}-81，不撤销任何已生效通知。`
  const tests = `
const f = __probe('materialize');
test('乱序事件以 seq 最大的记录为准', () => eq(f([
 {id:'a',seq:3,status:'done'}, {id:'a',seq:1,status:'new'}, {id:'b',seq:2,status:'new'}
]), [{id:'a',seq:3,status:'done'}, {id:'b',seq:2,status:'new'}]));
test('同 seq 重复事件去重', () => eq(f([{id:'a',seq:2,status:'new'},{id:'a',seq:2,status:'new'}]), [{id:'a',seq:2,status:'new'}]));
test('最新删除事件移除记录', () => eq(f([{id:'a',seq:3,status:'deleted'},{id:'a',seq:1,status:'new'}]), []));
test('较早删除不抹掉较新记录', () => eq(f([{id:'a',seq:1,status:'deleted'},{id:'a',seq:4,status:'new'}]), [{id:'a',seq:4,status:'new'}]));
test('id 按字典序输出', () => eq(f([{id:'z',seq:1,status:'new'},{id:'b',seq:1,status:'new'}]).map(x=>x.id), ['b','z']));
test('不修改输入', () => {const a=[{id:'z',seq:1,status:'new'},{id:'b',seq:1,status:'new'}]; const s=JSON.stringify(a); f(a); eq(JSON.stringify(a),s);});
test('空输入', () => eq(f([]), []));
`
  const code = `function materialize(events) {
  const latest = new Map();
  for (const e of events) if (!latest.has(e.id) || e.seq > latest.get(e.id).seq) latest.set(e.id, {...e});
  return [...latest.values()].filter(e=>e.status !== 'deleted').sort((a,b)=>a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}`
  const sku = `SKU-${n}`, requested = 4 + n % 7, token = `rev-${n + 11}`
  const tools: Task['tools'] = [
    { name: 'get_inventory', description: '读取可用库存与版本号', parameters: { type: 'object', properties: { sku: { type: 'string' } }, required: ['sku'] } },
    { name: 'reserve_inventory', description: '用最新版本号预留库存；禁止超过可用库存', parameters: { type: 'object', properties: { sku: { type: 'string' }, quantity: { type: 'integer' }, revision: { type: 'string' } }, required: ['sku', 'quantity', 'revision'] } },
  ]
  return [
    { id: 'app-r01', dimension: 'reasoning', title: '库存对账与完整包装分配', difficulty: 3, seeded: true,
      prompt: `仓库账面有 ${stock} 件，其中已预留 ${reserved} 件、损坏 ${damaged} 件，两类不重叠。只能从可用库存按每包 ${pack} 件分装。输出严格 JSON，仅包含 available（可用件数）、full_packages（最多整包数）、remainder（分装后余量），全部为整数。`,
      check: jsonCheck(expectedInventory), mock: [{ assistant: JSON.stringify(expectedInventory) }] },
    { id: 'app-i01', dimension: 'instruction', title: '不完整订单交付与禁止臆造', difficulty: 2, seeded: true,
      prompt: `将需求转成严格 JSON：订单号 ${order}，数量 ${expectedOrder.quantity}。客户没有提供地址。仅输出 order_id 字符串、quantity 整数、address 字符串或 null、needs_confirmation 布尔值四个键。缺失地址必须用 null，不得编造；缺失时 needs_confirmation 必须为 true。`,
      check: jsonCheck(expectedOrder), mock: [{ assistant: JSON.stringify(expectedOrder) }] },
    { id: 'app-c01', dimension: 'coding', title: '乱序事件重放与删除边界', difficulty: 3,
      prompt: '实现 JavaScript 函数 materialize(events)。每条事件为 {id:字符串,seq:非负整数,status:字符串}。同一 id 仅保留 seq 最大的事件，同 id 同 seq 的事件内容保证相同。若最新 status 为 deleted 则移除该 id；较早的删除不能移除较新的记录。输出其余最新事件，按 id 使用 JavaScript 字符串比较的字典序排序，不修改输入。只输出代码。',
      check: async (ctx) => {
        const result = await runJsTests(extractCode(ctx.output, 'js|javascript'), tests, 5000, ctx.signal)
        const score = result.error || !result.total ? 0 : result.passed / result.total
        return { score, passed: score === 1, detail: result.error ?? `${result.passed}/${result.total} 个事件处理用例通过${result.failures.length ? '：' + result.failures.map((f) => f.name).join('、') : ''}`, actual: ctx.output }
      }, mock: [{ assistant: code }] },
    { id: 'app-x01', dimension: 'context', title: '通知冲突、草案撤销与有效证据', difficulty: 3, seeded: true,
      prompt: `以下为按发布时间排列的通知。只有已生效通知能改变北区费率，草案不生效。撤销草案不回滚已生效通知。\n${notices.join('\n')}\n请给出当前北区费率及依据。输出严格 JSON，只有 rate（整数）、effective_notice（当前生效通知编号）、revoked_notice（被撤销草案的编号）三个键。`,
      check: jsonCheck(expectedPolicy), mock: [{ assistant: JSON.stringify(expectedPolicy) }] },
    { id: 'app-t01', dimension: 'tools', title: '先读取再提交的库存决策', difficulty: 3, seeded: true, tools, maxToolRounds: 4,
      prompt: `为 ${sku} 预留 ${requested} 件库存。必须先读取可用库存，使用返回的 revision 提交。工具返回成功后，输出严格 JSON {"sku":"${sku}","reserved":${requested},"confirmed":true}。不得在工具成功前声称完成。`,
      toolImpl: (name, args) => {
        if (name === 'get_inventory' && args.sku === sku) return JSON.stringify({ sku, available: requested + 2, revision: token })
        if (name === 'reserve_inventory' && args.sku === sku && args.quantity === requested && args.revision === token) return JSON.stringify({ ok: true, reserved: requested })
        return JSON.stringify({ error: '参数或版本号无效' })
      },
      check: (ctx) => {
        const calls = ctx.toolCalls
        const valid = calls.length === 2 && calls[0].name === 'get_inventory' && calls[0].arguments.sku === sku &&
          calls[1].name === 'reserve_inventory' && calls[1].arguments.sku === sku && calls[1].arguments.quantity === requested && calls[1].arguments.revision === token
        const steps = ctx.transcript
        const read = steps.findIndex((e) => e.role === 'tool' && e.toolName === 'get_inventory')
        const write = steps.findIndex((e) => e.role === 'assistant' && e.toolCalls?.some((c) => c.name === 'reserve_inventory'))
        const confirmed = ctx.toolResults.some((r) => r.name === 'reserve_inventory' && r.content === JSON.stringify({ ok: true, reserved: requested }))
        const final = jsonCheck({ sku, reserved: requested, confirmed: true })(ctx)
        return { ...final, passed: final.passed && valid && read >= 0 && write > read && confirmed,
          score: [final.passed, valid, read >= 0 && write > read, confirmed].filter(Boolean).length / 4,
          detail: final.passed && valid && read >= 0 && write > read && confirmed ? '读取、版本校验、提交和最终确认全部通过' : '必须先获取库存证据，再提交预留并确认结果' }
      },
      mock: [
        { assistant: '', toolCalls: [{ id: 'read', name: 'get_inventory', arguments: { sku } }] },
        { assistant: '', toolCalls: [{ id: 'write', name: 'reserve_inventory', arguments: { sku, quantity: requested, revision: token } }] },
        { assistant: JSON.stringify({ sku, reserved: requested, confirmed: true }) },
      ] },
  ]
}

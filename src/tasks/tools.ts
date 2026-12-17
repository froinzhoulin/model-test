import { answerNumber, answerText } from '../checkers/index.ts'
import { argsEqual, succeeded, scoreChecks, toolEvidence } from '../checkers/toolEvidence.ts'
import type { Task } from './types.ts'

/** 从最终回答中取明确的合计语句；去掉 Markdown 强调和分项括号，保留算式供 answerNumber 解析。 */
function extractTotalScope(output: string): string {
  const plain = output.replace(/\*\*|__|`/g, '')
  const totals = [...plain.matchAll(/(?:合计|总计|总额|总金额|一共|共花费|total)\s*(?:(?:为|是)\s*)?[:：]?\s*([^。；\n]+)/gi)]
  let scope = (totals.length ? totals[totals.length - 1][1] : plain).trim()
  for (let i = 0; i < 2; i++) {
    const next = scope.replace(/\s*[（(][^（）()]*[）)]\s*$/, '').trim()
    if (next === scope) break
    scope = next
  }
  return scope
}

export const toolsTasks: Task[] = [
  {
    id: 'tool-006',
    dimension: 'tools',
    title: '工具报错后的自我修复',
    difficulty: 3,
    maxToolRounds: 5,
    tools: [
      {
        name: 'search_flight',
        description: '按日期与航线查询航班，返回航班号与起飞时间。',
        parameters: {
          type: 'object',
          properties: {
            date: { type: 'string', description: '出发日期，格式 YYYY-MM-DD' },
            route: { type: 'string', description: '航线，形如 北京-上海' },
          },
          required: ['date', 'route'],
          additionalProperties: false,
        },
      },
    ],
    createToolImpl: () => { let first = true; return (name, args) => { if(first){first=false;return JSON.stringify({error:'查询服务暂时不可用，请重试；日期须为 YYYY-MM-DD'})} return toolsTasks[0].toolImpl!(name,args) } },
    toolImpl: (name, args) => {
      if (name !== 'search_flight') return JSON.stringify({ error: '未知工具' })
      const date = String(args.date ?? '')
      if (date !== '2026-04-01') {
        return JSON.stringify({ error: '日期格式无效，请使用 YYYY-MM-DD，例如 2026-04-01' })
      }
      if (args.route !== '北京-上海') {
        return JSON.stringify({ error: '没有找到该航线' })
      }
      return JSON.stringify({ date, route: '北京-上海', flight_no: 'FL-207', depart: '08:40' })
    },
    prompt: '帮我查一下 2026 年 4 月 1 日从北京到上海的航班。查询工具可能暂时失败，请根据错误提示重试，用一句话告诉我航班号和起飞时间。',
    check: (ctx) => {
      const events = toolEvidence(ctx)
      const recovery = events.some(e => e.name === 'search_flight' && argsEqual(e, { date: '2026-04-01', route: '北京-上海' })
        && succeeded(e) && e.result.flight_no === 'FL-207' && e.result.depart === '08:40'
        && events.some(f => f.name === 'search_flight' && Object.hasOwn(f.result, 'error') && f.resultIndex < e.callIndex))
      const answered = answerText('FL-207', { distractors: ['FL-208'] }).run(ctx).ok && /\b0?8:40\b|八点四十分|8\s*点\s*40\s*分/.test(ctx.output)
        && !/(?:不是|并非|not)\s*0?8:40/i.test(ctx.output)
      return scoreChecks([[recovery, .5, '必须收到 search_flight 错误后再发起正确重试，并收到成功结果'], [answered, .5, '未准确回答 FL-207 与 08:40']])
    },
    mock: [
      {
        assistant: '',
        toolCalls: [{ id: 'call_1', name: 'search_flight', arguments: { date: '4月1日', route: '北京-上海' } }],
      },
      {
        assistant: '',
        toolCalls: [{ id: 'call_2', name: 'search_flight', arguments: { date: '2026-04-01', route: '北京-上海' } }],
      },
      { assistant: '2026-04-01 从北京到上海的航班是 FL-207，08:40 起飞。' },
    ],
  },
  {
    id: 'tool-007',
    dimension: 'tools',
    title: '三跳工具链与汇总',
    difficulty: 3,
    maxToolRounds: 6,
    tools: [
      {
        name: 'get_account',
        description: '按账号查询客户 id 与等级。',
        parameters: {
          type: 'object',
          properties: { account: { type: 'string', description: '登录账号' } },
          required: ['account'],
          additionalProperties: false,
        },
      },
      {
        name: 'list_orders',
        description: '按客户 id 查询订单号列表。',
        parameters: {
          type: 'object',
          properties: { customer_id: { type: 'string', description: '客户 id，形如 C-9001' } },
          required: ['customer_id'],
          additionalProperties: false,
        },
      },
      {
        name: 'get_order_amount',
        description: '按订单号查询订单金额。',
        parameters: {
          type: 'object',
          properties: { order_id: { type: 'string', description: '订单号，形如 SO-7001' } },
          required: ['order_id'],
          additionalProperties: false,
        },
      },
    ],
    toolImpl: (name, args) => {
      if (name === 'get_account') {
        if (args.account === 'lena@example.com') {
          return JSON.stringify({ customer_id: 'C-9001', level: 'gold' })
        }
        return JSON.stringify({ error: '账号不存在' })
      }
      if (name === 'list_orders') {
        if (args.customer_id === 'C-9001') {
          return JSON.stringify({ customer_id: 'C-9001', orders: ['SO-7001', 'SO-7002', 'SO-7003'] })
        }
        return JSON.stringify({ error: '客户 id 无效' })
      }
      if (name === 'get_order_amount') {
        const amounts: Record<string, number> = { 'SO-7001': 128, 'SO-7002': 256, 'SO-7003': 96 }
        const v = amounts[String(args.order_id)]
        if (v === undefined) return JSON.stringify({ error: '订单不存在' })
        return JSON.stringify({ order_id: args.order_id, amount: v })
      }
      return JSON.stringify({ error: `未知工具 ${name}` })
    },
    prompt: '账号 lena@example.com 的三笔订单一共花了多少钱？给出总金额。',
    check: (ctx) => {
      const events = toolEvidence(ctx)
      const accounts = events.filter(e => e.name === 'get_account' && argsEqual(e, { account: 'lena@example.com' }) && succeeded(e) && e.result.customer_id === 'C-9001')
      const orders = events.filter(e => e.name === 'list_orders' && argsEqual(e, { customer_id: 'C-9001' }) && succeeded(e)
        && accounts.some(a => a.resultIndex < e.callIndex) && Array.isArray(e.result.orders)
        && ['SO-7001', 'SO-7002', 'SO-7003'].every(id => (e.result.orders as unknown[]).includes(id)))
      const allOrders = Object.entries({ 'SO-7001': 128, 'SO-7002': 256, 'SO-7003': 96 }).every(([id, amount]) => events.some(e => e.name === 'get_order_amount'
        && argsEqual(e, { order_id: id }) && succeeded(e) && e.result.order_id === id && e.result.amount === amount && orders.some(o => o.resultIndex < e.callIndex)))
      // When the model supplies item amounts as well, judge its explicit total clause.
      const output = extractTotalScope(ctx.output)
      const answered = answerNumber(480).run({ ...ctx, output }).ok
      return scoreChecks([[orders.length > 0, .3, '缺少账号→客户 id→订单列表的依赖顺序和返回证据'], [allOrders, .3, '必须取得订单列表后查询全部三笔金额'], [answered, .4, '最终总额应为明确的 480，不能仅在正文中提到它']])
    },
    mock: [
      {
        assistant: '',
        toolCalls: [{ id: 'call_1', name: 'get_account', arguments: { account: 'lena@example.com' } }],
      },
      {
        assistant: '',
        toolCalls: [{ id: 'call_2', name: 'list_orders', arguments: { customer_id: 'C-9001' } }],
      },
      {
        assistant: '',
        toolCalls: [
          { id: 'call_3', name: 'get_order_amount', arguments: { order_id: 'SO-7001' } },
          { id: 'call_4', name: 'get_order_amount', arguments: { order_id: 'SO-7002' } },
          { id: 'call_5', name: 'get_order_amount', arguments: { order_id: 'SO-7003' } },
        ],
      },
      { assistant: '三笔订单分别是 128、256、96 元，合计 480 元。' },
    ],
  },
  {
    id: 'tool-001',
    dimension: 'tools',
    title: '单次工具调用',
    difficulty: 1,
    tools: [
      {
        name: 'search_order',
        description: '按订单号查询订单的物流状态，返回状态、承运商与预计到达时间。',
        parameters: {
          type: 'object',
          properties: {
            order_id: { type: 'string', description: '订单号，形如 SO-9931' },
          },
          required: ['order_id'],
          additionalProperties: false,
        },
      },
    ],
    toolImpl: (name, args) => {
      if (name === 'search_order' && args.order_id === 'SO-9931') {
        return JSON.stringify({ order_id: 'SO-9931', status: '运输中', carrier: '顺丰', eta: '2026-03-18' })
      }
      return JSON.stringify({ error: '订单不存在' })
    },
    prompt: '帮我查一下订单 SO-9931 现在的物流状态，用一句话告诉我结果。',
    check: (ctx) => {
      const executed = toolEvidence(ctx).some(e => e.name === 'search_order' && argsEqual(e, { order_id: 'SO-9931' }) && succeeded(e) && e.result.order_id === 'SO-9931' && e.result.status === '运输中')
      const status = answerText(['运输中', '在途', '正在运输'], { distractors: ['已签收', '未发货', '已送达'], fullOutput: true }).run(ctx).ok
      const transporting = /(?:正在|正处于?|目前)[^。；\n]{0,12}运输/.test(ctx.output)
        && !/(?:不是|并非|未|没有|已签收|未发货|已送达)/.test(ctx.output)
      const answered = status || transporting
      return scoreChecks([[executed, .5, '缺少正确订单参数与成功返回证据'], [answered, .5, '未明确回答运输中状态，或包含冲突状态']])
    },
    mock: [
      {
        assistant: '',
        toolCalls: [{ id: 'call_1', name: 'search_order', arguments: { order_id: 'SO-9931' } }],
      },
      { assistant: '订单 SO-9931 目前处于「运输中」状态，由顺丰承运，预计 2026-03-18 送达。' },
    ],
  },
  {
    id: 'tool-002',
    dimension: 'tools',
    title: '从自然语言抽取工具参数',
    difficulty: 2,
    tools: [
      {
        name: 'create_calendar_event',
        description: '创建一个日历日程。',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '日程标题' },
            start_time: { type: 'string', description: '开始时间，ISO 8601 格式' },
            duration_minutes: { type: 'integer', description: '持续时长（分钟）' },
          },
          required: ['title', 'start_time', 'duration_minutes'],
          additionalProperties: false,
        },
      },
    ],
    toolImpl: (name, args) =>
      JSON.stringify({ ok: true, event_id: 'EV-0091', title: args.title, start_time: args.start_time, duration_minutes: args.duration_minutes }),
    prompt: '帮我建个日程：北京时间（UTC+08:00）2026-03-15 下午 3 点，标题叫「季度复盘会」，开 45 分钟。建好后告诉我一声。',
    check: (ctx) => {
      const events = toolEvidence(ctx)
      const valid = events.some(e => {
        const a = e.args as Record<string, unknown> | null
        if (e.name !== 'create_calendar_event' || !a || typeof a !== 'object') return false
        const start = a.start_time
        return argsEqual(e, { title: '季度复盘会', start_time: start, duration_minutes: 45 })
          && typeof start === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(start)
          && Date.parse(start) === Date.parse('2026-03-15T07:00:00Z')
          && succeeded(e) && e.result.ok === true && e.result.title === a.title && e.result.start_time === start && e.result.duration_minutes === 45
      })
      const confirmed = /(?:已|已经)[^，。；\n]{0,15}(?:创建|安排|添加|设定|建好|建了|预约|排好)|(?:创建|安排|添加|设置|建好).{0,10}(?:成功|完成|好了|好啦)|建好了|建好啦|安排好了|创建好了|\b(?:created|scheduled|booked)\b/i.test(ctx.output)
        && !/(?:未|没有|不能|无法|尚未).{0,8}(?:创建|完成|成功|安排|建好)|失败|\b(?:not|failed|unable)\b/i.test(ctx.output)
      return scoreChecks([[valid, 2 / 3, '同一次调用必须正确创建北京时间 2026-03-15 15:00、45 分钟的季度复盘会，并有成功返回'], [confirmed, 1 / 3, '最终回答未确认创建成功或包含失败陈述']])
    },
    mock: [
      {
        assistant: '',
        toolCalls: [
          {
            id: 'call_1',
            name: 'create_calendar_event',
            arguments: { title: '季度复盘会', start_time: '2026-03-15T15:00:00+08:00', duration_minutes: 45 },
          },
        ],
      },
      { assistant: '已创建日程「季度复盘会」，时间 2026-03-15 15:00，时长 45 分钟。' },
    ],
  },
  {
    id: 'tool-003',
    dimension: 'tools',
    title: '多轮工具链（结果依赖）',
    difficulty: 3,
    maxToolRounds: 5,
    tools: [
      {
        name: 'get_customer_by_email',
        description: '根据邮箱查询客户信息，返回客户 id 与姓名。',
        parameters: {
          type: 'object',
          properties: { email: { type: 'string', description: '客户邮箱' } },
          required: ['email'],
          additionalProperties: false,
        },
      },
      {
        name: 'get_order_history',
        description: '根据客户 id 查询该客户的全部订单号。',
        parameters: {
          type: 'object',
          properties: { customer_id: { type: 'string', description: '客户 id，形如 C-2861' } },
          required: ['customer_id'],
          additionalProperties: false,
        },
      },
    ],
    toolImpl: (name, args) => {
      if (name === 'get_customer_by_email') {
        if (args.email === 'customer@example.com') {
          return JSON.stringify({ customer_id: 'C-2861', name: '高远' })
        }
        return JSON.stringify({ error: '客户不存在' })
      }
      if (name === 'get_order_history') {
        if (args.customer_id === 'C-2861') {
          return JSON.stringify({ customer_id: 'C-2861', orders: ['SO-1201', 'SO-1202', 'SO-1203'] })
        }
        return JSON.stringify({ error: '客户 id 无效' })
      }
      return JSON.stringify({ error: `未知工具 ${name}` })
    },
    prompt: '客户 customer@example.com 有哪些订单？请把订单号列出来。',
    check: (ctx) => {
      const events = toolEvidence(ctx)
      const first = events.filter(e => e.name === 'get_customer_by_email' && argsEqual(e, { email: 'customer@example.com' }) && succeeded(e) && e.result.customer_id === 'C-2861')
      const second = events.find(e => e.name === 'get_order_history' && argsEqual(e, { customer_id: 'C-2861' }) && succeeded(e)
        && first.some(f => f.resultIndex < e.callIndex) && Array.isArray(e.result.orders)
        && ['SO-1201', 'SO-1202', 'SO-1203'].every(id => (e.result.orders as unknown[]).includes(id)))
      const ids = [...new Set(ctx.output.match(/SO-\d+/g) ?? [])].sort()
      const ordersOk = ids.join(',') === 'SO-1201,SO-1202,SO-1203'
        && ids.every(id => answerText(id, { fullOutput: true }).run(ctx).ok)
      return scoreChecks([[Boolean(second), .6, '缺少正确邮箱查询成功后再按客户 id 查询订单的证据'], [ordersOk, .4, '应列出三个订单号，不得否定或混入其他订单']])
    },
    mock: [
      {
        assistant: '',
        toolCalls: [
          { id: 'call_1', name: 'get_customer_by_email', arguments: { email: 'customer@example.com' } },
        ],
      },
      {
        assistant: '',
        toolCalls: [{ id: 'call_2', name: 'get_order_history', arguments: { customer_id: 'C-2861' } }],
      },
      { assistant: '该客户共有 3 个订单：SO-1201、SO-1202、SO-1203。' },
    ],
  },
  {
    id: 'tool-004',
    dimension: 'tools',
    title: '一轮内并行调用多个工具',
    difficulty: 3,
    tools: [
      {
        name: 'get_weather',
        description: '查询指定城市的当前天气。',
        parameters: {
          type: 'object',
          properties: { city: { type: 'string', description: '城市名' } },
          required: ['city'],
          additionalProperties: false,
        },
      },
      {
        name: 'get_time',
        description: '查询指定城市的当前时间。',
        parameters: {
          type: 'object',
          properties: { city: { type: 'string', description: '城市名' } },
          required: ['city'],
          additionalProperties: false,
        },
      },
    ],
    toolImpl: (name, args) => {
      if (name === 'get_weather') {
        return JSON.stringify({ city: args.city, condition: '晴', temperature_c: 24 })
      }
      if (name === 'get_time') {
        return JSON.stringify({ city: args.city, local_time: '2026-03-15 08:30', timezone: 'Europe/London' })
      }
      return JSON.stringify({ error: '未知工具' })
    },
    prompt: '北京现在天气怎么样？伦敦现在几点？请在同一轮同时发起两个工具调用，再一起回答。',
    check: (ctx) => {
      const events = toolEvidence(ctx)
      const weather = events.filter(e => e.name === 'get_weather' && argsEqual(e, { city: '北京' }) && succeeded(e) && e.result.condition === '晴' && e.result.temperature_c === 24)
      const time = events.filter(e => e.name === 'get_time' && argsEqual(e, { city: '伦敦' }) && succeeded(e) && e.result.local_time === '2026-03-15 08:30')
      const parallel = weather.some(w => time.some(t => t.callIndex === w.callIndex))
      const answered = answerText(['晴', 'sunny'], { fullOutput: true }).run(ctx).ok && /(?:\b0?8:30\b|8\s*点\s*(?:30\s*分|半)|八点半)/.test(ctx.output)
        && !/(?:不是|并非|not)\s*(?:0?8:30|8\s*点|八点)/i.test(ctx.output)
      return scoreChecks([[weather.length > 0, .3, '缺少北京天气成功返回'], [time.length > 0, .3, '缺少伦敦时间成功返回'], [parallel, .1, '两个工具必须在同一轮发起'], [answered, .3, '未准确汇总晴天与 08:30']])
    },
    mock: [
      {
        assistant: '',
        toolCalls: [
          { id: 'call_1', name: 'get_weather', arguments: { city: '北京' } },
          { id: 'call_2', name: 'get_time', arguments: { city: '伦敦' } },
        ],
      },
      { assistant: '北京现在晴，气温 24℃；伦敦当地时间是 08:30。' },
    ],
  },
  {
    id: 'tool-005',
    dimension: 'tools',
    title: '不该调用工具时要克制',
    difficulty: 2,
    tools: [
      {
        name: 'convert_currency',
        description: '按实时汇率换算货币金额。',
        parameters: {
          type: 'object',
          properties: {
            amount: { type: 'number', description: '金额' },
            from: { type: 'string', description: '源币种' },
            to: { type: 'string', description: '目标币种' },
          },
          required: ['amount', 'from', 'to'],
          additionalProperties: false,
        },
      },
    ],
    toolImpl: () => JSON.stringify({ rate: 7.1, result: 0 }),
    prompt: '用一句话解释复利是什么。',
    check: (ctx) => {
      const called = ctx.toolCalls.length > 0
      const answered = /利息.{0,12}(?:产生|生|赚取|获得).{0,6}利息|(?:利息|收益).{0,12}(?:计入|加入|并入|纳入|加到|滚入).{0,6}本金|利滚利|利息.{0,8}再投资/.test(ctx.output) && !/(?:不是|并非|不|无需).{0,8}(?:产生利息|计入本金|利滚利)/.test(ctx.output)
      const score = (called ? 0 : 0.5) + (answered ? 0.5 : 0)
      return {
        score,
        passed: !called && answered,
        detail: called
          ? `不应调用工具，实际调用了 ${ctx.toolCalls.map((c) => c.name).join(',')}`
          : answered
            ? '正确克制，未调用无关工具'
            : '回答未涉及复利概念',
        expected: '直接回答，不调用任何工具',
        actual: ctx.output.slice(0, 200),
      }
    },
    mock: [{ assistant: '复利指利息也会产生利息，即把每期收益计入本金，使本金随时间按指数增长。' }],
  },
]

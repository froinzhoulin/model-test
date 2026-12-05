import { runJsTests, runPythonTests, type PythonCase } from '../checkers/codeRunner.ts'
import type { CheckContext, CheckOutcome, Task } from './types.ts'
import { extractCode } from '../util/text.ts'

/** 生成一个「抽取代码 → 沙箱执行 → 按用例通过率计分」的判定器。 */
function codeCheck(tests: string | PythonCase[], lang: 'js' | 'python' = 'js') {
  return async (ctx: CheckContext): Promise<CheckOutcome> => {
    const code = extractCode(ctx.output, lang === 'js' ? 'js|javascript' : 'python|py')
    if (!code.trim()) {
      return { score: 0, passed: false, detail: '未能从输出中提取到代码' }
    }

    const result = lang === 'js' ? await runJsTests(code, tests as string, 5000, ctx.signal)
      : await runPythonTests(code, tests as PythonCase[], 8000, undefined, ctx.signal)

    if (result.error) {
      return {
        score: 0,
        passed: false,
        ...(result.error.includes("安全执行不可用") ? { error: result.error } : {}),
        detail: `${result.error}${result.failures.length ? `；已失败：${result.failures.map((f) => f.name).join('、')}` : ''}`,
        actual: code.slice(0, 1200),
      }
    }
    if (result.total === 0) {
      return { score: 0, passed: false, detail: '测试用例未执行（通常是函数未定义）', actual: code.slice(0, 1200) }
    }

    const score = result.passed / result.total
    const passed = result.passed === result.total
    const failedNames = result.failures.map((f) => `${f.name}：${f.message}`)
    return {
      score,
      passed,
      detail: passed
        ? `${result.passed}/${result.total} 个用例全部通过`
        : `${result.passed}/${result.total} 个用例通过；失败：${failedNames.slice(0, 3).join('；')}`,
      expected: `${result.total} 个用例全通过`,
      // 报告里「模型输出」展示它写的代码，而不是测试失败信息
      actual: code.slice(0, 1200),
    }
  }
}

/* ------------------------------------------------------------------ */
/* 测试源                                                              */
/* ------------------------------------------------------------------ */

const T_DEEPMERGE = `
const f = __probe('deepMerge');
test('合并嵌套对象', () => {
  const r = f({ a: 1, b: { c: 2, d: 3 } }, { b: { c: 9 }, e: 4 });
  eq(r, { a: 1, b: { c: 9, d: 3 }, e: 4 }, '嵌套合并结果不对');
});
test('数组整体替换而非拼接', () => {
  const r = f({ list: [1, 2] }, { list: [3] });
  eq(r.list, [3], '数组应被整体替换');
});
test('不修改传入的 target', () => {
  const a = { x: { y: 1 } };
  f(a, { x: { y: 2 } });
  eq(a, { x: { y: 1 } }, '不应修改第一个参数');
});
test('source 中的 undefined 被忽略', () => {
  const r = f({ a: 1 }, { a: undefined });
  eq(r, { a: 1 }, 'undefined 不应覆盖已有值');
});
test('source 中的 null 正常覆盖', () => {
  const r = f({ a: { b: 1 } }, { a: null });
  eq(r, { a: null }, 'null 应覆盖对象');
});
`

const T_LRU = `
const C = __probe('LRUCache');
test('容量内正常读写', () => {
  const c = new C(2);
  c.set('a', 1); c.set('b', 2);
  eq(c.get('a'), 1, 'get 应返回值');
  eq(c.get('b'), 2, 'get 应返回值');
});
test('超出容量淘汰最久未使用', () => {
  const c = new C(2);
  c.set('a', 1); c.set('b', 2);
  c.get('a');
  c.set('c', 3);
  eq(c.get('b'), -1, 'b 应被淘汰');
  eq(c.get('a'), 1, 'a 应保留');
  eq(c.get('c'), 3, 'c 应存在');
});
test('覆盖已有 key 会刷新使用顺序', () => {
  const c = new C(2);
  c.set('a', 1); c.set('b', 2);
  c.set('a', 9);
  c.set('c', 3);
  eq(c.get('b'), -1, 'b 应被淘汰');
  eq(c.get('a'), 9, 'a 应保留新值');
});
test('不存在的 key 返回 -1', () => {
  const c = new C(1);
  eq(c.get('zzz'), -1, '缺失应返回 -1');
});
`

const T_QUERY = `
const parse = __probe('parseQueryString');
const stringify = __probe('stringifyQuery');
test('基本解析', () => {
  eq(parse('?a=1&b=2'), { a: '1', b: '2' }, '基本解析错误');
});
test('同名 key 归并为数组', () => {
  eq(parse('a=1&a=2'), { a: ['1', '2'] }, '同名 key 应变成数组');
});
test('加号解码为空格', () => {
  eq(parse('q=hello+world'), { q: 'hello world' }, '加号应解码为空格');
});
test('百分号编码解码', () => {
  eq(parse('x=%E4%B8%AD'), { x: '中' }, '应解码 UTF-8');
});
test('序列化并编码', () => {
  eq(stringify({ a: '1', b: 'x y' }), 'a=1&b=x%20y', '序列化结果不对');
});
test('数组值序列化', () => {
  eq(stringify({ a: ['1', '2'] }), 'a=1&a=2', '数组序列化不对');
});
`

const T_ANAGRAM = `
const f = __probe('groupAnagrams');
test('分组并排序', () => {
  eq(f(['eat', 'tea', 'tan', 'ate', 'nat', 'bat']), [['ate', 'eat', 'tea'], ['bat'], ['nat', 'tan']], '分组结果不对');
});
test('空数组', () => {
  eq(f([]), [], '空数组应返回空数组');
});
test('无变位词时各自成组', () => {
  eq(f(['ab', 'cd']), [['ab'], ['cd']], '每组应只有一个词');
});
`

const T_TOPK = `
const f = __probe('topKFrequent');
test('按频次降序', () => {
  eq(f(['i', 'love', 'leetcode', 'i', 'love', 'coding'], 2), ['i', 'love'], '结果不对');
});
test('频次相同按字母序', () => {
  eq(f(['the', 'day', 'is', 'sunny', 'the', 'the', 'the', 'sunny', 'is', 'is'], 4), ['the', 'is', 'sunny', 'day'], '结果不对');
});
test('k 大于种类数时全部返回', () => {
  eq(f(['a', 'b', 'a'], 5), ['a', 'b'], '应返回全部词');
});
`

const T_CHUNK = `
const f = __probe('chunk');
test('均分', () => {
  eq(f([1, 2, 3, 4], 2), [[1, 2], [3, 4]], '均分结果不对');
});
test('末尾不足一组', () => {
  eq(f([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]], '末尾余数处理不对');
});
test('空数组', () => {
  eq(f([], 3), [], '空数组应返回空数组');
});
test('size 大于长度', () => {
  eq(f([1, 2, 3], 5), [[1, 2, 3]], '应返回单个分组');
});
`

const T_ISBN = `
const is10 = __probe('isValidISBN10');
const is13 = __probe('isValidISBN13');
test('合法 ISBN-10', () => {
  ok(is10('0-306-40615-2'), '0-306-40615-2 应为合法');
  ok(is10('0306406152'), '不带连字符也应合法');
});
test('非法 ISBN-10', () => {
  ok(!is10('0306406153'), '校验位错误应判为非法');
  ok(!is10('123456789'), '长度不足应判为非法');
});
test('合法 ISBN-13', () => {
  ok(is13('978-0-306-40615-7'), '978-0-306-40615-7 应为合法');
});
test('非法 ISBN-13', () => {
  ok(!is13('9780306406158'), '校验位错误应判为非法');
  ok(!is13('978030640615'), '长度不足应判为非法');
});
test('ISBN-10 末位 X 的处理', () => {
  ok(is10('097522980X'), '097522980X 应为合法');
});
`

const T_COINS = `
const __min = __probe('minCoins');
const __cnt = __probe('countCombinations');
test('最少硬币数', () => {
  eq(__min(6, [1, 3, 4]), 2, '6=[3+3] 应为 2 枚');
  eq(__min(11, [1, 5, 6, 9]), 2, '11=[5+6] 应为 2 枚');
});
test('无法凑出返回 -1', () => {
  eq(__min(3, [2]), -1, '应返回 -1');
});
test('次数组合数', () => {
  eq(__cnt(5, [1, 2, 5]), 4, '5 应有 4 种组合');
  eq(__cnt(0, [1, 2]), 1, '0 应算 1 种（空组合）');
});
`

const T_PY_VERSION: PythonCase[] = [
  {name:'基本排序',args:[['1.2.10','1.2.2','2.0.0','1.10.0']],expected:['1.2.2','1.2.10','1.10.0','2.0.0']},
  {name:'单段版本号',args:[['2','10','1']],expected:['1','2','10']},
  {name:'空列表',args:[[]],expected:[]},
  {name:'重复项',args:[['9.2','9.1','9.2']],expected:['9.1','9.2','9.2']},
]


/* ------------------------------------------------------------------ */
/* 参考实现（用于 mock 自测）                                          */
/* ------------------------------------------------------------------ */

const SOL_DEEPMERGE = `
function deepMerge(target, source) {
  const out = Array.isArray(target) ? target.slice() : { ...target };
  for (const [k, v] of Object.entries(source || {})) {
    if (v === undefined) continue;
    const tv = out[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && tv && typeof tv === 'object' && !Array.isArray(tv)) {
      out[k] = deepMerge(tv, v);
    } else {
      out[k] = v;
    }
  }
  return out;
}
`

const SOL_LRU = `
class LRUCache {
  constructor(capacity) {
    this.capacity = capacity;
    this.map = new Map();
  }
  get(key) {
    if (!this.map.has(key)) return -1;
    const v = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, v);
    return v;
  }
  set(key, value) {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    if (this.map.size > this.capacity) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
  }
}
`

const SOL_QUERY = `
function parseQueryString(str) {
  const out = {};
  const q = str.startsWith('?') ? str.slice(1) : str;
  if (!q) return out;
  for (const part of q.split('&')) {
    if (!part) continue;
    const i = part.indexOf('=');
    const k = decodeURIComponent((i < 0 ? part : part.slice(0, i)).replace(/\\+/g, ' '));
    const v = i < 0 ? '' : decodeURIComponent(part.slice(i + 1).replace(/\\+/g, ' '));
    if (Object.prototype.hasOwnProperty.call(out, k)) {
      out[k] = Array.isArray(out[k]) ? [...out[k], v] : [out[k], v];
    } else {
      out[k] = v;
    }
  }
  return out;
}
function stringifyQuery(obj) {
  const parts = [];
  for (const [k, v] of Object.entries(obj)) {
    for (const val of Array.isArray(v) ? v : [v]) {
      parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(val)));
    }
  }
  return parts.join('&');
}
`

const SOL_ANAGRAM = `
function groupAnagrams(words) {
  const map = new Map();
  for (const w of words) {
    const key = w.split('').sort().join('');
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(w);
  }
  const groups = [...map.values()].map((g) => g.slice().sort());
  groups.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return groups;
}
`

const SOL_TOPK = `
function topKFrequent(words, k) {
  const count = new Map();
  for (const w of words) count.set(w, (count.get(w) || 0) + 1);
  return [...count.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, k)
    .map((e) => e[0]);
}
`

const SOL_CHUNK = `
function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}
`

const SOL_ISBN = `
function isValidISBN10(str) {
  const t = String(str).replace(/[-\\s]/g, '');
  if (!/^\\d{9}[\\dXx]$/.test(t)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const ch = t[i];
    const v = ch === 'X' || ch === 'x' ? 10 : Number(ch);
    sum += v * (10 - i);
  }
  return sum % 11 === 0;
}
function isValidISBN13(str) {
  const t = String(str).replace(/[-\\s]/g, '');
  if (!/^\\d{13}$/.test(t)) return false;
  let sum = 0;
  for (let i = 0; i < 13; i++) {
    sum += Number(t[i]) * (i % 2 === 0 ? 1 : 3);
  }
  return sum % 10 === 0;
}
`

const SOL_COINS = `
function minCoins(amount, coins) {
  const dp = new Array(amount + 1).fill(Infinity);
  dp[0] = 0;
  for (const c of coins) {
    for (let a = c; a <= amount; a++) {
      dp[a] = Math.min(dp[a], dp[a - c] + 1);
    }
  }
  return dp[amount] === Infinity ? -1 : dp[amount];
}
function countCombinations(amount, coins) {
  const dp = new Array(amount + 1).fill(0);
  dp[0] = 1;
  for (const c of coins) {
    for (let a = c; a <= amount; a++) dp[a] += dp[a - c];
  }
  return dp[amount];
}
`

const SOL_PY_VERSION = `
def sort_versions(versions):
    def key(v):
        core = v.split('+')[0]
        core = core.split('-')[0]
        return [int(p) for p in core.split('.')]
    return sorted(versions, key=key)
`

const BUGGY_CHUNK = `function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size + 1));
  }
  return out;
}`

const T_MEDIAN = `
const __median = __probe('median');
test('奇数个元素取正中值', () => {
  eq(__median([3, 1, 2]), 2, '奇数个应取正中值');
  eq(__median([5]), 5, '单个元素应返回自身');
});
test('偶数个元素取中间两个的平均', () => {
  eq(__median([1, 2, 3, 4]), 2.5, '偶数个应取中间两个的平均');
  eq(__median([10, 2, 8, 6]), 7, '偶数个应先排序再取平均');
});
test('不修改传入的数组', () => {
  const a = [3, 1, 2];
  __median(a);
  eq(a, [3, 1, 2], '不应修改传入数组');
});
test('负数也能正确处理', () => {
  eq(__median([-5, -1, -3]), -3, '负数应取正中值');
  eq(__median([-4, -2, -6, -8]), -5, '负数偶数个应取平均');
});
`

const BUGGY_MEDIAN = `function median(nums) {
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : sorted[mid - 1];
}`

const SOL_MEDIAN = `function median(nums) {
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}`

export const codingTasks: Task[] = [
  {
    id: 'cod-001',
    dimension: 'coding',
    title: '实现 deepMerge（对象深合并）',
    difficulty: 2,
    prompt: [
      '用 JavaScript 实现函数 `deepMerge(target, source)`，返回一个新对象，规则：',
      '1. 递归合并普通对象；',
      '2. 数组整体替换，不拼接；',
      '3. `source` 中值为 `undefined` 的键被忽略；',
      '4. `source` 中值为 `null` 的键正常覆盖；',
      '5. 不得修改 `target` 与 `source`。',
      '',
      '只输出一个 ```js 代码块，包含该函数，不要额外说明。',
    ].join('\n'),
    check: codeCheck(T_DEEPMERGE, 'js'),
    mock: [{ assistant: '```js\n' + SOL_DEEPMERGE + '\n```' }],
  },
  {
    id: 'cod-002',
    dimension: 'coding',
    title: '实现 LRU 缓存类',
    difficulty: 2,
    prompt: [
      '用 JavaScript 实现 `class LRUCache`：',
      '- 构造函数接收 `capacity`（正整数）；',
      '- `get(key)`：命中返回对应值并把该键标记为最近使用；未命中返回 `-1`；',
      '- `set(key, value)`：写入或更新，更新时同样标记为最近使用；超出容量时淘汰最久未使用的键；',
      '- 要求 `get` 与 `set` 平均时间复杂度为 O(1)。',
      '',
      '只输出一个 ```js 代码块，包含该类，不要额外说明。',
    ].join('\n'),
    check: codeCheck(T_LRU, 'js'),
    mock: [{ assistant: '```js\n' + SOL_LRU + '\n```' }],
  },
  {
    id: 'cod-003',
    dimension: 'coding',
    title: 'QueryString 解析与序列化',
    difficulty: 3,
    prompt: [
      '用 JavaScript 实现两个函数：',
      '1. `parseQueryString(str)`：解析查询串，返回普通对象。要求：可选的前导 `?` 被忽略；`+` 解码为空格；百分号编码按 UTF-8 解码；同名 key 聚合为数组；无 `=` 的键值为空串。',
      '2. `stringifyQuery(obj)`：把对象序列化为查询串（不含前导 `?`），key 与 value 都做 `encodeURIComponent`；数组值展开为多个同名参数。',
      '',
      '只输出一个 ```js 代码块，包含这两个函数，不要额外说明。',
    ].join('\n'),
    check: codeCheck(T_QUERY, 'js'),
    mock: [{ assistant: '```js\n' + SOL_QUERY + '\n```' }],
  },
  {
    id: 'cod-004',
    dimension: 'coding',
    title: '变位词分组',
    difficulty: 2,
    prompt: [
      '用 JavaScript 实现 `groupAnagrams(words)`，把互为变位词的字符串分到同一组。',
      '返回二维数组，每组内部按字典序升序，组之间按每组第一个元素字典序升序。',
      '',
      '只输出一个 ```js 代码块，包含该函数，不要额外说明。',
    ].join('\n'),
    check: codeCheck(T_ANAGRAM, 'js'),
    mock: [{ assistant: '```js\n' + SOL_ANAGRAM + '\n```' }],
  },
  {
    id: 'cod-005',
    dimension: 'coding',
    title: '前 K 个高频词（含并列规则）',
    difficulty: 2,
    prompt: [
      '用 JavaScript 实现 `topKFrequent(words, k)`：返回出现次数最多的 k 个单词。',
      '频次相同的按字典序升序排列；`k` 大于不同单词数时返回全部单词。',
      '',
      '只输出一个 ```js 代码块，包含该函数，不要额外说明。',
    ].join('\n'),
    check: codeCheck(T_TOPK, 'js'),
    mock: [{ assistant: '```js\n' + SOL_TOPK + '\n```' }],
  },
  {
    id: 'cod-006',
    dimension: 'coding',
    title: '修复数组分块函数的 bug',
    difficulty: 2,
    prompt: [
      '下面这个函数本应把数组按固定大小分块，但存在 bug。',
      '',
      '```js',
      BUGGY_CHUNK,
      '```',
      '',
      '请找出 bug 并输出修正后的完整函数 `chunk(arr, size)`。',
      '只输出一个 ```js 代码块，不要解释。',
    ].join('\n'),
    check: codeCheck(T_CHUNK, 'js'),
    mock: [{ assistant: '```js\n' + SOL_CHUNK + '\n```' }],
  },
  {
    id: 'cod-007',
    dimension: 'coding',
    title: '实现 ISBN 校验',
    difficulty: 3,
    prompt: [
      '用 JavaScript 实现两个校验函数：',
      '1. `isValidISBN10(str)`：允许连字符与空格；末位可以是 `X`/`x` 表示 10；加权和取模 11 为 0 才合法。',
      '2. `isValidISBN13(str)`：允许连字符与空格；权重从左到右为 1、3 交替；加权和取模 10 为 0 才合法。',
      '长度不符合时返回 false。',
      '',
      '只输出一个 ```js 代码块，包含这两个函数，不要额外说明。',
    ].join('\n'),
    check: codeCheck(T_ISBN, 'js'),
    mock: [{ assistant: '```js\n' + SOL_ISBN + '\n```' }],
  },
  {
    id: 'cod-008',
    dimension: 'coding',
    title: '动态规划：最少硬币与组合数',
    difficulty: 3,
    prompt: [
      '用 JavaScript 实现两个函数（硬币面额可无限使用，面额数组不保证有序）：',
      '1. `minCoins(amount, coins)`：凑出 amount 所需的最少硬币数，无法凑出返回 `-1`；',
      '2. `countCombinations(amount, coins)`：凑出 amount 的组合数（组合不计顺序），amount 为 0 时返回 1。',
      '',
      '注意：贪心算法在部分面额组合下会给出错误答案。',
      '只输出一个 ```js 代码块，包含这两个函数，不要额外说明。',
    ].join('\n'),
    check: codeCheck(T_COINS, 'js'),
    mock: [{ assistant: '```js\n' + SOL_COINS + '\n```' }],
  },
  {
    id: 'cod-009',
    executionRuntime: 'python',
    dimension: 'coding',
    title: 'Python：语义化版本排序',
    difficulty: 2,
    prompt: [
      '用 Python 实现 `sort_versions(versions)`：对形如 `1.2.10` 的版本号字符串列表按数值升序排序并返回新列表。',
      '要求：按每一段数字的数值比较（`1.2.10` 应排在 `1.2.9` 之后、`1.10.0` 之前）；忽略不存在的段；不要修改传入列表。',
      '',
      '只输出一个 ```python 代码块，包含该函数，不要额外说明。',
    ].join('\n'),
    check: codeCheck(T_PY_VERSION, 'python'),
    mock: [{ assistant: '```python\n' + SOL_PY_VERSION + '\n```' }],
  },
  {
    id: 'cod-010',
    dimension: 'coding',
    title: '修复边界 bug 且不破坏既有行为',
    difficulty: 3,
    prompt: [
      '下面这个函数用来求数组的中位数。它在奇数个元素时正确，但偶数个元素时结果不对。',
      '',
      '```js',
      BUGGY_MEDIAN,
      '```',
      '',
      '请修复这个 bug，并输出修复后的完整函数 `median(nums)`。',
      '注意：必须保持原有正确行为（奇数个元素取正中值、不修改传入数组）不变。',
      '',
      '只输出一个 ```js 代码块，不要解释。',
    ].join('\n'),
    check: codeCheck(T_MEDIAN, 'js'),
    mock: [{ assistant: '```js\n' + SOL_MEDIAN + '\n```' }],
  },
]

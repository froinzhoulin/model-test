import type { Dimension } from './types.ts'

export interface SubAbility { id: string; label: string; dimension: Dimension }
export const TAXONOMY_VERSION = '2026.12-v3'
export const SUB_ABILITIES: SubAbility[] = [
  { id: 'math', label: '数学推理', dimension: 'reasoning' },
  { id: 'logic', label: '逻辑与规划', dimension: 'reasoning' },
  { id: 'constraints', label: '约束遵循', dimension: 'instruction' },
  { id: 'structured', label: '结构化输出', dimension: 'instruction' },
  { id: 'implementation', label: '功能实现', dimension: 'coding' },
  { id: 'repair', label: '代码修复', dimension: 'coding' },
  { id: 'extraction', label: '信息提取', dimension: 'context' },
  { id: 'aggregation', label: '信息聚合', dimension: 'context' },
  { id: 'state', label: '状态追踪', dimension: 'context' },
  { id: 'tool_dependency', label: '工具依赖', dimension: 'tools' },
  { id: 'recovery', label: '错误恢复', dimension: 'tools' },
  { id: 'tool_selection', label: '工具选择与克制', dimension: 'tools' },
]

const TASK_SUB_ABILITIES: Record<string, string> = {
  'biz-r01': 'math', 'biz-r02': 'math',
  'biz-i01': 'structured', 'biz-i02': 'structured',
  'biz-c01': 'implementation', 'biz-c02': 'implementation',
  'biz-x01': 'state', 'biz-x02': 'aggregation',
  'biz-t01': 'tool_dependency', 'biz-t02': 'recovery',
  'rsn-001': 'math', 'rsn-002': 'logic', 'rsn-003': 'logic', 'rsn-004': 'math',
  'rsn-005': 'math', 'rsn-006': 'math', 'rsn-007': 'math', 'rsn-008': 'math',
  'hrd-r01': 'logic', 'hrd-r02': 'logic', 'hrd-r03': 'math', 'hrd-r04': 'math',
  'app-r01': 'math', 'hold-r01': 'math', 'hold-r02': 'math',
  'adv-r01': 'logic', 'adv-r02': 'math', 'adv-i01': 'constraints', 'adv-i02': 'constraints',
  'adv-c01': 'implementation', 'adv-c02': 'implementation', 'adv-x01': 'aggregation', 'adv-x02': 'aggregation',
  'adv-t01': 'tool_dependency', 'adv-t02': 'tool_selection',
  'ins-001': 'structured', 'ins-002': 'constraints', 'ins-003': 'constraints', 'ins-004': 'structured',
  'ins-005': 'structured', 'ins-006': 'constraints', 'ins-007': 'constraints', 'ins-008': 'structured',
  'ins-009': 'constraints', 'ins-010': 'constraints', 'hrd-i01': 'structured', 'hrd-i02': 'constraints',
  'app-i01': 'constraints', 'hold-i01': 'structured', 'hold-i02': 'structured',
  'cod-006': 'repair', 'cod-010': 'repair',
  'ctx-001': 'extraction', 'ctx-002': 'aggregation', 'ctx-003': 'extraction',
  'ctx-004': 'extraction', 'ctx-005': 'extraction', 'hrd-x01': 'extraction',
  'hrd-x02': 'aggregation', 'app-x01': 'state', 'hold-x01': 'state',
  'tool-001': 'tool_dependency', 'tool-002': 'tool_dependency', 'tool-003': 'tool_dependency',
  'tool-004': 'tool_dependency', 'tool-005': 'tool_selection', 'tool-006': 'recovery', 'tool-007': 'tool_dependency',
  'hrd-t01': 'recovery', 'hrd-t02': 'tool_dependency', 'hold-t01': 'recovery', 'app-t01': 'tool_dependency',
}

const DEFAULT_ABILITY: Record<Dimension, string> = {
  reasoning: 'logic', instruction: 'constraints', coding: 'implementation', context: 'extraction', tools: 'tool_dependency',
}

export function subAbilityFor(task: { id: string; dimension: Dimension; subAbility?: string }): string {
  if (task.subAbility && SUB_ABILITIES.some(a => a.id === task.subAbility && a.dimension === task.dimension)) return task.subAbility
  const id = task.id.split('@')[0]
  return task.dimension === 'coding' && id.startsWith('proj-') ? 'repair' : TASK_SUB_ABILITIES[id] ?? DEFAULT_ABILITY[task.dimension]
}

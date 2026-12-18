/**
 * 判分质量门禁：正例回放、通用错误探针、多种子变体和所有公开题族的契约检查。
 * 运行：node scripts/grader-gate.ts [--json]
 */
import { parseArgs } from 'node:util'
import { runGraderGate, type GraderGateSummary } from '../src/graderGate.ts'
import { buildTasks, DEFAULT_SEED } from '../src/tasks/index.ts'
import { buildHoldoutTasks } from '../src/tasks/holdout.ts'
import { buildBusinessTasks } from '../src/tasks/business.ts'
import { projectTasks } from '../src/tasks/projects.ts'
import { extraProjectTasks } from '../src/tasks/projectExtra.ts'
import type { Task } from '../src/tasks/types.ts'

const { values } = parseArgs({ options: { json: { type: 'boolean' } } })
const seeds = [DEFAULT_SEED, DEFAULT_SEED + 1, DEFAULT_SEED + 101]
const suites: Array<{ name: string; tasks: Task[] }> = []
for (const seed of seeds) {
  suites.push({ name: `core seed=${seed}`, tasks: buildTasks(seed) })
  suites.push({ name: `holdout seed=${seed}`, tasks: buildHoldoutTasks(seed) })
  suites.push({ name: `business seed=${seed}`, tasks: buildBusinessTasks(seed) })
}
suites.push({ name: 'project', tasks: [...projectTasks, ...extraProjectTasks] })

const results: Array<{ name: string; summary: GraderGateSummary }> = []
for (const suite of suites) {
  results.push({ name: suite.name, summary: await runGraderGate(suite.tasks) })
}

const uniquenessIssues: string[] = []
for (const [family, builder] of [
  ['core', buildTasks],
  ['holdout', buildHoldoutTasks],
  ['business', buildBusinessTasks],
] as const) {
  const prompts = new Map<string, Set<string>>()
  for (const seed of seeds) {
    for (const task of builder(seed)) {
      if (!task.seeded) continue
      const set = prompts.get(task.id) ?? new Set<string>()
      set.add(task.prompt)
      prompts.set(task.id, set)
    }
  }
  for (const [taskId, variants] of prompts) {
    if (variants.size < 2) uniquenessIssues.push(`${family}/${taskId} 在多个种子下题面完全相同`)
  }
}

const totals = results.reduce((acc, result) => ({
  tasks: acc.tasks + result.summary.tasks,
  probes: acc.probes + result.summary.probes,
  skipped: acc.skipped + result.summary.skipped,
  issues: acc.issues + result.summary.issues.length,
}), { tasks: 0, probes: 0, skipped: 0, issues: 0 })
totals.issues += uniquenessIssues.length

if (values.json) {
  console.log(JSON.stringify({ totals, suites: results, uniquenessIssues }, null, 2))
} else {
  console.log('判分质量门禁（参考实现、通用反例、工具证据、严格 JSON 与错值探针）')
  console.log('')
  for (const result of results) {
    const { summary } = result
    const mark = summary.issues.length ? '✗' : '✓'
    console.log(`${mark} ${result.name.padEnd(26)} ${summary.tasks} 题 / ${summary.probes} 个探针${summary.skipped ? ` / ${summary.skipped} 跳过` : ''}`)
    for (const issue of summary.issues) console.log(`    - ${issue.taskId} [${issue.probe}] ${issue.message}`)
  }
  for (const issue of uniquenessIssues) console.log(`✗ ${issue}`)
  console.log('')
  console.log(`合计：${totals.tasks} 题，${totals.probes} 个探针，${totals.skipped} 跳过，${totals.issues} 个问题。`)
}
if (totals.issues) process.exitCode = 1

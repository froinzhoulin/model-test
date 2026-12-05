import { compareRuns } from './compare.ts'
import type { RunReport } from './types.ts'
export function regressionGate(before:RunReport,after:RunReport,tolerance=0){
 if(!Number.isFinite(tolerance)||tolerance<0||tolerance>1)throw Error('容许退步值必须在 0–1 之间')
 const comparison=compareRuns(before,after)
 const expected=before.config.plannedTaskIds??before.tasks.map(t=>t.id)
 const models=comparison.models.map(m=>{
  const complete=expected.length>0&&m.commonTasks===expected.length&&expected.every(id=>m.details.some(d=>d.taskId===id))&&m.details.every(d=>d.beforeAttempts===(before.config.repeat??1)&&d.afterAttempts===(after.config.repeat??1))
  const comparable=complete&&m.sameBudget&&before.config.repeat===after.config.repeat&&before.config.concurrency===after.config.concurrency
  const regressions=m.details.filter(d=>d.delta < -tolerance-1e-9 || d.afterErrors/d.afterAttempts > d.beforeErrors/d.beforeAttempts)
  return {modelId:m.modelId,label:m.label,status:!comparable?'inconclusive':regressions.length?'fail':'pass',regressions,complete}
 })
 const allModels=before.models.length>0&&models.length===before.models.length
 const status=!allModels||models.some(m=>m.status==='inconclusive')?'inconclusive':models.some(m=>m.status==='fail')?'fail':'pass'
 return {status,tolerance,models,warnings:comparison.warnings,policy:'同评测源码、同输入、同预算、同采样次数和并发，完整覆盖基线计划题目；任一题分数跌幅超过容许值或执行失败比例上升则不通过。这是工程回归规则，不是统计显著性结论。'}
}

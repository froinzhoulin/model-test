import type { RunReport,TaskResult } from './types.ts'
import { attemptsOf,bootstrapMean } from './analysis.ts'
const mean=(xs:number[])=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null
const score=(r:TaskResult)=>mean(attemptsOf(r).map(a=>a.error?0:a.score))!
export function compareRuns(before:RunReport,after:RunReport){
 const warnings:string[]=[]
 const sameSource=Boolean(before.config.sourceHash && before.config.sourceHash===after.config.sourceHash)
 if(!sameSource)warnings.push('评测源码版本不同或缺失；不计算可归因的配对差值。请使用相同版本重新评测。')
 if(JSON.stringify(before.config.seeds??[before.config.seed])!==JSON.stringify(after.config.seeds??[after.config.seed]))warnings.push('种子不同，只比较输入哈希一致的共同题。')
 if(before.config.repeat!==after.config.repeat)warnings.push('重复采样次数不同；至少一次通过率不可直接比较。')
 if(before.config.concurrency!==after.config.concurrency)warnings.push('并发不同，延迟和失败率可能受负载影响。')
 const rows=before.models.flatMap(m=>{
  const other=after.models.find(x=>x.modelId===m.modelId);if(!other)return []
  const left=before.config.models.find(x=>x.id===m.modelId),right=after.config.models.find(x=>x.id===m.modelId)
  const sameBudget=Boolean(left?.effective&&right?.effective&&JSON.stringify(left.effective)===JSON.stringify(right.effective))
  if(!sameBudget)warnings.push(m.label+'：预算或采样配置不同/缺失，差值不能单独归因于模型能力。')
  if(left?.model!==right?.model||left?.provider!==right?.provider||left?.baseUrl!==right?.baseUrl)warnings.push(m.label+'：模型名称、供应商或端点发生变化。')
  const details=before.results.filter(r=>r.modelId===m.modelId).flatMap(a=>{
   const b=after.results.find(x=>x.modelId===m.modelId&&x.taskId===a.taskId);if(!b)return []
   const ta=before.tasks.find(t=>t.id===a.taskId),tb=after.tasks.find(t=>t.id===a.taskId)
   if(!sameSource||!ta?.inputHash||ta.inputHash!==tb?.inputHash)return []
   return [{taskId:a.taskId,familyId:ta.familyId??a.taskId,title:a.title,before:score(a),after:score(b),delta:score(b)-score(a),beforeErrors:attemptsOf(a).filter(x=>x.error).length,afterErrors:attemptsOf(b).filter(x=>x.error).length,beforeAttempts:attemptsOf(a).length,afterAttempts:attemptsOf(b).length}]
  })
  const families=[...new Set(details.map(d=>d.familyId))].map(id=>mean(details.filter(d=>d.familyId===id).map(d=>d.delta))!)
  return [{modelId:m.modelId,label:m.label,sameBudget,commonTasks:details.length,families:families.length,delta:mean(families),interval:bootstrapMean(families),improved:details.filter(d=>d.delta>1e-9).length,regressed:details.filter(d=>d.delta< -1e-9).length,details}]
 })
 if(!rows.length)warnings.push('两个运行没有相同模型 ID，无法配对。')
 return {before:before.runId,after:after.runId,warnings:[...new Set(warnings)],models:rows,methodology:'差值为后次减前次；包含执行失败的交付分。先按题族平均，再按题族 bootstrap，避免把同模板不同种子当成独立题。原始回答见各自报告。'}
}

import type { RunReport,TaskResult } from './types.ts'
import { attemptsOf,bootstrapMean } from './analysis.ts'
const mean=(xs:number[])=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null
const score=(r:TaskResult)=>mean(attemptsOf(r).map(a=>a.error?0:a.score))!
export function compareRuns(before:RunReport,after:RunReport){
 const warnings:string[]=[]
 const sameSource=Boolean(before.config.sourceHash && before.config.sourceHash===after.config.sourceHash)
 if(!sameSource)warnings.push('两次测试使用的程序版本不同，或没有版本记录。请用相同版本重新测试。')
 if(JSON.stringify(before.config.seeds??[before.config.seed])!==JSON.stringify(after.config.seeds??[after.config.seed]))warnings.push('题目版本不同，只比较内容完全相同的题目。')
 if(before.config.repeat!==after.config.repeat)warnings.push('每题回答次数不同，请留意多答几次会增加答对的机会。')
 if(before.config.concurrency!==after.config.concurrency)warnings.push('同时进行的答题数量不同，可能影响速度和出错次数。')
 const rows=before.models.flatMap(m=>{
  const other=after.models.find(x=>x.modelId===m.modelId);if(!other)return []
  const left=before.config.models.find(x=>x.id===m.modelId),right=after.config.models.find(x=>x.id===m.modelId)
  const sameBudget=Boolean(left?.effective&&right?.effective&&JSON.stringify(left.effective)===JSON.stringify(right.effective))
  if(!sameBudget)warnings.push(m.label+'的测试设置不同或记录不全，分差可能受设置影响。')
  if(left?.model!==right?.model||left?.provider!==right?.provider||left?.baseUrl!==right?.baseUrl)warnings.push(m.label+'的名称、服务商或服务地址有变化。')
  const details=before.results.filter(r=>r.modelId===m.modelId).flatMap(a=>{
   const b=after.results.find(x=>x.modelId===m.modelId&&x.taskId===a.taskId);if(!b)return []
   if (!attemptsOf(a).length || !attemptsOf(b).length) return []
   const ta=before.tasks.find(t=>t.id===a.taskId),tb=after.tasks.find(t=>t.id===a.taskId)
   if(!sameSource||!ta?.inputHash||ta.inputHash!==tb?.inputHash)return []
   return [{taskId:a.taskId,familyId:ta.familyId??a.taskId,title:a.title,before:score(a),after:score(b),delta:score(b)-score(a),beforeErrors:attemptsOf(a).filter(x=>x.error).length,afterErrors:attemptsOf(b).filter(x=>x.error).length,beforeAttempts:attemptsOf(a).length,afterAttempts:attemptsOf(b).length}]
  })
  const families=[...new Set(details.map(d=>d.familyId))].map(id=>mean(details.filter(d=>d.familyId===id).map(d=>d.delta))!)
  return [{modelId:m.modelId,label:m.label,sameBudget,commonTasks:details.length,families:families.length,delta:mean(families),interval:bootstrapMean(families),improved:details.filter(d=>d.delta>1e-9).length,regressed:details.filter(d=>d.delta< -1e-9).length,details}]
 })
 if(!rows.length)warnings.push('两次测试没有相同的模型。请选择包含同一模型的两次测试。')
 return {before:before.runId,after:after.runId,warnings:[...new Set(warnings)],models:rows,methodology:'分差按同类题的平均表现计算。出错的回答计为零分，同一道题的多个版本一起计算。可在各自的报告中查看原始回答。'}
}

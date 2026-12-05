import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { selectTasks,ALL_TASKS } from '../src/tasks/index.ts'
import { runEvaluation } from '../src/runner.ts'
import { compareRuns } from '../src/compare.ts'
import { rejudgeRun } from '../src/rejudge.ts'
import { analyzeReport } from '../src/analysis.ts'
const logger={info(){},warn(){},error(){},success(){},step(){},plain(){}}
const models=[{id:'reference',label:'Reference',provider:'mock' as const,model:'reference',params:{passRate:1}}]
test('第二轮：留出隔离、多种子唯一标识、固定题去重和非法种子',()=>{
 const daily=selectTasks();assert.equal(daily.length,57)
 const tasks=selectTasks({profile:'holdout',seeds:[11,22,33]});assert.equal(tasks.length,19);assert.equal(new Set(tasks.map(t=>t.id)).size,19);assert.equal(tasks.filter(t=>t.id==='hold-c01').length,1)
 assert.ok(tasks.every(t=>!ALL_TASKS.some(a=>a.id===t.id)));assert.equal(new Set(tasks.map(t=>t.dimension)).size,5)
 for(const seeds of [[],[1,1],[NaN],Array.from({length:11},(_,i)=>i)])assert.throws(()=>selectTasks({seeds}))
 assert.notEqual(tasks.find(t=>t.id==='hold-r01@11')!.prompt,tasks.find(t=>t.id==='hold-r01@22')!.prompt)
})
test('第二轮：留出三种子参考实现、负例、重判和比较约束',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'round2-'));const tasks=selectTasks({profile:'holdout',seeds:[11,22,33]})
 try{
  const {report,outputDir}=await runEvaluation({config:{models,profile:'holdout',seeds:[11,22,33],outputDir:dir,repeat:2},tasks,logger})
  assert.equal(report.models[0].score,1);assert.equal(report.tasks.length,19)
  assert.equal(analyzeReport(report).models[0].seedResults.length,3)
  const judged=await rejudgeRun(outputDir);assert.equal(judged.skipped.length,0);assert.ok(judged.rows.every(r=>r.newScore===1))
  for(const task of tasks){const r=await task.check({task,output:'{}',messages:[],toolCalls:[],toolResults:[],transcript:[]});assert.equal(r.passed,false,task.id)}
  const same=compareRuns(report,structuredClone(report));assert.equal(same.models[0].commonTasks,19);assert.equal(same.models[0].families,7);assert.equal(same.models[0].delta,0)
  const changed=structuredClone(report);changed.config.sourceHash='different';assert.equal(compareRuns(report,changed).models[0].commonTasks,0)
  changed.config.sourceHash=report.config.sourceHash;changed.tasks[0].inputHash='different';assert.equal(compareRuns(report,changed).models[0].commonTasks,18)
  changed.config.models[0].effective!.maxRetries=9;assert.equal(compareRuns(report,changed).models[0].sameBudget,false)
 }finally{await rm(dir,{recursive:true,force:true})}
})

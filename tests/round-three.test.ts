import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { selectTasks } from '../src/tasks/index.ts'
import { runEvaluation } from '../src/runner.ts'
import { costSummary,validatePricing } from '../src/cost.ts'
import { regressionGate } from '../src/regression.ts'
const logger={info(){},warn(){},error(){},success(){},step(){},plain(){}}
test('第三轮：项目补丁正确实现通过，路径越界和错误实现失败',async()=>{
 const tasks=selectTasks({profile:'project'});assert.equal(tasks.length,4)
 for(const t of tasks){const check=(output:string)=>t.check({task:t,output,messages:[],toolCalls:[],toolResults:[],transcript:[]});assert.equal((await check(t.mock![0].assistant)).passed,true)
 for(const output of ['{}','{"files":{"../escape.js":"x"}}','{"files":{"money.js":"exports.subtotal=()=>0"}}'])assert.equal((await check(output)).passed,false)}
})
test('第三轮：成本缺失不补零，完整用量计算和回归门禁',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'round3-'));try{
 const {report}=await runEvaluation({config:{models:[{id:'m',label:'m',provider:'mock',model:'reference',pricing:{currency:'CNY',inputPerMillion:2,outputPerMillion:4}}],outputDir:dir,profile:'project',repeat:1},tasks:selectTasks({profile:'project'}).slice(0,2),logger})
 report.results[0].tokens={promptTokens:1000000,completionTokens:500000};report.results[1].tokens=undefined
 let c=costSummary(report,'m');assert.equal(c.reportedCost,4);assert.equal(c.coverage,0.5);assert.equal(c.costPerPass,null)
 report.results[1].tokens={promptTokens:0,completionTokens:0};c=costSummary(report,'m');assert.equal(c.costPerPass,2)
 report.results[1].tokens.complete=false;assert.equal(costSummary(report,'m').coverage,0.5)
 assert.equal(regressionGate(report,structuredClone(report)).status,'pass')
 const worse=structuredClone(report);worse.results[0].score=0;worse.results[0].passed=false;assert.equal(regressionGate(report,worse).status,'fail')
 worse.results.pop();assert.equal(regressionGate(report,worse).status,'inconclusive')
 const budget=structuredClone(report);budget.config.models[0].effective!.maxRetries=7;assert.equal(regressionGate(report,budget).status,'inconclusive')
 assert.throws(()=>regressionGate(report,report,-1));assert.throws(()=>validatePricing({currency:'USD',inputPerMillion:-1,outputPerMillion:0}))
 }finally{await rm(dir,{recursive:true,force:true})}
})

test('第三轮：CLI 入口语法与帮助可运行',async()=>{const {spawnSync}=await import('node:child_process');const r=spawnSync(process.execPath,['src/cli.ts','--help'],{encoding:'utf8',windowsHide:true});assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/regress/)})

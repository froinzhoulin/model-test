import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { classifyFailure } from '../src/failures.ts'
import { budgetFor,validateBudget } from '../src/budget.ts'
import { runEvaluation } from '../src/runner.ts'
import { ALL_TASKS } from '../src/tasks/index.ts'
import { analyzeReport } from '../src/analysis.ts'
const logger={info(){},warn(){},error(){},success(){},step(){},plain(){}}
const model={id:'test',label:'test',provider:'openai' as const,model:'stub',maxRetries:0}
test('可信评测：失败分类区分网络、限流、协议、环境及超时',()=>{
 for(const [message,kind] of [['HTTP 429','rate_limit'],['HTTP 400 reasoning_content','protocol'],['网络错误 UND_ERR_CONNECT_TIMEOUT','network'],['请求超时','request_timeout'],['任务超时','task_timeout'],['Python 安全执行不可用','environment']])assert.equal(classifyFailure(new Error(message)),kind)
})
test('可信评测：统一预算优先且拒绝无效值',()=>{
 assert.deepEqual(budgetFor({...model,timeoutMs:55,maxRetries:8},{models:[model],requestTimeoutMs:100,taskTimeoutMs:200,maxRetries:0}),{requestTimeoutMs:100,taskTimeoutMs:200,maxRetries:0})
 assert.equal(budgetFor({...model,provider:'anthropic'},{models:[model]}).requestTimeoutMs,90000)
 for(const config of [{maxRetries:-1},{requestTimeoutMs:NaN},{taskTimeoutMs:0},{maxTokens:1.5}])assert.throws(()=>validateBudget({models:[model],...config}))
})
test('可信评测：工具恢复真实往返、推理字段回传、每次采样独立',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'trust-'));const old=globalThis.fetch;let calls=0
 globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init!.body as string);const turns=body.messages.filter((m:any)=>m.role==='assistant');calls++
 for(const m of turns)assert.equal(m.reasoning_content,'需要查询航班并核对出发时间。')
 const message=turns.length<2?{content:'',reasoning_content:'需要查询航班并核对出发时间。',tool_calls:[{id:'c'+turns.length,type:'function',function:{name:'search_flight',arguments:JSON.stringify({date:'2026-04-01',route:'北京-上海'})}}]}:{content:'FL-207 08:40'}
 return new Response(JSON.stringify({choices:[{message,finish_reason:'stop'}]}))}
 try{const {report}=await runEvaluation({config:{models:[model],outputDir:dir,repeat:2},tasks:[ALL_TASKS.find(t=>t.id==='tool-006')!],logger});assert.equal(calls,6);assert.equal(report.results[0].score,1);assert.equal(report.results[0].attempts?.[0].transcript?.[0].reasoningContent,'需要查询航班并核对出发时间。')}finally{globalThis.fetch=old;await rm(dir,{recursive:true,force:true})}
})
test('可信评测：截断不算完整响应，分析单独统计',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'trust-'));const old=globalThis.fetch
 globalThis.fetch=async()=>new Response(JSON.stringify({choices:[{message:{content:'1910'},finish_reason:'length'}]}))
 try{const {report}=await runEvaluation({config:{models:[model],outputDir:dir},tasks:[ALL_TASKS[0]],logger});assert.equal(report.results[0].failureKind,'truncated');const a=analyzeReport(report).models[0];assert.equal(a.effectiveCoverage,0);assert.equal(a.responseScore,null);assert.equal(a.failures[0].kind,'truncated')}finally{globalThis.fetch=old;await rm(dir,{recursive:true,force:true})}
})
test('可信评测：恢复题拒绝只背答案或无错误恢复证据',async()=>{
 const task=ALL_TASKS.find(t=>t.id==='tool-006')!;const base={task,output:'FL-207 08:40',messages:[],transcript:[],toolCalls:[{id:'x',name:'search_flight',arguments:{date:'2026-04-01',route:'北京-上海'}}],toolResults:[]}
 assert.equal((await task.check(base)).passed,false)
 assert.equal((await task.check({...base,toolResults:[{name:'search_flight',content:'{"flight_no":"FL-207"}'}]})).passed,false)
})

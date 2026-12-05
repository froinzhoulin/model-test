import type { Pricing,RunReport,TaskResult,AttemptResult } from './types.ts'
export function validatePricing(p:unknown):Pricing|undefined {
 if(p===undefined||p===null)return undefined
 const x=p as Pricing
 if(!/^[A-Z]{3}$/.test(x.currency)||![x.inputPerMillion,x.outputPerMillion].every(v=>typeof v==='number'&&Number.isFinite(v)&&v>=0))throw Error('价格需包含三位大写币种及非负的每百万输入/输出 token 单价')
 return {currency:x.currency,inputPerMillion:x.inputPerMillion,outputPerMillion:x.outputPerMillion}
}
export function costSummary(report:RunReport,modelId:string){
 const rows=report.results.filter(r=>r.modelId===modelId);const attempts:AttemptResult[]=rows.flatMap(r=>r.attempts?.length?r.attempts:[r]);const price=report.config.models.find(m=>m.id===modelId)?.pricing
 const valid=(a:AttemptResult)=>!a.error && a.tokens?.complete!==false && [a.tokens?.promptTokens,a.tokens?.completionTokens].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>=0)
 const known=attempts.filter(valid);const input=known.reduce((s,a)=>s+a.tokens!.promptTokens!,0),output=known.reduce((s,a)=>s+a.tokens!.completionTokens!,0)
 const reportedCost=price?(input*price.inputPerMillion+output*price.outputPerMillion)/1e6:null
 const successes=attempts.filter(a=>!a.error&&a.passed).length
 return {currency:price?.currency??null,reportedCost:known.length?reportedCost:null,priced:!!price,inputTokens:input,outputTokens:output,knownAttempts:known.length,totalAttempts:attempts.length,coverage:attempts.length?known.length/attempts.length:null,costPerPass:price&&known.length===attempts.length&&successes?reportedCost!/successes:null,latencyPerPassMs:successes?attempts.reduce((s,a)=>s+a.latencyMs,0)/successes:null}
}

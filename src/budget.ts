import type { ModelConfig, RunConfig } from './types.ts'
export function validateBudget(config: RunConfig) {
 for(const [key,min,max] of [['requestTimeoutMs',1,3600000],['taskTimeoutMs',1,3600000],['maxRetries',0,10],['maxTokens',1,1000000],['concurrency',1,32],['repeat',1,100]] as const){const v=config[key];if(v!==undefined && (!Number.isSafeInteger(v)||v<min||v>max)) throw new Error(key+' 必须为 '+min+'–'+max+' 的整数')}
 for(const m of config.models){if(m.timeoutMs!==undefined && (!Number.isSafeInteger(m.timeoutMs)||m.timeoutMs<1))throw new Error('模型超时必须为正整数');if(m.maxRetries!==undefined && (!Number.isSafeInteger(m.maxRetries)||m.maxRetries<0||m.maxRetries>10))throw new Error('模型重试次数必须为 0–10')}
}
export function budgetFor(model: ModelConfig, config: RunConfig) { return { requestTimeoutMs:config.requestTimeoutMs ?? model.timeoutMs ?? (model.provider==='ollama'?120000:model.provider==='anthropic'?90000:60000), taskTimeoutMs:config.taskTimeoutMs ?? model.timeoutMs ?? 120000,maxRetries:config.maxRetries ?? model.maxRetries ?? (model.provider==='ollama'?1:2) } }

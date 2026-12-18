import type { AttemptResult, TaskResult } from './types.ts'

/** 已返回的失败样本参与评分，中途取消的记录仅供查看调用证据。 */
export function completedAttempts(result: TaskResult): AttemptResult[] {
  if (result.completedSamples === 0) return []
  const attempts: AttemptResult[] = result.attempts?.length ? result.attempts : [result]
  return attempts.filter(a => !a.incomplete && a.failureKind !== 'cancelled' && a.failureKind !== 'budget')
}

export const FAILURE_LABELS = { resource_limit:'资源保护限制', budget:'费用预算阻止', answer_incorrect:'答案未通过', environment:'执行环境不可用', task_timeout:'整题超时', request_timeout:'请求超时', network:'网络连接失败', rate_limit:'服务限流', authentication:'认证或权限失败', protocol:'接口协议错误', provider:'服务端错误', grader:'判定器异常', cancelled:'已取消', truncated:'输出达到上限', tool_limit:'工具轮数耗尽', unknown:'其他失败' } as const
export type FailureKind = keyof typeof FAILURE_LABELS
export function classifyFailure(error: unknown): FailureKind {
 const e=error as {message?:string;status?:number};const s=e?.message ?? String(error)
 if(/资源保护|超过 .*上限/.test(s)) return 'resource_limit'
 if(e?.status===429 || /HTTP 429/.test(s)) return 'rate_limit'
 if([401,403].includes(e?.status ?? 0)||/HTTP (401|403)/.test(s)) return 'authentication'
 if(/安全执行不可用/.test(s)) return 'environment'
 if(/判定器异常/.test(s)) return 'grader'
 if(/任务超时/.test(s)) return 'task_timeout'
 if(/请求超时/.test(s)) return 'request_timeout'
 if(/网络错误|fetch failed|ECONN|ENOTFOUND|CONNECT_TIMEOUT/.test(s)) return 'network'
 if(/取消|cancel|abort/i.test(s)) return 'cancelled'
 if(e?.status && e.status>=500 || /HTTP 5\d\d/.test(s)) return 'provider'
 if(e?.status || /choices|JSON|HTTP 4\d\d|超出请求上限/.test(s)) return 'protocol'
 return 'unknown'
}
export function failureOf(a: AttemptResult): FailureKind | undefined { return a.failureKind ?? (a.error ? classifyFailure(new Error(a.error)) : a.passed ? undefined : 'answer_incorrect') }

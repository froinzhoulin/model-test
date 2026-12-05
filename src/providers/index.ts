import type { ModelConfig } from '../types.ts'
import { AnthropicClient } from './anthropic.ts'
import { MockClient } from './mock.ts'
import { OllamaClient } from './ollama.ts'
import { OpenAICompatibleClient } from './openai.ts'
import type { ChatClient } from './types.ts'

export * from './types.ts'
export { AnthropicClient, MockClient, OllamaClient, OpenAICompatibleClient }

/** 根据配置创建对应的客户端。 */
export function createClient(cfg: ModelConfig): ChatClient {
  switch (cfg.provider) {
    case 'openai':
      return new OpenAICompatibleClient(cfg)
    case 'anthropic':
      return new AnthropicClient(cfg)
    case 'ollama':
      return new OllamaClient(cfg)
    case 'mock':
      return new MockClient(
        cfg.id,
        Number(cfg.params?.passRate ?? 1),
        cfg.params?.flaky === true,
      )
    default: {
      const never: never = cfg.provider
      throw new Error(`未知 provider: ${String(never)}`)
    }
  }
}

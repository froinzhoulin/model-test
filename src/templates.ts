/** 内置模板：init 命令与仓库自带配置都来自这里。 */

export const EXAMPLE_CONFIG = `{
  "models": [
    {
      "id": "gpt-4o-mini",
      "label": "GPT-4o mini",
      "provider": "openai",
      "model": "gpt-4o-mini",
      "baseUrl": "https://api.openai.com/v1",
      "apiKey": "\${OPENAI_API_KEY}",
      "params": { "temperature": 0 }
    },
    {
      "id": "deepseek-chat",
      "label": "DeepSeek V3",
      "provider": "openai",
      "model": "deepseek-chat",
      "baseUrl": "https://api.deepseek.com/v1",
      "apiKey": "\${DEEPSEEK_API_KEY}",
      "notes": "走 OpenAI 兼容协议，只需改 baseUrl"
    },
    {
      "id": "claude-sonnet",
      "label": "Claude Sonnet",
      "provider": "anthropic",
      "model": "claude-sonnet-4-20250514",
      "baseUrl": "https://api.anthropic.com",
      "apiKey": "\${ANTHROPIC_API_KEY}"
    },
    {
      "id": "qwen-local",
      "label": "Qwen 2.5 7B（本地）",
      "provider": "ollama",
      "model": "qwen2.5:7b",
      "baseUrl": "http://127.0.0.1:11434",
      "notes": "需要先 ollama pull qwen2.5:7b"
    }
  ],
  "run": {
    "concurrency": 3,
    "temperature": 0,
    "outputDir": "reports",
    "seed": 20260101
  }
}
`

export const MOCK_CONFIG = `{
  "models": [
    {
      "id": "mock-reference",
      "label": "Mock 参考实现",
      "provider": "mock",
      "model": "mock-reference",
      "notes": "按题集内置脚本作答，用于离线验证流水线与判定器"
    }
  ],
  "run": {
    "concurrency": 4,
    "temperature": 0,
    "outputDir": "reports",
    "seed": 20260101
  }
}
`

export const README = `# 模型能力评测台（model-test）

零依赖的多模型能力评测工具：\`npm install\` 都不需要，Node 22.18+ 直接跑 \`.ts\`。

## 快速开始

\`\`\`bash
# 1. 离线自检：用内置参考实现跑全量题集，应当全部通过
node src/cli.ts run --config config/models.mock.json

# 2. 生成自己的配置
node src/cli.ts init --path config/models.json
#    然后填入 API Key（支持 \${ENV_VAR} 占位符）

# 3. 真跑
set OPENAI_API_KEY=sk-...
node src/cli.ts run --config config/models.json

# 4. 打开报告
start reports\\<runId>\\report.html
\`\`\`

## 五个能力维度

| 维度 | 题数 | 考察点 |
| --- | --- | --- |
| 推理与数学 | 8 | 多步计算、真假话逻辑、约束满足、数列、概率、计数、陷阱题、日期 |
| 指令遵循 | 8 | 严格 JSON、条目数与字数、负向约束、表格/XML/CSV 结构、词数区间 |
| 编码能力 | 9 | deepMerge、LRU、QueryString、变位词、TopK、修 bug、ISBN、DP、Python 版本排序 |
| 长上下文 | 4 | 金针检索、日志聚合、多问题定位、尾部指令 |
| 工具调用 | 5 | 单次调用、参数抽取、多轮链路、并行调用、克制不调用 |

## 判定方式

全部为**确定性判定**，不依赖 LLM 裁判：

- 数值题比对数值（带容差），逻辑题比对关键绑定关系；
- 格式题解析真实 JSON / CSV / XML / markdown 表格结构；
- 编码题把模型产出的代码放进 \`node:vm\` 沙箱（无 require / process / 文件系统）真跑测试用例，按通过率给分；
- 每题按子项加权，支持部分得分。

## 常用命令

\`\`\`bash
node src/cli.ts tasks                       # 列出全部题目
node src/cli.ts tasks --json                # 机器可读
node src/cli.ts doctor                      # 环境自检
node src/cli.ts run -c config/models.json -d reasoning,coding
node src/cli.ts run -c config/models.json --models gpt-4o-mini,claude-sonnet
node src/cli.ts run -c config/models.json --profile business
node src/cli.ts resume --input reports/<runId> -c config/models.json --retry failed
node src/cli.ts report --input reports/<runId>/results.json   # 重新生成 HTML
\`\`\`

## 目录

\`\`\`
src/
  cli.ts            命令行入口
  runner.ts         并发调度、重试、超时、工具循环、增量落盘
  config.ts         配置加载与校验（\${ENV_VAR} 展开）
  providers/        openai 兼容 / anthropic 原生 / ollama / mock
  tasks/            按维度组织的题集
  checkers/         判定器与代码沙箱
  report/           单文件 HTML 报告
\`\`\`

## 说明

- 报告的 HTML 完全自包含（无 CDN、无外链字体），可直接邮件发给别人；
- 所有调用与结果都落在 \`reports/<runId>/\`；逐样本断点、费用账本、最终结果与日志分别保存在该目录；
- 温度默认 0，多次运行结果应稳定；题目文档由固定种子生成，可复现。
`

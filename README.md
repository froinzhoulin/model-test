# 模型能力评测台（model-test）

一个**零依赖**的多模型能力评测工具：不用 `npm install`，Node 22.18+ 直接跑 `.ts`，内置确定性的判分逻辑和单文件 HTML 报告。

新版工作台包含 **67 道日常题、项目修复 4 题、独立留出 7 题、业务留出 10 题，以及六种评测方案、能力与可靠性分析、历史记录和 CSV / JSON 导出**。报告保留原始逐题分数，同时展示维度均衡分、采样通过率、不稳定题占比、调用失败率、按题自助区间与同题配对差值。[查看评分方法与结论限制](docs/evaluation-methodology.md)。

- **三种协议一个接口**：OpenAI 兼容（含 DeepSeek、通义、vLLM 等）、Anthropic 原生、本地 Ollama。
- **不靠 LLM 当裁判**：数值、结构、格式、代码执行全部可程序化验证，同一输入得到同一分数。
- **代码是真的跑**：JavaScript 在受限 Node 子进程中执行并保护评分函数；Python 在 Wasmtime / WASI 中执行，由父进程判分，无需 Docker。
- **报告离线可看**：单文件 HTML，无 CDN、无外链字体，矩阵 + 雷达 + 逐题明细，可直接转发。

### 界面预览

![工作台控制台](docs/previews/workbench.png)

![能力与可靠性分析报告](docs/previews/analysis-report.png)

---

## 审核修复与执行环境

模型调用、试连和模型列表发现会拒绝 HTTP 重定向。请填写服务商的最终接口地址。修改名称会保留自定义请求头，更换接口地址或协议需要重新提供凭据。判分使用原始回答，保存到执行日志、原始记录、结果 JSON 和 HTML 报告的副本统一隐藏已知密钥与敏感工具参数。历史原始文件保留原样。报告接口校验真实路径，并拒绝目录联接和符号链接。

| 运行资源 | 当前上限 |
| --- | --- |
| 模型或模型列表响应 | 2 MiB，按实际收到的解码字节计数。模型请求体最多 8 MiB |
| 单次采样 | 模型与工具数据合计 4 MiB，每轮最多 16 次工具调用 |
| 单次评测 | 最多 200 个模型、10,000 次采样，记录预算 32 MiB。达到记录预算会停止新调用并保存部分报告 |
| 代码判分（Windows x64 / Linux / macOS） | 最多 2 个异步判分子进程。JavaScript 内存限额 128 MiB（Windows 由 Job Object 限制提交内存；Linux/macOS 由父进程定时检查 RSS 并在进程内校验），Python 由 WASI 线性内存与 RSS 监控限制。单进程输入和合计输出各最多 1 MiB |

Windows x64 首次代码判分会使用系统自带的 .NET Framework C# 编译器，从项目源码构建 Windows Job 辅助程序，保存在 `.runtimes/windows-sandbox/`；Linux 与 macOS 使用 Node 权限模型、独立进程组、超时/输出限制与父进程 RSS 内存监控。隔离器不可用时会先做启动探针，相关编码题标记为环境失败并跳过模型请求。控制台只保留最近 12 条结果摘要与累计分数，完整明细在打开报告时读取。历史列表使用 `summary.json`，报告变化后会重建摘要。

Python 编码题使用项目内的 Wasmtime + CPython WASI。Windows x64、Linux x64/arm64 与 macOS x64/arm64 首次运行 `npm run setup:python` 安装固定版本，随后运行 `npm run verify:sandbox` 验收；无需 Docker、WSL 或系统 Python。缺少运行时或校验失败时记录环境错误，不调用该题模型 API。运行报告记录 Python、Wasmtime 版本和文件 SHA-256。详见 [Python 无 Docker 运行说明](docs/python-wasi.md)；先前修复保留在 [历史审计记录](docs/audit-fixes-2026-10.md)。

## 快速开始

```bash
# 克隆仓库（无需 npm install，Node 22.18+ 原生运行 .ts）
git clone https://github.com/froinzhoulin/model-test.git
cd model-test

# 首次准备 Python 编码题的运行环境（Windows x64 / Linux x64·arm64 / macOS x64·arm64，下载约 29 MB）
npm run setup:python
npm run verify:sandbox

# 0. 环境自检（Node 版本、Python、题集、配置）
node src/cli.ts doctor

# 1. 离线自检：用内置参考实现跑全量题集，隔离运行时齐备时应当 67/67 全绿
node src/cli.ts run -c config/models.mock.json

# 2. 不需要任何 API Key 也能先看报告长什么样（三个不同水平的模拟模型）
node src/cli.ts run -c config/models.demo.json

# 3. 或者用网页控制台：浏览器里配模型、试连、直接开跑
node src/cli.ts serve                   # → http://127.0.0.1:43131/

# 4. 也可以用命令行：生成配置并填 Key
node src/cli.ts init                    # → config/models.json
set OPENAI_API_KEY=sk-...               # PowerShell: $env:OPENAI_API_KEY="sk-..."
node src/cli.ts run -c config/models.json

# 5. 打开报告（命令行模式）
start reports\<runId>\report.html
```

`config/models.mock.json` 和 `config/models.demo.json` 里的模型是 `provider: "mock"`，只回放题集内置的答案，**不联网**，用来验证流水线本身没问题。

### 测试管理后台

控制台采用左侧导航，分为测试概览、模型管理、新建测试、运行监控、运行记录、模型选型和回归比较。导航在同一页面内切换，保留测试配置、分析筛选与滚动位置，支持浏览器前进后退；桌面侧栏可折叠，窄屏使用抽屉导航。界面资源均由本地服务提供，无需安装前端依赖或连接 CDN。

模型管理支持按名称、模型名或接口搜索，按供应商协议筛选，并在弹窗中新增、编辑和拉取完整模型列表。新建测试页实时计算模型数、题目数与采样总数，启动后自动切换到运行监控。

新建测试页支持保存、加载、更新、重命名和删除测试模板（最多 100 个，存于配置文件的 `presets` 字段）。模板仅保存模型编号、测试范围、种子、采样次数与运行预算，不复制密钥或接口地址；删除了被引用的模型时会明确提示，需重新选择后才能启动。表单草稿按配置文件在当前浏览器中隔离保存，刷新后自动恢复，也可点击「重置草稿」。

运行记录可按每页 12 / 24 / 50 条翻页，搜索全部有效历史记录，并按模型、日期和实测 / 模拟数据筛选。支持打开报告、下载日志和「复制为新测试」。复制沿用原报告的测试范围和全局运行参数，模型连接及供应商参数使用当前配置；旧报告未记录的参数会明确提示。选型和回归比较页可继续加载更早的记录，刷新列表仍保留已选择的旧记录。

同一个控制台服务只允许一次评测运行，重复启动请求会被拦截；最近 50 个带请求编号的启动请求在进程内去重。模型和模板编辑按配置文件串行提交，先将完整内容写入同目录临时文件并同步，再原子替换；Windows 短暂占用时有限重试，失败时保留原配置并清理临时文件。以上并发保护作用于同一个服务进程。

### 查看执行日志

开始评测后，运行页的「执行日志」按时间显示模型、题目、采样次数、调用轮次、HTTP 状态与重试、工具名称及参数、工具返回值、耗时和判分结果。可以按模型或「工具调用 / 推理说明 / 错误与失败」筛选，点开一条记录查看详情。

推理说明只保存接口实际返回的可读内容：OpenAI 兼容接口的 `reasoning_content`、Anthropic 的 `thinking` 文本块和 Ollama 的 `message.thinking`。不改变评测提示词或自动开启推理模式；接口未返回时会明确提示。当前接口为非流式，文本在该轮响应返回后显示。签名和加密思考块仅用于协议往返，不进入报告。

每次运行自动写入 `reports/<runId>/events.jsonl`，可在运行页下载；历史报告的逐题详情保留推理说明、工具参数和结果，超时或失败前已完成的步骤也会保留。网页最多保留最近 500 条，服务器缓存最近 300 条，较早事件可下载查看。日志隐藏已配置的 API 密钥及常见 JSON 敏感字段；单项文本最多 16,000 字符、每事件详情最多约 24,000 字符，超限明确标记截断。日志随对应运行目录采用现有的软件内清理策略。

---

## 五个能力维度（共 67 题）

| 维度 | 题数 | 具体考察 |
| --- | --- | --- |
| 推理与数学 | 15 | 多步计算（产能×良率）、真假话推理、约束满足排期、数列、不放回概率、素数计数、平均速度陷阱、日期推算 + **逻辑网唯一解、排期链式约束、同余条件计数、0/1 背包最优** + **七人七位排班唯一解、固定订货成本下最优采购计划** |
| 指令遵循 | 15 | 严格 JSON、条目数与字数、负向约束 + 固定开头、markdown 表格结构、XML、英文词数区间、多句固定前缀、JSON→CSV 引号转义、多轮修订、校准（承认不确定）+ **严格嵌套 JSON、行级格式约束** + **规则优先级报销审批 JSON、多轮修订公告** |
| 编码能力 | 15 | deepMerge、LRU 缓存、QueryString 解析、变位词分组、TopK 并列规则、修 bug、ISBN 校验、DP 最少硬币、Python 版本号排序、修边界 bug + **带 TTL 的 LRU、整数表达式求值器** + **模板字符串渲染器、LFU 缓存** |
| 长上下文 | 10 | 360 条工单里的金针检索、220 行日志的 `level=ERROR` 聚合、多问题定位、尾部指令、10 万字符文档加压 + **长文档多针检索、长日志多条件聚合** + **多文档冲突裁决、双日志关联统计** |
| 工具调用 | 12 | 单次调用、自然语言→工具参数抽取、两轮依赖调用链、一轮内并行调用、不该调工具时的克制、工具报错后自我修复、三跳工具链 + **报错后修正重试、三跳串联汇总** + **五跳依赖链与瞬态重试、工具输出提示注入与只读克制** |

### 难题（`hrd-*`）

前 35 道题里 94% 是所有模型都能过的，存在明显的**天花板效应**。`hrd-*` 这 12 道题就是来打掉天花板的：

- **唯一解类**：六人六岗的逻辑网、五事件五时段的排期链 —— 生成器先造一个真解，再用**暴力枚举全部排列**确认解唯一，不唯一就继续加线索；
- **组合优化类**：0/1 背包枚举全部子集取最优值，且要求最优解唯一；
- **数论类**：多组同余条件的计数，逐个整数暴力判定；
- **长链类**：三跳工具链、工具报错后自己改参数重试；
- **工程类**：带 TTL 的 LRU、整数表达式求值器，由单元测试判分。

这些题的期望答案**没有一个是写死的**，全部由题目文件里的暴力参考解算器算出来（`src/tasks/hard.ts`）。

### 进阶难题（`adv-*`）

`src/tasks/advanced.ts` 新增 10 道五维各 2 题的进阶难题，全部随运行种子变化：七人七位约束排班唯一解、固定订货成本最优采购计划、规则优先级报销审批 JSON、多轮修订公告、模板渲染器、LFU 缓存、多文档冲突裁决、双日志关联统计、五跳工具链与瞬态重试、工具输出提示注入与只读克制。`challenge` 方案会自动包含它们，`full` 方案共 67 题。

### 业务留出题集（`--profile business`）

`src/tasks/business.ts` 提供 10 道原创业务任务，五个维度各 2 题，默认不混入 `full`、`quick` 或 `challenge`：盈亏平衡与税额计算、报销字段提取、多版本审批覆盖、折扣按权重分摊、总账聚合、合同生效版本裁决、银行流水重复项核对、费用审批顺序、供应商核验，以及支付超时后的幂等查询。数值与单据随种子变化，所有结果都通过确定性程序检查或受限代码测试判分。

这是公开的本地业务留出题集，不包含真实客户数据，也不能单独证明模型能完成开放式的企业流程。建议把它作为调参结束后的业务工作流回归检查，并与自己的私有数据处理评测分开记录。

### 参数化与种子

难题按运行种子（`run.seed`，默认 `20260101`）生成：数字、人名、规模、约束都会随种子变，
换一次运行就是一套新题，模型没法靠记忆蒙混过去。固定种子则完全可复现。

```bash
node src/cli.ts run -c config/models.json --seed 20260202
```

长上下文题目的文档由固定随机种子（`mulberry32`）生成，保证可复现、可对比；这些固定文档不会随 `--seed` 变化，当前 67 题中随运行种子变化的是 12 道 `hrd-*`、4 道 `app-*` 和 10 道 `adv-*` 共 26 道题；`adv-x01/x02` 的长上下文文档也随运行种子生成。

---

## 判分方式

新增五道 `app-*` 应用题：库存对账、缺失订单信息处理、乱序事件重放、通知冲突与证据选择、先读取再提交的工具流程。它们仍是可程序验证的受控任务，尚不等于大型真实仓库开发或开放式 Agent 任务。

每题由若干**子判定**组成，得分为通过子项数占比，支持部分得分；全部子项通过才算 `passed`。

| 类型 | 做法 |
| --- | --- |
| 数值 | 归一化后**比数值**而不是比字面量：`2/5 ≡ 4/10 ≡ 0.4 ≡ 40%`；`\frac{2}{5}`、`1,910`、全角数字都能识别 |
| 语境 | 「答案不是 2/5，而是 3/10」不会被判成命中 2/5；否定标记在数字前后都拦得住 |
| 结构 | 真解析 JSON / CSV（含引号转义）/ XML / markdown 表格，比对键集合、列数、行数 |
| 文本约束 | 中文字数、英文词数、行数、前缀、禁用词、必含词、**干扰项**（答案里混进别的候选即判错） |
| 代码 | 抽代码块 → 沙箱执行 → 跑断言，按用例通过率计分 |

### 答案协议

需要给出数值 / 短文本答案的题目统一要求最后一行输出：

```
答案：X
```

判定器**只解析这一行**；找不到协议行时才退回最后一行、再退回全文（这样历史数据仍可重判）。
这一层是为了解决子串匹配的老毛病：它既认不出等价写法（`\frac{2}{5}` 曾被判 0 分），
也拦不住否定句（「不是 1910，而是 2000」曾被判满分）。

想看新旧判定器的差异：

```bash
node src/cli.ts rejudge --input reports/<runId>     # 同一批模型输出，重算一遍并列出差异
node scripts/grader-matrix.ts                        # 构造用例的新旧对照表
```

详见 [docs/judger-upgrade.md](docs/judger-upgrade.md)。

**反向校验**：测试里有一条用例把每道题都喂空回答，要求得分必须 < 1，防止出现「永远判对」的假绿；
另有两族对抗用例专门盯「错误答案里含正确答案 token」与「等价写法不得误杀」。

---

## 命令

三种方案可在网页中选择，也可通过命令行运行：

```bash
node src/cli.ts run -c config/models.demo.json --profile quick
node src/cli.ts run -c config/models.mock.json --profile full --repeat 3 --seed 777
node src/cli.ts run -c config/models.mock.json --profile challenge
node src/cli.ts run -c config/models.mock.json --profile business
node src/cli.ts tasks --profile business
node src/cli.ts analyze --input reports/<runId>
```

`quick` 每个维度选 2 题，用于试跑；`full` 覆盖全部 67 道日常题；`challenge` 包含困难题、进阶难题与应用题；`holdout`、`project` 与 `business` 分别运行各自的独立题集。每次运行自动写出 `analysis.json`，报告中的分析表支持 CSV 下载。网页默认每题采样 3 次，命令行保持原有默认值 1；种子、方案、计划题目列表与题集版本会记录在结果中。重复采样会增加调用量；工具题与重试可能产生更多网络请求。

```
node src/cli.ts run       跑评测并生成报告
node src/cli.ts resume    断点续跑，或重跑失败/指定样本
node src/cli.ts serve     启动本地网页控制台（配置模型 / 试连 / 开跑）
node src/cli.ts tasks     列出题集（--json 机器可读）
node src/cli.ts report    从 results.json 重新生成 HTML
node src/cli.ts rejudge   用当前判定器重判历史运行，输出新旧分数对比
node src/cli.ts calibrate 依据实测通过率校准题目难度
node src/cli.ts analyze   从已有结果生成能力分析 JSON
node src/cli.ts regress   回归门禁（对比基线与新运行分数）
node src/cli.ts init      生成配置模板
node src/cli.ts doctor    环境与题集自检
```

`run` 常用参数：

```bash
-c, --config <path>        配置文件
    --models <a,b>         只跑指定模型 id
-d, --dimensions <a,b>     只跑指定维度：reasoning,instruction,coding,context,tools
    --tasks <id,id>        只跑指定题目
    --concurrency <n>      并发度
    --temperature <t>      覆盖温度
    --repeat <n>           每题采样 n 次，统计 pass@1 / pass@n
    --seed <n>             题目生成种子（换种子即换一套参数化难题）
    --split                额外为每个模型单独导出一份 HTML
-o, --out <dir>            报告根目录
```

例：只跑两个模型的推理和编码，并发 8：

```bash
node src/cli.ts run -c config/models.json --models gpt-4o-mini,deepseek-chat -d reasoning,coding --concurrency 8
```

例：每题采样 3 次，把「不稳定」和「不会」分开看：

```bash
node src/cli.ts run -c config/models.json --repeat 3
node src/cli.ts calibrate --input reports/<runId>   # 按实测通过率校准难度标签
```

---

## 配置

```json
{
  "models": [
    {
      "id": "deepseek-chat",
      "label": "DeepSeek V3",
      "provider": "openai",
      "model": "deepseek-chat",
      "baseUrl": "https://api.deepseek.com/v1",
      "apiKey": "${DEEPSEEK_API_KEY}",
      "params": { "temperature": 0 }
    }
  ],
  "run": { "concurrency": 3, "temperature": 0, "outputDir": "reports", "seed": 20260101 }
}
```

- `provider`：`openai` / `anthropic` / `ollama` / `mock`
- `apiKey` 支持 `${ENV_VAR}`，启动时展开；引用了未设置的变量会直接报错，不会静默发空 Key
- `baseUrl` 决定实际端点：OpenAI 兼容填到 `/v1`，Anthropic 填到根域（自动拼 `/v1/messages`），Ollama 填根地址（自动拼 `/api/chat`）
- 其他模型专有参数（`top_p`、`max_tokens`、`reasoning_effort` 等）直接写进 `params`，会原样并入请求体
- `pricing` 可选：`currency`、`inputPerMillion`、`outputPerMillion` 和可选的 `cachedInputPerMillion`（缓存命中输入单价；未配置时按标准输入价估算）

---

## 成本控制与协议兼容

- **限流与重试**：收到 429/503 时优先遵循 `Retry-After`（支持秒数与 HTTP 日期，单次最长等待 120 秒），并让同一供应商 origin 的其他请求共享冷却时间。`--provider-concurrency <n>` 或配置里的 `run.providerConcurrency`（1–32）可限制同一供应商接口的并发请求数，未设置时不额外限制。
- **参数兼容**：若供应商因模型不支持某参数返回 400（例如推理模型拒绝 `temperature`、要求用 `max_completion_tokens` 代替 `max_tokens`，或 thinking 模式限制温度），适配器会自动移除或改名该参数并重试，后续请求记住调整；调整记录写入执行日志和逐题记录。`params` 中显式设置的 `tool_choice` 不会被默认的 `auto` 覆盖。
- **费用上限**可通过 `--max-cost <n>`、`run.maxCost` 或控制台设置。所有参评模型须配置同一币种的 `pricing`。剩余额度不足以预留下一次请求时，评测停止发起新请求，保留已完成的样本，并在 `results.json` 中记录 `stopReason`。
- **请求的输出上限**优先采用运行配置，其次采用模型配置。启用费用控制且两处都未设置时，OpenAI 兼容接口默认发送 4096，Anthropic 和 Ollama 默认发送 2048。若接口拒绝上限，适配器不会改发无限制请求。若回报的输出量超限，评测按回报用量记账并停止新请求。输入令牌数是估算值，实际账单仍以供应商为准。
- **发起前预留**按输入估算、所有候选的输出上限和 HTTP 重试次数计算，计入其他在途请求的预留。返回有效用量后按实际用量结算并退回差额。明确未计费的 4xx/429 释放预留。网络中断、5xx 或响应缺失用量时保守记账，即使重试成功也保留前次未知费用，金额在 `results.json.costControl`、分析报告与日志中单列。
- **启动前估算**：控制台预检会返回按题面字符数、典型输出与输出令牌上限计算的粗估费用区间；估算不含工具多轮、失败重试与缓存优惠。报告中的估算费用在配置 `cachedInputPerMillion` 后按该单价计算缓存命中 token，否则按标准输入价估算。

---

## 断点续跑与按样本重试

每个“模型 × 题目 × 采样序号”在完成后立即原子写入 `checkpoint-samples/`，费用账本与不可变运行指纹写入 `checkpoint.json`。人工停止、费用上限或进程中断后，可复用原 `runId` 和目录继续：

```bash
# 默认只补缺失样本；并发可按当前机器调整
node src/cli.ts resume --input reports/<runId> -c config/models.json

# 只重跑已保存的失败、超时、限流等异常样本
node src/cli.ts resume --input reports/<runId> -c config/models.json --retry failed

# 只重跑第 2、4 次采样；序号从 1 开始
node src/cli.ts resume --input reports/<runId> -c config/models.json --samples 2,4

# 调高续跑后的费用上限
node src/cli.ts resume --input reports/<runId> -c config/models.json --max-cost 25
```

同一运行目录一次只允许一个评测或续跑进程写入。续跑从当前配置文件读取最新密钥，并校验运行代码、题面哈希、模型身份、采样参数与费用币种。这些内容变化时需新建运行。`concurrency` 和 `maxCost` 可单独调整。续跑保留原启动时间、事件序号、已完成样本和累计费用，重新生成的报告仍写回原目录。

默认只补缺失样本。`--retry failed` 只重跑已保存的失败样本，与 `--samples` 合用时取交集。取消的尝试保留诊断记录，不计入已完成数，也不会覆盖原样本。计划中仍有缺失样本时，检查点保持 `stopped`，可再次执行默认续跑补齐。

---

## 判分质量门禁

```bash
npm run gate:graders
```

门禁覆盖日常、留出、项目和业务题集的多个种子。参考实现须稳定获得满分，所有正例和负例的分数都必须是 [0, 1] 内的有限数，且仅满分时 `passed` 为真。负例包括空答、空白、哨兵、题面回显、工具证据缺失、严格 JSON 尾随垃圾、纯数字与分数相邻错值。门禁还会检查参数化题面是否随种子改变。CI 在 `npm test` 后执行该门禁。

---

## 网页控制台

```bash
node src/cli.ts serve                       # http://127.0.0.1:43131/
node src/cli.ts serve --port 8080 -c config/models.json
```

不用手改 JSON，也不用记命令：

- **配置模型**：选协议 → 填 baseUrl（自动带默认值）→ 填 Key → 点「拉取列表」从供应商读取可用模型名 → 保存。写回的是同一份 `config/models.json`，命令行与网页共用。
- **试连**：发一条极短请求，直接显示延迟与返回内容，失败给出具体原因（`ECONNREFUSED`、401、超时）。
- **发起评测**：勾模型、勾维度、设并发和温度 → 开始。进度条、逐条结果、各模型总分实时刷新；完成后给全量报告与每个模型专属报告的链接。
- **题集管理**：在「题集管理」查看内置题集的题目内容、工具与判定方式，也可以新建空白题集或导入 JSON 题集；新建和导入的题集都可以继续添加、编辑、删除和上下移动题目。导入题集只支持声明式判定（`exact`、`oneOf`、`contains`、`regex`、`json`、`number`），不会执行文件中的代码，保存在配置文件的 `taskSets` 字段中；自定义题集可在新建测试的「测试方案」中选择，或在命令行使用 `--profile custom:<题集id>`。
- **停止**：已发出的调用会跑完，未开始的不再发起，报告只含已完成的题目。
- **安全**：只监听 `127.0.0.1`；校验 Host 头防 DNS rebinding；密钥只回传尾号 `••••1234`，从不回传明文。

> `config/models.json` 已加入 `.gitignore`：**用控制台填过 Key 之后，这个文件含有明文密钥**。

页面分两栏：左侧是模型列表（每个模型带试连 / 编辑 / 删除），右侧是评测设置、实时进度与结果汇总。

---

## 产物

每次运行落到 `reports/<runId>/`：

```
report.html              全量报告：概览 + 每个模型一个独立视图
report-<modelId>.html    单模型报告（加 --split 时生成，可单独发给别人）
results.json             完整结果（含每次调用的时延、token、对话往返）
raw.jsonl                按最终结果原子重建；逐样本断点位于下一项
checkpoint.json          计划指纹、状态、控制参数与费用账本（不含密钥）
checkpoint-samples/      每个模型/题目/采样序号的独立原子结果
```

### 定时清理

清理在软件内部自动执行：每次开始评测时检查一次；网页控制台启动时检查一次，持续运行期间每 24 小时再检查一次。默认清理超过 30 天的运行目录，同时至少保留最近 10 次；包含 `human-reviews.json` 的运行始终保留。只识别 `reports/`（或配置中的 `run.outputDir`）下带运行标记的日期目录。

手动预览：`npm run cleanup`。手动执行：`npm run cleanup -- --apply`。手动命令可用 `--days 60 --keep 20` 调整保留规则。软件关闭期间不运行后台进程，下次启动时会补做检查。

### 报告结构：不同模型，不同报告

**概览**（`#view-overview`）负责横向比较：

- **得分矩阵**：行是模型、列是题目，颜色越深分越高，斜纹表示未满分，末尾一列是该模型总分
- **题目区分度**：这批题对被测模型的信息量 —— 标出「所有模型都满分（信息量 0）」「所有模型都没通过」「真正分开了模型」，并按实测平均分给出难度建议。评测自身的局限在这里是可见的，而不是藏在总分里
- **综合排行**：总分、通过数、逐维度得分条，以及每个模型的最强/最弱维度
- **横向对比**：同一坐标系下的五维雷达 + 分维度条形图

**每个模型一个独立视图**（`#view-m-<modelId>`），点顶部导航或任何模型名即可进入：

- 专属页头：大号总分、排名、通过数、令牌、耗时、与最高分的差距
- 结论条：最强维度 / 最弱维度 / 维度落差
- 能力剖面：本模型的雷达图，虚线叠出本场最佳模型做参照
- 各维度得分：得分条 + 与本场最佳的差值（±pt）+ 通过数
- 逐题明细：按维度分组，每行显示状态、得分、耗时、判定说明

视图用 URL hash 切分，所以**每个模型都有自己的可分享地址**：

```
report.html#view-m-gpt-4o-mini      → GPT-4o mini 的专属报告
report.html#view-overview           → 全部模型对比
```

交互：按维度筛选矩阵列、只看未通过、点任意单元格看完整提示词与模型原始输出、`Esc` 关闭抽屉、打印样式；全部视图与交互都不依赖网络。

---

## 加一道题

在 `src/tasks/<维度>.ts` 里加一个对象即可：

```ts
{
  id: 'rsn-009',
  dimension: 'reasoning',
  title: '新题目',
  difficulty: 2,
  prompt: '……',
  check: combine([containsNumber(42)]),   // 或自定义 (ctx) => CheckOutcome
  mock: [{ assistant: '42' }],            // 参考实现，离线自测用
}
```

`mock` 是必需的：`validateTaskSet` 会检查它，`run -c config/models.mock.json` 用它验证你的判定器没写错。

---

## 已知边界

- **不支持流式**：评测只关心最终答案，非流式实现更简单可控。
- **执行隔离边界**：Windows x64 使用 [Windows Job](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) 限制判分子进程的提交内存、进程数和生命周期；Linux 与 macOS 使用独立的 POSIX 进程组、父进程 RSS 监控、超时与输出上限。JavaScript 在两类平台都继续使用 [Node 权限模型](https://nodejs.org/download/release/v24.21.0/docs/api/permissions.html) 与 VM；Python 继续使用 WASI 能力隔离和 128 MiB 线性内存上限。Node VM 与权限模型不是完整的操作系统沙箱，面向敌对代码仍应在专用隔离环境中运行。
- **Python 兼容性**：安装脚本支持 Windows x64、Linux x64/arm64 与 macOS x64/arm64（Unix 解压 Wasmtime 归档需要系统 `tar`）；WASI 构建只提供部分标准库，不支持直接使用宿主 `pip` 包、网络、子进程或文件读写。适用于当前的纯函数算法题。缺少运行时会标记环境失败，不回退到宿主 Python；`MODEL_TEST_PYTHON` 不再使用。
- **`temperature` 默认 0**：追求可复现，不代表模型厂商的默认行为。
- **调用失败按 0 分计入**：网络中断、限流、鉴权错误不区别于答错，都会拉低总分；报告里用「N 次调用失败」单列标注，比较不同模型时请留意这一列。
- **超时与停止**：系统取消本地 HTTP 请求、排队判分及活动判分子进程。上游服务已经收到的请求是否继续处理，由供应商决定。
- 长上下文题会消耗较多 token，想省钱就 `-d reasoning,coding,instruction,tools` 跳过 `context`。

---

## 目录

```
src/
  cli.ts            命令行入口与终端汇总
  runner.ts         并发调度、超时、重试、工具多轮循环、重复采样、增量落盘
  config.ts         配置加载、${ENV} 展开与校验
  types.ts          全局类型与报告数据契约
  rejudge.ts        用当前判定器重判历史运行，新旧分数对比
  providers/        openai 兼容 / anthropic / ollama / mock + 统一接口
  checkers/         判定器组合、答案协议与等价判定、代码沙箱（受限 Node 与 Python WASI）
  tasks/            五个维度的题集与题集校验
  report/           单文件 HTML 报告（styles.ts 视觉系统 + html.ts 渲染）
  console/          网页控制台服务端（配置 CRUD、试连、发起评测、静态报告）
  templates.ts      init 用的配置模板
web/
  console.html      测试概览、模型管理、测试配置、监控与历史页面
  console.js        控制台交互、运行计划与增量日志
  admin.css         管理后台共用样式与响应式布局
  admin.js          左侧导航、页面切换与状态栏
  selection.js      模型选型与评分权重
  compare.js        回归比较与变化筛选
scripts/
  serve-report.ts   只读预览服务器（调试用，非产品功能）
  grader-matrix.ts  判定器新旧对比表（构造用例）
  verify-hard.ts    参数化难题自检（多种子跑参考实现 + 反记忆检查）
  setup-python-wasi.ts 安装并校验项目内 Python WASI 运行时
  verify-sandbox.ts Python 真实执行与隔离验收（环境缺失时失败，不跳过）
docs/
  judger-upgrade.md 判定器升级说明：问题、根因、改法、验证
tests/
  engine.test.ts      题集自洽、空回答不得满分、端到端全绿、报告结构断言
  adversarial.test.ts 逐题「似是而非的错误答案」不得满分、错误答案含正确 token、等价写法不得误杀、沙箱逃逸、报告 XSS
  grader.test.ts      答案协议、LaTeX 归一化、数值等价、否定检测的单测
  hard.test.ts        参数化难题：多种子参考实现全过、题面随种子变化、协议齐备
  repeat.test.ts      重复采样与 pass@1/pass@n、重判、区分度视图、难度建议
  providers.test.ts   三个适配器打本地桩服务器的协议映射、重试、超时
  report-dom.test.ts  用假 DOM 执行报告内联脚本（视图路由、抽屉、筛选、Esc）
  console.test.ts     控制台 API：配置 CRUD、密钥脱敏、试连、网页发起评测、并发拦截、Host 校验
```

---

## 已验证到什么程度

`npm test` 执行完整自动化回归，具体用例数量以当次输出为准。Python 未安装时相关集成测试会明确跳过；`npm run verify:sandbox` 是不允许跳过的严格验收，CI 会先安装运行时再执行这两项检查。

| 范围 | 验证方式 |
| --- | --- |
| 全部题目的判定器 | 参考实现必须满分（防漏判）；逐题错误答案必须不得满分（防误判） |
| 判定器本身 | 答案协议定位、LaTeX/全角/千分位归一化、`2/5 ≡ 4/10 ≡ 0.4 ≡ 40%` 的等价判定、否定句前后两种语序的拦截（`tests/grader.test.ts`） |
| 对抗用例 | 新增一族「错误答案里含正确 token」与一族「等价写法不得误杀」 |
| 参数化难题 | 三个种子下参考实现全部满分、题面随种子变化、答案协议齐备（`tests/hard.test.ts`） |
| 重复采样 | `pass@1` / `pass@n` 聚合、不稳定模型与不会做的区分、重判一致性 |
| 报告 | 结构完整、单元格数正确、区分度视图分类正确、内联脚本在假 DOM 里真实执行（视图路由、点单元格开抽屉、维度筛选、只看未通过、Esc）、输出里的 HTML 被转义 |
| 代码沙箱 | 逃逸探测（用 `test.constructor` 去拿宿主 `process`）必须失败；死循环必须被超时中断 |
| 三个 provider 适配器 | 本地 HTTP 桩服务器校验路径、鉴权头、请求体字段、工具往返、5xx 重试、超时 |
| 网页控制台 | 真起服务、真发请求：配置增删改写回文件、密钥只回传尾号、试连成功/失败、网页发起评测并产出可访问报告、并发运行被拒、非本机 Host 被拒 |

**尚未验证**：

- **真实厂商端点**。适配器只对桩服务器验证过协议形状，首次接入建议先跑单题探活：
  ```bash
  node src/cli.ts run -c config/models.json --tasks rsn-001 --models gpt-4o-mini
  ```
- **类型检查**。本项目零依赖（没有 `typescript` 依赖），跑的是 Node 原生类型剥离，
  它只检查语法不检查类型。要做类型检查需自行 `npm i -D typescript && npx tsc --noEmit`。

**已知局限**：这套题集现在能可靠地回答「这个模型是不是明显不行」，但**排不出强模型的先后** ——
判分已经修好了，但题目的区分度还得靠加难题与实测校准来提升。
报告里的「题目区分度」区块会直接告诉你这一轮有多少题其实没在区分模型。

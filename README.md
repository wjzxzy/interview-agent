# interview-agent · AI 模拟面试官

基于 **TypeScript + LangGraph + DeepSeek** 的多 Agent 模拟面试应用：输入目标岗位 JD，面试官按考察方向从题库选题提问，候选人作答后评分官按 rubric 打分、针对薄弱点自动追问，结束后输出评估报告；每场面试的薄弱点会被记住，下一场重点复测。

有 **网页版（Next.js）** 和 **命令行版** 两个入口，共用同一套 LangGraph 图。

## 功能特性

- **多 Agent 流程图**：`loadMemory → analyzeJd → retrieveBank → askQuestion → humanAnswer → scoreAnswer → (追问 | 报告)`，用 LangGraph `StateGraph` 编排
- **真人输入**：`interrupt` 暂停 + `Command({ resume })` 恢复，支持多轮中断续跑
- **可选 Postgres 持久化**：配置 `DATABASE_URL` 后自动切换为 `PostgresSaver`（存档进库，服务重启/多实例/Serverless 不丢）且记忆改存 `interview_sessions` 表；不配置则回退本地模式（`MemorySaver` + `data/memory.json`），本地开发零依赖
- **结构化评分官**：Zod 定义 `{ score, strengths, weaknesses, followUpHint }`，`withStructuredOutput` 直接返回对象，追问节点读取 `weaknesses` 和 `followUpHint`
- **条件边 + 循环**：过关（≥7 分）或满 3 轮结束，否则带着薄弱点回到面试官追问
- **题库 RAG**：`data/question-bank.json` 20 道 AI 应用开发高频题，按考察方向 + 历史薄弱点检索最相关的 3 道，参考出题并在页面标注引用（`ts-01 · TypeScript`）
- **跨场次薄弱点记忆**：每场结束把得分与薄弱点写入 `data/memory.json`，下一场开场显示历史记忆，出题节点优先复测
- **SSE 流式 + 执行轨迹面板**：`graph.stream(streamMode: "updates")` 每跑完一个节点就推送一条轨迹事件，网页右侧实时显示节点、得分、题库命中
- **完整页面**：开场表单（级别 / JD / 历史记忆）→ 聊天气泡 + 评分卡 → Markdown 评估报告 + 完整问答记录

## 技术栈

TypeScript 7 · Next.js 16（App Router）· React 19 · @langchain/langgraph 1.x · @langchain/core · @langchain/deepseek · @langchain/langgraph-checkpoint-postgres + pg（可选持久化）· Zod 4 · react-markdown + remark-gfm · tsx

## 流程图

```mermaid
flowchart LR
  START([START]) --> loadMemory[读取历史记忆<br/>loadMemory]
  loadMemory --> analyzeJd[岗位分析<br/>analyzeJd]
  analyzeJd --> retrieveBank[题库检索 RAG<br/>retrieveBank]
  retrieveBank --> askQuestion[面试官出题<br/>askQuestion]
  askQuestion --> humanAnswer[等待回答 interrupt<br/>humanAnswer]
  humanAnswer --> scoreAnswer[评分官打分<br/>scoreAnswer]
  scoreAnswer -->|未过关且未到 3 轮| askQuestion
  scoreAnswer -->|过关或到 3 轮| writeReport[生成报告 + 写记忆<br/>writeReport]
  writeReport --> END([END])
```

## 快速开始

环境要求：Node.js 20+（开发用 22），DeepSeek API key。

```bash
npm install

# 配置 key：根目录 .env
#   DEEPSEEK_API_KEY=sk-xxxx
#   DATABASE_URL=postgresql://user:pass@host:5432/db?sslmode=require   # 可选，不填=本地模式

npm run dev        # 网页版 → http://localhost:3000
npm run s5         # 命令行版 → 结束后报告存到 reports/

# 生产构建与本地启动
npm run build && npm run start
```

学习阶段的小脚本 `npm run s0` ~ `s4` 保留在 `src/s0-hello.ts` ~ `s4-scorer.ts`，对应从调用模型到结构化评分的逐步演化。

## 目录结构

```
面试模拟/
├─ data/
│  ├─ question-bank.json      题库（20 题，含考点）
│  └─ memory.json             本地模式下的跨场次记忆（运行时生成，已 gitignore；配了 DATABASE_URL 则不用它）
├─ reports/                   命令行版生成的评估报告（markdown）
├─ src/
│  ├─ s0-hello.ts ~ s4-scorer.ts   学习过程存档
│  ├─ s5-cli.ts               命令行入口
│  ├─ app/
│  │  ├─ layout.tsx / page.tsx     页面外壳与聊天主界面（"use client"）
│  │  ├─ globals.css               全站样式
│  │  ├─ icon.svg                  网站图标
│  │  └─ api/interview/route.ts    POST SSE 接口 + GET 记忆小结
│  └─ lib/
│     ├─ model.ts             模型实例 + 常量（MAX_ROUNDS=3，PASS_SCORE=7）
│     ├─ state.ts             ScoreSchema、Evaluation、BankRef、InterviewState、initialInterviewState
│     ├─ prompts 相关的节点都在 nodes.ts：
│     ├─ nodes.ts             loadMemory / analyzeJd / retrieveBank / askQuestion / humanAnswer /
│     │                       scoreAnswer / writeReport / routeAfterScore
│     ├─ graph.ts             buildInterviewGraph(checkpointer)
│     ├─ rag.ts               题库加载 + 中文二元组/英文词检索
│     ├─ memory.ts            跨场次记忆（Postgres interview_sessions 表 / data/memory.json 双实现）
│     ├─ db.ts                pg 连接池（读 DATABASE_URL，懒创建；本地/托管 SSL 自动判断）
│     └─ runtime.ts           DEFAULT_JD、getInterviewGraph 单例（MemorySaver / PostgresSaver 切换）、getInterruptPayload
├─ next.config.ts / tsconfig.json / package.json
└─ .env / .env.example
```

## 接口说明

`POST /api/interview` 返回 **SSE 事件流**（`Content-Type: text/event-stream`）。

请求体：

```jsonc
// 开始一场面试
{ "action": "start", "level": "实习" | "校招", "jd": "可选，留空用默认 JD" }

// 回答一轮
{ "action": "answer", "threadId": "开始面试时返回的编号", "answer": "你的回答" }
```

事件类型：

```jsonc
// 每跑完一个图节点推一条
{ "type": "trace", "node": "scoreAnswer", "label": "评分官打分", "score": 4, "detail": "已给出亮点、薄弱点与追问建议" }

// 一轮结束推最终结果
{ "type": "result", "data": {
  "status": "question",   // 下一题：round、question、evaluation（上一轮评分）、bankRefs
} }                        // 或
{ "type": "result", "data": {
  "status": "report",     // 面试结束：report、history、evaluation
} }                        // 或
{ "type": "error", "message": "…" }   // 流内错误
```

参数校验类错误（缺少参数 / 找不到 `threadId` / 已结束）返回普通 JSON + HTTP 400 / 404 / 409。

`GET /api/interview` 返回历史记忆小结：`{ sessionCount, weaknesses }`。

## 关键设计决策（面试可讲）

| 问题 | 选择 | 理由 |
|---|---|---|
| 为什么用 LangGraph 而不是一条 if-else 链 | 状态图 + 条件边 + interrupt + checkpointer | 流程可视化、每步状态可检查/可恢复，加节点只改图不改流程控制；网页和 CLI 复用同一张图 |
| 为什么 wait 真人输入用 interrupt | `interrupt()` + `Command({ resume })` | 不用把对话拆成「调接口一次、前端存历史、下次重新拼」；图自己在 `humanAnswer` 停住，状态天然一致 |
| 为什么评分官用结构化输出 | Zod schema + `withStructuredOutput` | S3 用正则从"分数：X"抠数字不可靠；现在字段有类型、有校验，追问节点能直接读 `weaknesses` / `followUpHint` |
| 为什么题库用关键词检索而不是向量库 | 中文二元组 + 英文词匹配（`src/lib/rag.ts`） | 20 条题库关键词足够准、零额外依赖、完全离线且结果可解释；上千条或问法差异大时再换 embedding + 向量库 + rerank——这正是面试官爱问的"什么时候该上向量" |
| 为什么记忆同时有 JSON 和 Postgres 两套实现 | `src/lib/memory.ts` 按 `DATABASE_URL` 分流，对外都是同一组 async 函数 | 本地零依赖、克隆就能跑；上线时不用改调用方，换一个环境变量就切到数据库 |
| 为什么用 PostgresSaver | `@langchain/langgraph-checkpoint-postgres` + `pg.Pool`，首次启动 `setup()` 自动建表 | 服务重启/多实例/Serverless 下 `threadId` 依然能恢复（内存存档做不到）；表由官方包维护（`checkpoints` / `checkpoint_blobs` / `checkpoint_writes` / `checkpoint_migrations`） |
| 为什么接口用 SSE 而不是一次性 JSON | `graph.stream(streamMode: "updates")` → SSE | 每跑完一个节点就推进度，"执行轨迹"面板能看到图在干嘛；比 WebSocket 简单（单向推送，普通 HTTP） |

## 在线部署（Vercel + 托管 Postgres）

应用的持久化只依赖两项：环境变量 `DEEPSEEK_API_KEY` 和 `DATABASE_URL`（Postgres 连接串）。仓库里没有数据库、也不依赖本地文件，可直接部署到 Vercel 等 Serverless 平台。

1. **准备托管 Postgres**（免费额度足够）：Neon / Supabase / Vercel Postgres 任选其一，建库后复制连接串（一般形如 `postgresql://user:pass@host/db?sslmode=require`）。
2. **导入仓库**：Vercel 控制台 → Add New → Project → 选 GitHub 仓库 `wjzxzy/interview-agent`，Framework 自动识别为 Next.js。
3. **配置环境变量**（Project Settings → Environment Variables）：
   - `DEEPSEEK_API_KEY` = 你的 DeepSeek key
   - `DATABASE_URL` = 上一步的连接串
4. **Deploy**。首次访问接口时 `PostgresSaver.setup()` 与记忆建表 SQL 会自动执行（幂等），无需手动建表。
5. **验证**：打开线上链接 → 面完一场 → 再面一次能看到历史记忆框；中途刷新/重新部署后，旧的 `threadId` 仍能继续（checkpoint 在 Postgres 里）。

> 本地不配 `DATABASE_URL` 时行为与之前完全一致（内存存档 + `data/memory.json`），不会影响本地开发。

## 已知限制与后续改进

- **默认模式不持久**：不配 `DATABASE_URL` 时 `MemorySaver` 重启即清空、`data/memory.json` 在 Serverless 只读；线上部署必须配置 `DATABASE_URL`。配了之后已实测可跨进程恢复。
- **检索为关键词匹配**：同义表达召回有限；题库增大后可换 embedding（DeepSeek 暂不提供 embedding 接口，可接其他厂商）+ 向量库（pgvector/Chroma/Milvus）+ rerank。
- **未做鉴权与多用户**：所有面试记录写在同一份记忆里（线上公开链接下，任何访客都会读写同一份记忆）；正式上线需登录 + 按用户隔离（加 `user_id` 列 / 按 `thread_id` 归属校验）。
- **checkpoint 表会增长**：每场面试会产生若干 checkpoint 记录，长期运行可定期清理旧数据。
- **无自动化评测集**：可以用固定的回答样例 + 期望分数区间做回归测试。

## 2 分钟演示脚本（面试时照着讲）

1. 打开首页 → 切「校招」→（如有历史记忆，指一下"已记住上次薄弱点"）→ 开始面试
2. 第一题出现后，指右侧轨迹：**读取历史记忆 → 岗位分析 → 题库检索（RAG）命中题目**，气泡下方显示题库引用
3. 故意答得浅（1–2 句），展示评分卡：分数 1–4、亮点、薄弱点、下一轮追问方向
4. 观察下一题如何"抓着薄弱点追问"；再答一轮，看轨迹里的循环
5. 第 3 轮结束进入报告页（Markdown 渲染），展开问答记录
6. 点「再面一次」→ 开场表单出现历史记忆框 → 再开一场，第一题会优先复测上一场的薄弱点

## 开发阶段记录

- [x] **S0** 环境 + TS 最小集 + 调通 DeepSeek（`src/s0-hello.ts`）
- [x] **S1** 最小图：state / 节点 / 边 / invoke（`src/s1-mini-graph.ts`）
- [x] **S2** 条件边 + 追问循环 + 轮数上限（`src/s2-loop.ts`）
- [x] **S3** interrupt + Command resume + MemorySaver（`src/s3-interrupt.ts`）
- [x] **S4** Zod 结构化输出评分官（`src/s4-scorer.ts`）
- [x] **S5** 重构出 `lib/` + 命令行完整版（`src/s5-cli.ts`，报告存 `reports/`）
- [x] **S6.1** Next.js 后端接口（JSON）→ **S6.2** 聊天页面 → **S6.3** SSE 流式 + 轨迹面板 + Markdown 报告
- [x] **S7.1** 题库 RAG（检索 + 提示词注入 + 引用标签）
- [x] **S7.2** 跨场次薄弱点记忆（读写 `data/memory.json` + 开场记忆框 + 重点复测）
- [x] **S7.3** README / 演示脚本 / 验收（Edge 无头浏览器全流程）
- [x] **S8** Postgres 持久化（`db.ts` + `PostgresSaver` 切换 + `interview_sessions` 表；本地嵌入式 Postgres 实测跨重启恢复）+ 部署说明（Vercel + 托管 Postgres）

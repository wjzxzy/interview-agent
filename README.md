# interview-agent · AI 模拟面试官

![CI](https://github.com/wjzxzy/interview-agent/actions/workflows/ci.yml/badge.svg)

基于 **TypeScript + LangGraph + DeepSeek** 的多角色 Agent 模拟面试应用：登录后选岗位级别、填岗位描述 JD，面试官按考察方向从题库选题提问，候选人作答后评分官按 rubric（评分标准）打分、针对薄弱点自动追问，结束后输出评估报告；每场面试的薄弱点会被记住（按账号隔离），下一场重点复测。

有 **网页版（Next.js）** 和 **命令行版** 两个入口，共用同一套 LangGraph 图。

**线上体验**：https://interview-agent-theta-vert.vercel.app/ ｜ **源码**：https://github.com/wjzxzy/interview-agent

## 功能特性

- **多角色 Agent 流程图**：`loadMemory → analyzeJd → retrieveBank → askQuestion → humanAnswer → scoreAnswer → (追问 | 报告) → writeReport`，用 LangGraph `StateGraph` 编排
- **真人输入与存档**：`interrupt` 暂停 + `Command({ resume })` 恢复，支持多轮中断续跑
- **可选 Postgres 持久化**：配置 `DATABASE_URL` 后自动切换为 `PostgresSaver`（存档进库，服务重启/多实例/Serverless 不丢），记忆改存 Postgres；不配置则回退本地模式（`MemorySaver` + `data/memory.json`），本地开发零依赖
- **五维评分**：模型按实习或校招要求，为技术正确性（40%）、知识覆盖度（25%）、理解深度（15%）、实践能力（10%）、表达逻辑（10%）分别给出 0～10 整数分和理由。服务端按权重计算总分，保留精确小数，达到 7 分过关。题库要点仅供相关问题参考。评分卡可展开查看依据与 AI 生成的参考答案，旧记录仍显示原有评分。
- **专项训练**（默认，也适用于命令行）：达到 7 分或满 3 轮结束，否则继续追问。
- **综合面试**：从 JD 提炼 3 个方向，逐个方向检索和提问。主问题低于 7 分时追加一次追问，追问后直接进入下一方向。共 3～6 题，报告按方向复盘。
- **题库 RAG（同义改写 + 分字段 IDF）**：`data/question-bank.json` 40 道技术题；检索前先让模型把考察方向**改写为检索关键词**，再结合 `data/synonyms.json` 同义词扩展与 IDF 加权匹配，参考出题并在页面标注引用（`ts-01 · TypeScript`）
- **跨场次薄弱点记忆（按用户隔离）**：每场结束把得分与薄弱点写入当前账号名下（`interview_sessions.user_id`），下一场开场显示自己的历史记忆，出题节点优先复测
- **登录与多用户隔离**：`users` + `auth_sessions` 表；密码用 scrypt 加盐哈希，浏览器只持 HttpOnly Cookie；数据库模式下所有面试接口要求登录，会话按 `state.userId` 校验归属，跨用户访问一律 404
- **SSE 流式 + 执行轨迹面板**：`graph.stream(streamMode: "updates")` 每跑完一个节点推送一条事件，网页右侧实时显示节点、得分、题库命中
- **自动化评测**：`npm run eval` 跑评分一致性与检索命中率两套评测集，输出明细到 `reports/eval-latest.md`，不通过退出码 1
- **checkpoint 过期清理**：`interview_threads` 记录归属与最近活动时间；`CHECKPOINT_RETENTION_DAYS`（默认 7 天）未活动的会话自动清理（24 小时内最多一次），也可 `npm run cleanup` 手动清理
- **完整页面**：登录 / 注册 → 开场表单（级别 / JD / 历史记忆）→ 聊天气泡 + 评分卡 → Markdown 评估报告 + 完整问答记录
- **报告与记录持久化**：每场结束把报告正文、逐轮问答（题目 / 回答 / 评分）一起存入 `interview_sessions`；新增「我的面试记录」列表页与详情页（`/history`、`/history/[id]`），随时回看复盘
- **单元测试与 CI**：Vitest 离线单测覆盖检索、认证校验、清理逻辑、评分 schema；GitHub Actions 自动跑 `tsc + 单测 + build`

## 技术栈

TypeScript 7 · Next.js 16（App Router）· React 19 · @langchain/langgraph 1.x · @langchain/core · @langchain/deepseek · @langchain/langgraph-checkpoint-postgres + pg · Zod 4 · react-markdown + remark-gfm · Node crypto（scrypt）· tsx

## 流程图

```mermaid
flowchart LR
  START([START]) --> loadMemory[读取历史记忆<br/>loadMemory]
  loadMemory --> analyzeJd[岗位分析<br/>analyzeJd]
  analyzeJd --> retrieveBank[查询改写 + 题库检索 RAG<br/>retrieveBank]
  retrieveBank --> askQuestion[面试官出题<br/>askQuestion]
  askQuestion --> humanAnswer[等待回答 interrupt<br/>humanAnswer]
  humanAnswer --> scoreAnswer[评分官打分<br/>scoreAnswer]
  scoreAnswer -->|需要追问| askQuestion
  scoreAnswer -->|切换方向| retrieveBank
  scoreAnswer -->|训练或计划完成| writeReport[生成报告 + 写记忆<br/>writeReport]
  writeReport --> END([END])
```

## 快速开始

环境要求：Node.js 20+（开发用 22），DeepSeek API key。

```bash
npm install

# 配置：根目录 .env
#   DEEPSEEK_API_KEY=sk-xxxx
#   DATABASE_URL=postgresql://user:pass@host:5432/db?sslmode=require   # 可选，不填=本地模式（免登录）
#   CHECKPOINT_RETENTION_DAYS=7                                        # 可选，checkpoint 保留天数

npm run dev        # 网页版 → http://localhost:3000
npm run s5         # 命令行版 → 结束后报告存到 reports/
npm test           # 离线单元测试（Vitest，不连数据库、不调模型）
npm run eval       # 在线评测：评分一致性 6 例 + 检索命中 8 例（需真实 API key）
npm run cleanup    # 手动清理过期 checkpoint（需 DATABASE_URL；可指定天数：npm run cleanup -- 30）

# 生产构建与本地启动
npm run build && npm run start
```

学习阶段的小脚本 `npm run s0` ~ `s4` 保留在 `src/s0-hello.ts` ~ `s4-scorer.ts`。

## 目录结构

```
面试模拟/
├─ data/
│  ├─ question-bank.json      题库（40 题，含考点）
│  ├─ synonyms.json           同义词表（检索时扩展查询词）
│  ├─ eval-cases.json         评测集（评分样例 + 期望区间/关键词、检索用例）
│  └─ memory.json             本地模式下的跨场次记忆（运行时生成，已 gitignore）
├─ reports/                   评估报告（命令行版生成）与 eval-latest.md（评测生成）
├─ src/
│  ├─ s0-hello.ts ~ s4-scorer.ts   学习过程存档
│  ├─ s5-cli.ts               命令行入口
│  ├─ eval-scorer.ts          评测脚本（npm run eval）
│  ├─ cleanup.ts              清理脚本（npm run cleanup）
│  ├─ app/
│  │  ├─ layout.tsx / page.tsx     页面外壳 + 登录 / 聊天主界面（"use client"）
│  │  ├─ globals.css / icon.svg    全站样式与图标
│  │  ├─ history/page.tsx + history/[id]/page.tsx   我的面试记录列表 / 详情
│  │  └─ api/
│  │     ├─ auth/{me,register,login,logout}/route.ts   登录态、注册、登录、退出
│  │     ├─ history/route.ts + history/[id]/route.ts   面试记录列表 / 详情（按用户隔离）
│  │     └─ interview/route.ts    POST SSE 接口 + GET 记忆小结（均需登录）
│  ├─ components/EvaluationCard.tsx   评分卡组件（聊天页与历史详情页共用）
│  └─ lib/
│     ├─ model.ts             模型实例（通用 0.3 / 评分 0）、常量、buildScorePrompt（rubric 锚点）
│     ├─ state.ts             ScoreSchema、Evaluation、BankRef、InterviewState（含 userId）、initialInterviewState
│     ├─ nodes.ts             loadMemory / analyzeJd / retrieveBank / askQuestion / humanAnswer /
│     │                       scoreAnswer / writeReport / routeAfterScore
│     ├─ graph.ts             buildInterviewGraph(checkpointer)
│     ├─ rag.ts               题库加载、同义词扩展、分字段 IDF 检索
│     ├─ memory.ts            跨场次记忆 + 历史记录（Postgres 按 user_id 隔离 / data/memory.json 双实现）
│     ├─ auth.ts              注册登录、scrypt 密码哈希、会话表、Cookie 辅助
│     ├─ cleanup.ts           interview_threads 登记、过期 checkpoint 清理（自动 + 手动）
│     ├─ db.ts                pg 连接池（DATABASE_URL，懒创建；本地/托管 SSL 自动判断）
│     └─ runtime.ts           DEFAULT_JD、getInterviewGraph 异步单例、getInterruptPayload
├─ tests/                     Vitest 单测（rag / auth / cleanup / scoring）
├─ .github/workflows/ci.yml   GitHub Actions：tsc + 单测 + build
├─ vercel.json                部署配置（函数区域 sin1，与 Neon 新加坡对齐）
├─ vitest.config.ts / next.config.ts / tsconfig.json / package.json
└─ .env / .env.example
```

## 接口说明

### 认证相关

| 接口 | 说明 |
|---|---|
| `GET /api/auth/me` | 返回 `{ authEnabled, user }`；`authEnabled=false` 表示本地模式（免登录） |
| `POST /api/auth/register` | 请求 `{ username, password }`（用户名 2-20 位，密码 6-72 位），注册并自动登录（下发 HttpOnly Cookie） |
| `POST /api/auth/login` | 请求 `{ username, password }`，校验密码，成功下发 Cookie，失败 401 |
| `POST /api/auth/logout` | 撤销服务端会话并清除 Cookie |

数据库模式下，`/api/interview` 的 GET / POST 都需要携带登录 Cookie，未登录返回 `401 { status: "error", message: "请先登录" }`。

### 面试接口

`POST /api/interview` 返回 **SSE 事件流**（`Content-Type: text/event-stream`）。

```jsonc
// 开始一场面试
{ "action": "start", "mode": "practice" | "comprehensive", "level": "实习" | "校招", "jd": "可选，留空用默认 JD" }

// 从本人历史记录重练。也可用已结束的 threadId 替换 historyId
{ "action": "start", "mode": "practice", "retry": { "historyId": "1", "round": 1 } }

// 回答一轮，传回题号用于拒绝过期提交
{ "action": "answer", "threadId": "开始面试时返回的编号", "round": 1, "answer": "你的回答" }

// 查询当前题、取回已完成报告，或重试未完成的图节点
{ "action": "resume", "threadId": "开始面试时返回的编号" }
```

刷新后点击「继续上次面试」。开始作答后，网页将面试编号、题号和当前回答草稿按账号保存在当前标签页的 sessionStorage。结束、退出登录或重新开始会清除入口。关闭标签页或禁用浏览器存储后，不能依赖该入口恢复。无数据库时，服务重启会丢失内存存档。

提交中断时，先点「恢复进度并重试未完成步骤」。若服务端仍在等待原题答案，检查草稿后再提交。若评分已保存，只继续生成下一题或报告。同一进程内的并发请求返回 409，多实例部署仍需跨进程协调。

事件类型：

```jsonc
// 每跑完一个图节点推一条
{ "type": "trace", "node": "scoreAnswer", "label": "评分官打分", "score": 4, "detail": "已给出亮点、薄弱点与追问建议" }

// 一轮结束推最终结果
{ "type": "result", "data": { "status": "question", ... } }  // 下一题：round、question、evaluation（上一轮评分）、bankRefs
{ "type": "result", "data": { "status": "report", ... } }    // 面试结束：report、history、evaluation
{ "type": "error", "message": "…" }                           // 流内错误
```

参数/权限类错误返回普通 JSON + HTTP 400（缺参数）/ 401（未登录）/ 404（找不到或不属于当前用户的 `threadId`）/ 409（处理中、题号过期或面试已结束）。

`GET /api/interview` 返回当前用户的历史记忆小结：`{ sessionCount, weaknesses }`。

### 面试记录接口

| 接口 | 说明 |
|---|---|
| `GET /api/history` | 当前用户的面试记录列表（摘要：`id`、时间、级别、考察方向、各轮得分、薄弱点数量），按时间倒序；未登录 401 |
| `GET /api/history/[id]` | 某一场的完整记录：`report`（Markdown）、`rounds`（每轮题目 / 回答 / 评分）、`weaknesses`；按 `id + user_id` 查询，别人的记录返回 404 |

## 数据库表（全部自动建表 / 自动迁移）

| 表 | 用途 |
|---|---|
| `checkpoints` / `checkpoint_blobs` / `checkpoint_writes` / `checkpoint_migrations` | LangGraph `PostgresSaver` 官方表：图状态存档（进行中的面试） |
| `interview_sessions` | 面试记录：`user_id`、级别、考察方向、每轮得分、薄弱点、`report`（报告正文）、`rounds`（逐轮问答 jsonb）——跨场次记忆 + 历史回看 |
| `interview_threads` | 每场面试的登记：`thread_id`、`user_id`、`created_at`、`updated_at`——归属与清理依据 |
| `users` / `auth_sessions` | 账号（scrypt 加盐哈希密码）与登录会话（可撤销、30 天过期） |
| `maintenance_state` | 维护任务节流（记录自动清理上次执行时间） |

## 关键设计决策（面试可讲）

| 问题 | 选择 | 理由 |
|---|---|---|
| 为什么用 LangGraph 而不是一条 if-else 链 | 状态图 + 条件边 + interrupt + checkpointer | 流程可视化、每步状态可检查/可恢复，加节点只改图不改流程控制；网页和 CLI 复用同一张图 |
| 为什么真人输入用 interrupt | `interrupt()` + `Command({ resume })` | 不用把对话拆成「调接口一次、前端存历史、下次重新拼」；图自己在 `humanAnswer` 停住，状态天然一致 |
| 为什么评分官用结构化输出 | Zod schema + `withStructuredOutput` | 早期用正则从"分数：X"抠数字不可靠；现在字段有类型、有校验，追问节点能直接读 `weaknesses` / `followUpHint` |
| 评分一致性怎么保证 | 评分模型 `temperature: 0` + 统一 rubric 分段锚点 + `npm run eval` 回归评测 | 把"评分标准"写进共用提示词 `buildScorePrompt`，节点和评测脚本用同一份；固定样例断言期望分数区间与薄弱点关键词，改提示词/换模型后跑一遍就知道有没有变差 |
| 检索同义改写怎么解决 | 模型**查询改写** → 同义词扩展 → 分字段 IDF 匹配（`rag.ts`） | 纯关键词对"换种说法"不敏感；先让模型把考察方向改写成关键词（如"工具调用/函数调用"），再用同义词表扩展并加权。仍属词法检索：题库上千条或语义跨度大时再上 embedding + pgvector + rerank |
| 多用户怎么隔离 | 自建 `users`/`auth_sessions` + HttpOnly Cookie；记忆按 `user_id` 查询；会话按 `state.userId` 校验 | 不引入第三方登录依赖；`interrupt` 恢复的 `threadId` 也校验归属，防止猜别人的 `threadId` 偷看 |
| 密码怎么存 | `crypto.scryptSync` + 每用户随机盐，只存 `salt:hash`；比较用 `timingSafeEqual` | 不存明文、不加额外依赖；scrypt 是刻意慢的哈希，能抵抗离线爆破 |
| checkpoint 怎么防止无限增长 | `interview_threads` 记录最近活动时间；超 7 天未活动整场删除（事务删 4 张表）；冷启动节流 24h 自动跑 + `npm run cleanup` 手动跑 | checkpointer 官方表没有时间字段，额外建登记表才能按活跃度清理；`DELETE ... WHERE thread_id = ANY(...)` 一次清干净 |
| 为什么记忆同时有 JSON 和 Postgres 两套实现 | `src/lib/memory.ts` 按 `DATABASE_URL` 分流，对外都是同一组 async 函数 | 本地零依赖、克隆就能跑；上线换环境变量就切到数据库 |
| 为什么接口用 SSE 而不是一次性 JSON | `graph.stream(streamMode: "updates")` → SSE | 每跑完一个节点就推进度，"执行轨迹"面板能看到图在干嘛；比 WebSocket 简单（单向推送，普通 HTTP） |

## 在线部署（Vercel + 托管 Postgres）

应用的持久化只依赖环境变量 `DEEPSEEK_API_KEY` 和 `DATABASE_URL`，可直接部署到 Vercel 等 Serverless 平台。

1. 准备托管 Postgres（Neon / Supabase / Vercel Postgres 免费额度即可），复制连接串（形如 `postgresql://user:pass@host/db?sslmode=require`）。
2. Vercel 导入 GitHub 仓库 `wjzxzy/interview-agent`，Framework 自动识别 Next.js。
3. 配置环境变量：`DEEPSEEK_API_KEY`、`DATABASE_URL`（可选 `CHECKPOINT_RETENTION_DAYS`）。
4. Deploy 后首次访问会自动建表 / 迁移（含新增的 `user_id` 列、`users`、`auth_sessions`、`interview_threads`、`maintenance_state`）。
5. 线上使用流程：打开链接 → **注册 / 登录** → 开始面试；每个账号只看到自己的历史记忆；所有会话与存档都在 Postgres 里，重启/重新部署不丢。

> 本地不配 `DATABASE_URL` 时不需要登录（单用户 `local`），行为与之前一致。

## 复盘、重练与检索评测

- 报告显示五维均分。点击复盘按钮可定位到最弱维度的低分题，旧记录缺失的维度不计入均分。
- 当前报告或历史详情中点击「重练这道题」，按原级别重新作答。历史详情需在开场页确认。新场次只比较原题首答得分，追问另计，旧报告保持原样。
- 历史页展示最近 8 场有分数记录的面试，每场等权。点击柱形查看当场详情。不同难度和岗位的分数仅供参考。
- 报告页可下载含问答的 Markdown 副本。若历史写入失败，离开前请下载。单用户模式下请勿让多个进程同时写入本地历史文件。
- `npm run eval:retrieval` 只做离线检索。先跑 36 条回归样例，再跑 12 条口语改写，输出首位命中、前三命中和首个相关结果的平均倒数排名（未进前三记零）。口语样例仅用于观察，回归集出现前三未命中时命令会失败。这两组样例都用于开发调试，不能推断线上准确率。
- 检索使用原词、完整短语同义词和分字段 IDF。题干命中权重高于答案要点，历史薄弱点仅调整当前方向的候选顺序。ReAct 指智能体推理模式，React 指前端库。
- Windows 若因目录联接权限导致 Turbopack 构建失败，可用 `npm run build -- --webpack` 验证。

## 性能优化（响应速度）

- **函数区域对齐数据库**：Neon 在新加坡（`ap-southeast-1`），Vercel 函数默认在美东 `iad1`，每次 checkpoint 读写都跨太平洋往返。`vercel.json` 设置 `"regions": ["sin1"]` 把函数放到新加坡，数据库往返从几百毫秒降到毫秒级——这是此前"响应慢"的主因。
- **少一次模型调用**：岗位分析改为结构化输出，一次调用同时产出考察方向 + 检索关键词，`retrieveBank` 直接用关键词在本地检索，不再单独调模型改写查询。
- **评分卡提前显示**：`scoreAnswer` 完成即推一条 `evaluation` 事件，前端马上渲染"我的回答 + 评分卡"，不用等下一题生成完；思考提示同步变成"评分卡已生成，面试官正在准备下一题……"。
- **SSE 流式 + 超时保护**：每个节点进度实时推送；`maxDuration = 60` 防止"评分 + 出下一题"两次模型调用的慢请求被平台提前断开。

> 首次打开或长时间无请求后的第一题可能慢 1–3 秒：Neon 免费实例休眠唤醒 + Vercel 冷启动所致，属正常现象。

## 已知限制与后续改进

- **认证是最小实现**：没有邮箱验证、找回密码、第三方登录与接口限流；公开链接下任何人都能注册，注册用户的调用会消耗你的 DeepSeek 额度（可加邀请码、关闭注册或限流）。
- **检索仍是词法检索**：查询改写 + 同义词扩展 + 分字段 IDF 能缓解换说法问题，但不等同于语义向量检索；题库增大或口语化表达多时，建议升级 embedding + pgvector + rerank。
- **评测集规模小**：固定问答和检索样例用于回归测试，不能覆盖全部问法；模型评分存在随机性，所以分数断言用区间而非精确值。
- **记忆与清理策略偏简单**：本地 JSON 模式仍是单用户；`interview_sessions`（含报告与问答记录）长期保留、页面暂未提供删除单条记录的入口；过期 checkpoint 按"整场最近活动时间"删除，未完成但超过保留期的面试会被清掉。
- **checkpoint 清理只覆盖新登记的会话**：接入清理表之前产生的旧 thread 不会被自动列入清理。

## 2 分钟演示脚本（面试时照着讲）

1. 打开首页 → 注册 / 登录（讲一句：密码 scrypt 加盐哈希、HttpOnly Cookie、会话按用户隔离）
2. 切「校招」→（如有历史记忆，指一下"已记住上次薄弱点"）→ 开始面试
3. 第一题出现后，指右侧轨迹：**读取历史记忆 → 岗位分析 → 题库检索（RAG）→ 面试官出题**，气泡下方显示题库引用
4. 故意答得浅（1–2 句），展示评分卡：分数、亮点、薄弱点、下一轮追问方向
5. 观察下一题如何"抓着薄弱点追问"；再答一轮，看轨迹里的循环
6. 第 3 轮结束进入报告页（Markdown 渲染），展开问答记录
7. 点「再面一次」→ 历史记忆框出现 → 再开一场，第一题会优先复测上一场的薄弱点
8. 点右上角「我的记录」→ 列表中打开这场面试 → 回看报告与逐轮问答评分

## 开发阶段记录

- [x] **S0** 环境 + TS 最小集 + 调通 DeepSeek（`src/s0-hello.ts`）
- [x] **S1** 最小图：state / 节点 / 边 / invoke（`src/s1-mini-graph.ts`）
- [x] **S2** 条件边 + 追问循环 + 轮数上限（`src/s2-loop.ts`）
- [x] **S3** interrupt + Command resume + MemorySaver（`src/s3-interrupt.ts`）
- [x] **S4** Zod 结构化输出评分官（`src/s4-scorer.ts`）
- [x] **S5** 重构出 `lib/` + 命令行完整版（`src/s5-cli.ts`，报告存 `reports/`）
- [x] **S6.1** Next.js 后端接口（JSON）→ **S6.2** 聊天页面 → **S6.3** SSE 流式 + 轨迹面板 + Markdown 报告
- [x] **S7** 题库 RAG（检索 + 引用标签）+ 跨场次薄弱点记忆 + README / 演示脚本
- [x] **S8** Postgres 持久化（`PostgresSaver` + `interview_sessions`）+ Vercel + Neon 在线部署
- [x] **S9** 登录与多用户隔离（`users` / `auth_sessions` / HttpOnly Cookie；记忆与会话按用户隔离）
- [x] **S10** 自动化评测集（`npm run eval`：评分一致性 + 检索命中率）
- [x] **S11** 检索升级（模型查询改写 + 同义词扩展 + 分字段 IDF 加权）
- [x] **S12** checkpoint 过期清理（`interview_threads` 登记 + 自动/手动清理）
- [x] **S13** 报告与逐轮问答持久化 + 「我的面试记录」列表/详情页 + Vitest 单测（28 例）+ GitHub Actions CI
- [x] **S14** 延迟优化：Vercel 函数区域对齐 Neon（`sin1`）、岗位分析合并查询关键词（少一次 LLM 调用）、评分卡 `evaluation` 事件提前推送

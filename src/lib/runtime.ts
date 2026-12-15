// 网页后端（S6）需要的运行时公共件：默认岗位描述、图的单例、从暂停结果里取问题。
// 命令行版（s5-cli.ts）也复用这里的 DEFAULT_JD 和 getInterruptPayload，两边行为一致。
//
// 存档方式（S8）：
//   配了 DATABASE_URL → PostgresSaver（存档进 Postgres，服务重启/多实例不丢，可部署到 Serverless）
//   没配             → MemorySaver（存档在进程内存里，本地开发零依赖）

import "dotenv/config";
import { MemorySaver } from "@langchain/langgraph";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import { buildInterviewGraph, type InterviewGraph } from "./graph.ts";
import { getPool, hasDatabase } from "./db.ts";
import { maybeAutoCleanup } from "./cleanup.ts";

// 默认岗位描述：网页版里如果用户没填 JD 就用它
export const DEFAULT_JD = `岗位职责：1. 参与基于大语言模型的 AI 应用开发；2. 负责 Agent 工作流的设计与实现。
任职要求：1. 熟悉 Python 或 TypeScript；2. 了解 LangChain / LangGraph 等框架；3. 有 RAG、Agent 相关项目实践优先。`;

// Next.js 开发模式会在文件改动后热更新（hot reload）模块，模块级变量会被重新创建，
// 挂在 globalThis 上可以保证整个进程里只有一张图、一个存档器。
// 注意：现在是异步初始化（PostgresSaver.setup() 要连库建表），所以存的是 Promise；
// 多个请求同时到达时共用同一个 Promise，不会重复建图。
type GlobalWithGraph = typeof globalThis & { __interviewGraphPromise?: Promise<InterviewGraph> };
const g = globalThis as GlobalWithGraph;

async function createGraph(): Promise<InterviewGraph> {
  if (hasDatabase) {
    const pool = getPool();
    if (!pool) throw new Error("DATABASE_URL 已配置但连接池创建失败");
    const checkpointer = new PostgresSaver(pool);
    await checkpointer.setup(); // 首次运行自动建表（幂等，已存在则跳过）

    // 顺带清理过期 checkpoint（24 小时内最多真正执行一次；清理失败不影响正常使用）
    try {
      const { threads } = await maybeAutoCleanup(pool);
      if (threads > 0) console.log(`[cleanup] 已清理 ${threads} 个过期会话存档`);
    } catch (err) {
      console.error("[cleanup] 自动清理失败（忽略）:", err);
    }

    return buildInterviewGraph(checkpointer);
  }
  return buildInterviewGraph(new MemorySaver());
}

export function getInterviewGraph(): Promise<InterviewGraph> {
  if (!g.__interviewGraphPromise) {
    g.__interviewGraphPromise = createGraph().catch((err) => {
      // 初始化失败（比如数据库连不上）不要缓存坏结果，下次请求重试
      g.__interviewGraphPromise = undefined;
      throw err;
    });
  }
  return g.__interviewGraphPromise;
}

export type InterruptPayload = { round: number; question: string };

// 图暂停时，返回值带一个 __interrupt__ 数组，里面就是 humanAnswer 里 interrupt() 传出的内容
export function getInterruptPayload(state: unknown): InterruptPayload | undefined {
  const items = (state as { __interrupt__?: { value?: unknown }[] }).__interrupt__;
  return items?.[0]?.value as InterruptPayload | undefined;
}

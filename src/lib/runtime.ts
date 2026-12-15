// 网页后端（S6）需要的运行时公共件：默认岗位描述、图的单例、从暂停结果里取问题。
// 命令行版（s5-cli.ts）也复用这里的 DEFAULT_JD 和 getInterruptPayload，两边行为一致。

import { MemorySaver } from "@langchain/langgraph";
import { buildInterviewGraph, type InterviewGraph } from "./graph.ts";

// 默认岗位描述：网页版里如果用户没填 JD 就用它
export const DEFAULT_JD = `岗位职责：1. 参与基于大语言模型的 AI 应用开发；2. 负责 Agent 工作流的设计与实现。
任职要求：1. 熟悉 Python 或 TypeScript；2. 了解 LangChain / LangGraph 等框架；3. 有 RAG、Agent 相关项目实践优先。`;

// Next.js 开发模式会在文件改动后热更新（hot reload）模块，模块级变量会被重新创建，
// 挂在 globalThis 上可以保证整个开发进程里只有一张图、一个 MemorySaver，存档不会丢。
type GlobalWithGraph = typeof globalThis & { __interviewGraph?: InterviewGraph };
const g = globalThis as GlobalWithGraph;

export function getInterviewGraph(): InterviewGraph {
  if (!g.__interviewGraph) {
    g.__interviewGraph = buildInterviewGraph(new MemorySaver());
  }
  return g.__interviewGraph;
}

export type InterruptPayload = { round: number; question: string };

// 图暂停时，返回值带一个 __interrupt__ 数组，里面就是 humanAnswer 里 interrupt() 传出的内容
export function getInterruptPayload(state: unknown): InterruptPayload | undefined {
  const items = (state as { __interrupt__?: { value?: unknown }[] }).__interrupt__;
  return items?.[0]?.value as InterruptPayload | undefined;
}

// 组装图：把 state 和节点连成流程图，并装上 checkpointer。
// 命令行（s5-cli.ts）和网页版（S6）都调用 buildInterviewGraph，复用同一张图。

import { StateGraph, START, END, type BaseCheckpointSaver } from "@langchain/langgraph";
import { InterviewState } from "./state.ts";
import {
  loadMemory,
  analyzeJd,
  retrieveBank,
  askQuestion,
  humanAnswer,
  scoreAnswer,
  writeReport,
  routeAfterScore,
} from "./nodes.ts";

export function buildInterviewGraph(checkpointer: BaseCheckpointSaver) {
  return new StateGraph(InterviewState)
    .addNode("loadMemory", loadMemory) // 读取历史薄弱点
    .addNode("analyzeJd", analyzeJd)
    .addNode("retrieveBank", retrieveBank) // 题库检索（RAG）
    .addNode("askQuestion", askQuestion)
    .addNode("humanAnswer", humanAnswer)
    .addNode("scoreAnswer", scoreAnswer)
    .addNode("writeReport", writeReport)
    .addEdge(START, "loadMemory")
    .addEdge("loadMemory", "analyzeJd")
    .addEdge("analyzeJd", "retrieveBank")
    .addEdge("retrieveBank", "askQuestion")
    .addEdge("askQuestion", "humanAnswer")
    .addEdge("humanAnswer", "scoreAnswer")
    .addConditionalEdges("scoreAnswer", routeAfterScore, {
      retrieveBank: "retrieveBank",
      askQuestion: "askQuestion",
      report: "writeReport",
    })
    .addEdge("writeReport", END)
    .compile({ checkpointer });
}

export type InterviewGraph = ReturnType<typeof buildInterviewGraph>;

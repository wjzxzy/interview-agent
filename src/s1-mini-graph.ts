// S1：第一张最小流程图——「岗位分析 → 面试官出题」。
// 这次开始接触 LangGraph 的四个核心概念：state（状态）、节点、边、invoke（启动）。
// 每行注释都建议看完自己重写一遍。

import "dotenv/config";
import { ChatDeepSeek } from "@langchain/deepseek";
import { StateGraph, Annotation, START, END } from "@langchain/langgraph";

const model = new ChatDeepSeek({ model: "deepseek-chat", temperature: 0.3 });

// ---------- 1. 定义 state（状态）：整张图共享的一张"面试记录表" ----------
// Annotation.Root 里每个字段都是表里的一列；Annotation<string>() 表示这一列是字符串。
const InterviewState = Annotation.Root({
  jd: Annotation<string>(), // 岗位描述（用户输入）
  focus: Annotation<string>(), // 考察方向（analyzeJd 节点写进来）
  question: Annotation<string>(), // 面试问题（askQuestion 节点写进来）
  level: Annotation<string>(), // 面试难度："实习" 或 "校招"（用户输入）
});

// typeof 某某.State 把上面的定义推导成一个 TS 类型（类似 Python 的 type alias）
// 之后节点函数写成 (state: InterviewStateType) 就能获得字段自动补全和拼写检查
type InterviewStateType = typeof InterviewState.State;

// ---------- 2. 节点（node）= 一步操作，本质是函数 ----------
// 输入是当前完整的 state，输出是一个"部分对象"：只写你想更新的字段，其他字段 LangGraph 自动保留
async function analyzeJd(state: InterviewStateType) {
  const reply = await model.invoke(
    `你是资深面试官。请从下面的岗位描述中提炼 3 个最核心的考察方向，用顿号分隔，只输出关键词，不要解释。
岗位描述：${state.jd}`
  );
  // return 的 focus 会写回 state 的 focus 字段
  return { focus: String(reply.content) };
}

async function askQuestion(state: InterviewStateType) {
  // 这里能读到上一个节点刚写进去的 state.focus
  const reply = await model.invoke(
    `你正在面试一个「${state.level}」级别的候选岗位。根据这些考察方向：${state.focus}，提出第一个面试问题。题目难度要匹配「${state.level}」级别。只问一个问题，不要给答案，不要寒暄。`
  );
  return { question: String(reply.content) };
}

// ---------- 3. 边（edge）：决定节点之间的走法 ----------
// START / END 是图自带的"入口"和"出口"两个特殊标记
const graph = new StateGraph(InterviewState)
  .addNode("analyzeJd", analyzeJd)
  .addNode("askQuestion", askQuestion)
  .addEdge(START, "analyzeJd") // 入口 → 岗位分析
  .addEdge("analyzeJd", "askQuestion") // 岗位分析 → 面试官出题
  .addEdge("askQuestion", END) // 出题 → 出口
  .compile(); // compile 把定义编译成可执行的图（类似把蓝图变成机器）

// ---------- 4. invoke（启动）：传入初始 state，图按边走一遍 ----------
const jd = `岗位职责：1. 参与基于大语言模型的 AI 应用开发；2. 负责 Agent 工作流的设计与实现。
任职要求：1. 熟悉 Python 或 TypeScript；2. 了解 LangChain / LangGraph 等框架；3. 有 RAG、Agent 相关项目实践优先。`;

// 初始 state 要把所有没有默认值的字段都填上（这里先填空字符串占位）
const result = await graph.invoke({ jd, level: "实习", focus: "", question: "" });

console.log("面试难度：", result.level);
console.log("考察方向：", result.focus);
console.log("第一个问题：", result.question);

// S4：结构化输出评分官——用 Zod 规定评分结果的格式，模型直接返回对象，不再靠正则抠文本。
// 新概念：
//   Zod schema：用代码定义"数据必须长什么样"（有哪些字段、各是什么类型），还能做校验和类型推导
//   结构化输出（withStructuredOutput）：让模型按给定 schema 返回结果，框架自动把它解析成带类型的对象
//   相比 S3 的好处：字段稳定可编程读取（亮点、薄弱点、追问建议分开存），追问节点可以直接用上

import "dotenv/config";
import * as readline from "node:readline/promises";
import { ChatDeepSeek } from "@langchain/deepseek";
import {
  StateGraph,
  Annotation,
  START,
  END,
  MemorySaver,
  interrupt,
  Command,
} from "@langchain/langgraph";
import { z } from "zod";

const model = new ChatDeepSeek({ model: "deepseek-chat", temperature: 0.3 });

const MAX_ROUNDS = 3;
const PASS_SCORE = 7;

// ---------- 1. 用 Zod 定义评分结果的格式 ----------
// .describe() 是给模型看的字段说明，会一起发给模型，帮助它理解每个字段该填什么
const ScoreSchema = z.object({
  score: z.number().int().min(0).max(10).describe("0-10 的整数得分，7 分及格"),
  strengths: z.array(z.string()).describe("回答中做得好的 1-2 个点"),
  weaknesses: z.array(z.string()).describe("回答暴露的 1-2 个薄弱点，要具体"),
  followUpHint: z.string().describe("建议面试官下一轮追问的一个具体方向或问题"),
});

// z.infer 从 schema 自动推导出 TS 类型，等价于手写 interface，但只维护一份定义
type Evaluation = z.infer<typeof ScoreSchema>;

// 把模型包装成一个"评分函数"：调用它就返回符合 ScoreSchema 的对象
const scorer = model.withStructuredOutput(ScoreSchema, { name: "score_answer" });

// ---------- 2. state：把 S3 的 score/feedback 换成一个结构化对象 evaluation ----------
const InterviewState = Annotation.Root({
  jd: Annotation<string>(),
  level: Annotation<string>(),
  focus: Annotation<string>(),
  round: Annotation<number>(),
  question: Annotation<string>(),
  answer: Annotation<string>(),
  evaluation: Annotation<Evaluation | null>(), // 评分官的结构化结果
  history: Annotation<string>(),
  report: Annotation<string>(),
});

type InterviewStateType = typeof InterviewState.State;

// ---------- 3. 节点 ----------
async function analyzeJd(state: InterviewStateType) {
  const reply = await model.invoke(
    `你是资深面试官。请从下面的岗位描述中提炼 3 个最核心的考察方向，用顿号分隔，只输出关键词，不要解释。
岗位描述：${state.jd}`
  );
  return { focus: String(reply.content) };
}

async function askQuestion(state: InterviewStateType) {
  const round = state.round + 1;
  let question: string;

  if (round === 1) {
    const reply = await model.invoke(
      `你在面试一个「${state.level}」级别的候选人。考察方向：${state.focus}。提出第一个面试问题，难度匹配「${state.level}」。只问一个问题，不要给答案，不要寒暄。`
    );
    question = String(reply.content);
  } else {
    const ev = state.evaluation; // 上一轮的结构化评分
    const reply = await model.invoke(
      `你在面试一个「${state.level}」级别的候选人。
上一轮问题：${state.question}
候选人的回答：${state.answer}
上一轮得分：${ev?.score ?? 0}
薄弱点：${(ev?.weaknesses ?? []).join("；")}
建议追问方向：${ev?.followUpHint ?? ""}
请沿着"建议追问方向"提出一个更具体的追问（不要重复上一个问题）。只输出问题。`
    );
    question = String(reply.content);
  }

  return { round, question };
}

async function humanAnswer(state: InterviewStateType) {
  const answer = interrupt({
    round: state.round,
    question: state.question,
  }) as string;
  return { answer };
}

// 评分官：直接 await scorer.invoke(...) 拿到对象，没有解析步骤、不会出现"分数抠错"
async function scoreAnswer(state: InterviewStateType) {
  const evaluation = await scorer.invoke(
    `你是严格的技术面试官，给候选人的回答打分（0-10 的整数，7 分及格）。
问题：${state.question}
候选人回答：${state.answer}

请给出分数、回答亮点、薄弱点，以及下一轮建议追问的方向。`
  );

  const history =
    `${state.history}\n第 ${state.round} 轮\nQ: ${state.question}\nA: ${state.answer}\n得分: ${evaluation.score} | 亮点: ${evaluation.strengths.join("；")} | 薄弱点: ${evaluation.weaknesses.join("；")} | 追问建议: ${evaluation.followUpHint}`.trim();

  return { evaluation, history };
}

async function writeReport(state: InterviewStateType) {
  const reply = await model.invoke(
    `你是一位面试辅导老师。根据下面的模拟面试记录，给出一份简短评估报告：整体表现、最突出的 2 个薄弱点、接下来 1 周的学习建议。
面试级别：${state.level}
考察方向：${state.focus}

面试记录：
${state.history}`
  );
  return { report: String(reply.content) };
}

// ---------- 4. 条件边：从 evaluation 对象里读分数 ----------
function routeAfterScore(state: InterviewStateType): string {
  const score = state.evaluation?.score ?? 0;
  if (score >= PASS_SCORE) return "report";
  if (state.round >= MAX_ROUNDS) return "report";
  return "askQuestion";
}

// ---------- 5. 连图 + 存档 ----------
const checkpointer = new MemorySaver();

const graph = new StateGraph(InterviewState)
  .addNode("analyzeJd", analyzeJd)
  .addNode("askQuestion", askQuestion)
  .addNode("humanAnswer", humanAnswer)
  .addNode("scoreAnswer", scoreAnswer)
  .addNode("writeReport", writeReport)
  .addEdge(START, "analyzeJd")
  .addEdge("analyzeJd", "askQuestion")
  .addEdge("askQuestion", "humanAnswer")
  .addEdge("humanAnswer", "scoreAnswer")
  .addConditionalEdges("scoreAnswer", routeAfterScore, {
    askQuestion: "askQuestion",
    report: "writeReport",
  })
  .addEdge("writeReport", END)
  .compile({ checkpointer });

// ---------- 6. 启动 ----------
const jd = `岗位职责：1. 参与基于大语言模型的 AI 应用开发；2. 负责 Agent 工作流的设计与实现。
任职要求：1. 熟悉 Python 或 TypeScript；2. 了解 LangChain / LangGraph 等框架；3. 有 RAG、Agent 相关项目实践优先。`;

const config = { configurable: { thread_id: `interview-${Date.now()}` } };

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
async function ask(prompt: string): Promise<string> {
  try {
    return (await rl.question(prompt)).trim();
  } catch {
    return "q";
  }
}

let result = await graph.invoke(
  {
    jd,
    level: "实习",
    focus: "",
    round: 0,
    question: "",
    answer: "",
    evaluation: null,
    history: "",
    report: "",
  },
  config
);

type InterruptItem = { value: unknown };
const getInterrupt = (state: unknown) =>
  (state as { __interrupt__?: InterruptItem[] }).__interrupt__?.[0]?.value as
    | { round: number; question: string }
    | undefined;

while (true) {
  const payload = getInterrupt(result);
  if (!payload) break;

  const snapshot = await graph.getState(config);
  console.log(`\n———— 第 ${payload.round} 轮 · 图暂停在节点 [${snapshot.next.join(", ")}] ————`);
  console.log(`面试官：${payload.question}\n`);

  const answer = await ask("你来回答（输入完按回车；输入 q 退出）：");
  if (!answer) continue;
  if (answer.toLowerCase() === "q") {
    console.log("已退出（本场进度在内存存档里，程序关闭即清空）。");
    break;
  }

  result = await graph.invoke(new Command({ resume: answer }), config);
  const ev = (result as InterviewStateType).evaluation;
  if (ev) {
    console.log(`\n评分官：${ev.score} 分`);
    console.log("  亮点：", ev.strengths.join("；"));
    console.log("  薄弱点：", ev.weaknesses.join("；"));
    console.log("  建议追问：", ev.followUpHint);
  }
}

rl.close();

if (!getInterrupt(result) && (result as InterviewStateType).report) {
  console.log("\n========== 评估报告 ==========\n" + (result as InterviewStateType).report);
}

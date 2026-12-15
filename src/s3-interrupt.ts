// S3：interrupt（中断）+ checkpointer（存档），把"模拟候选人"换成真人输入。
// 新概念：
//   interrupt()：在节点里调用它，整张图立刻暂停并把参数交给外部；外部把用户输入传回来后，节点从头再执行一遍
//   Command({ resume })：外部"恢复"图的方式，把用户输入作为 resume 值送回暂停的那个 interrupt()
//   检查点（checkpointer）+ thread_id：checkpointer 负责把每步状态存档，thread_id 是这份存档的编号；
//     同一 thread_id 的两次调用共享同一份状态，所以"暂停 → 恢复"才能接上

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

const model = new ChatDeepSeek({ model: "deepseek-chat", temperature: 0.3 });

const MAX_ROUNDS = 3;
const PASS_SCORE = 7;

// ---------- 1. state：和 S2 一样 ----------
const InterviewState = Annotation.Root({
  jd: Annotation<string>(),
  level: Annotation<string>(),
  focus: Annotation<string>(),
  round: Annotation<number>(),
  question: Annotation<string>(),
  answer: Annotation<string>(),
  score: Annotation<number>(),
  feedback: Annotation<string>(),
  history: Annotation<string>(),
  report: Annotation<string>(),
});

type InterviewStateType = typeof InterviewState.State;

// ---------- 2. 节点 ----------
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
    const reply = await model.invoke(
      `你在面试一个「${state.level}」级别的候选人。
上一轮问题：${state.question}
候选人的回答：${state.answer}
评分官评语：${state.feedback}
请针对候选人的薄弱点追问一个问题（不要重复上一个问题）。只输出问题。`
    );
    question = String(reply.content);
  }

  return { round, question };
}

// 真人回答节点：interrupt 让图在这里暂停，等外部输入
async function humanAnswer(state: InterviewStateType) {
  // 注意：resume 之后这个节点会从头重新执行，所以 interrupt() 之前不要放"只能执行一次"的操作
  const answer = interrupt({
    round: state.round,
    question: state.question,
  }) as string;

  return { answer };
}

async function scoreAnswer(state: InterviewStateType) {
  const reply = await model.invoke(
    `你是严格的技术面试官，给候选人的回答打分（0-10 的整数，7 分及格）。
问题：${state.question}
候选人回答：${state.answer}

请严格按下面格式输出，不要有其他内容：
分数：X
评语：一句话指出回答的薄弱点`
  );

  const text = String(reply.content);
  const match = text.match(/\d+/);
  const score = match ? Math.min(10, Math.max(0, Number(match[0]))) : 0;

  const history =
    `${state.history}\n第 ${state.round} 轮\nQ: ${state.question}\nA: ${state.answer}\n得分: ${score} | 评语: ${text.replace(/\n/g, " ")}`.trim();

  return { score, feedback: text, history };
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

// ---------- 3. 条件边 ----------
function routeAfterScore(state: InterviewStateType): string {
  if (state.score >= PASS_SCORE) return "report";
  if (state.round >= MAX_ROUNDS) return "report";
  return "askQuestion";
}

// ---------- 4. 连图 + 装存档 ----------
// MemorySaver：把检查点放内存里（程序退出就没了，适合本地练习；后面换数据库版才能跨进程恢复）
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
  .compile({ checkpointer }); // 编译时把 checkpointer 装上，图才会每步存档

// ---------- 5. 启动：暂停 → 读输入 → 恢复，循环直到不再暂停 ----------
const jd = `岗位职责：1. 参与基于大语言模型的 AI 应用开发；2. 负责 Agent 工作流的设计与实现。
任职要求：1. 熟悉 Python 或 TypeScript；2. 了解 LangChain / LangGraph 等框架；3. 有 RAG、Agent 相关项目实践优先。`;

// thread_id 相当于存档编号，同一场面试必须用同一个 id
const config = { configurable: { thread_id: `interview-${Date.now()}` } };

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

// 封装一层：读一行用户输入；如果输入流已经关闭（Ctrl+D、管道结束），当作退出处理，避免程序崩溃
async function ask(prompt: string): Promise<string> {
  try {
    return (await rl.question(prompt)).trim();
  } catch {
    return "q";
  }
}

// 第一次 invoke：从 START 开始跑，跑到 humanAnswer 里的 interrupt 会暂停并返回
let result = await graph.invoke(
  {
    jd,
    level: "实习",
    focus: "",
    round: 0,
    question: "",
    answer: "",
    score: 0,
    feedback: "",
    history: "",
    report: "",
  },
  config
);

// 图暂停时返回值里会带一个 __interrupt__ 数组，里面装着 interrupt() 传出来的内容
type InterruptItem = { value: unknown };
const getInterrupt = (state: unknown) =>
  (state as { __interrupt__?: InterruptItem[] }).__interrupt__?.[0]?.value as
    | { round: number; question: string }
    | undefined;

while (true) {
  const payload = getInterrupt(result);
  if (!payload) break; // 没有再暂停，说明图跑到 END 了

  // 看看存档：图此刻停在哪个节点上
  const snapshot = await graph.getState(config);
  console.log(`\n———— 第 ${payload.round} 轮 · 图暂停在节点 [${snapshot.next.join(", ")}] ————`);
  console.log(`面试官：${payload.question}\n`);

  const answer = await ask("你来回答（输入完按回车；输入 q 退出）：");
  if (!answer) continue;
  if (answer.toLowerCase() === "q") {
    console.log("已退出（本场进度在内存存档里，程序关闭即清空）。");
    break;
  }

  // 用 Command 把用户回答设成 resume 值，同一个 thread_id 恢复执行
  result = await graph.invoke(new Command({ resume: answer }), config);
  console.log("\n评分官：", (result as InterviewStateType).feedback.replace(/\n/g, " "));
}

rl.close();

if (!getInterrupt(result) && (result as InterviewStateType).report) {
  console.log("\n========== 评估报告 ==========\n" + (result as InterviewStateType).report);
}

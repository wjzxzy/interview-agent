// S2：条件边 + 循环——让流程图第一次自己决定下一步走哪。
// 新概念：
//   条件边（conditional edge）：不是写死 A→B，而是给一个判断函数，由它返回下一步去哪个节点
//   循环（loop）：允许边指回之前的节点，同一批节点可以反复跑，直到满足退出条件
// S2 暂时用"模型扮演的候选人"回答，真人输入留到 S3 的 interrupt 再接入。

import "dotenv/config";
import { ChatDeepSeek } from "@langchain/deepseek";
import { StateGraph, Annotation, START, END } from "@langchain/langgraph";

const model = new ChatDeepSeek({ model: "deepseek-chat", temperature: 0.3 });

const MAX_ROUNDS = 3; // 最多面几轮（防止模型一直追问、程序跑不完）
const PASS_SCORE = 7; // 过关分数线

// ---------- 1. state：比 S1 多了轮数、回答、评分、问答记录 ----------
const InterviewState = Annotation.Root({
  jd: Annotation<string>(),
  level: Annotation<string>(),
  focus: Annotation<string>(),
  round: Annotation<number>(), // 当前第几轮（从 1 开始），用来控制循环
  question: Annotation<string>(),
  answer: Annotation<string>(),
  score: Annotation<number>(), // 评分官给的分（0-10）
  feedback: Annotation<string>(), // 评分官评语 / 弱点
  history: Annotation<string>(), // 把每轮问答攒起来，最后生成报告用
  report: Annotation<string>(), // 最终评估报告
});

type InterviewStateType = typeof InterviewState.State;

// ---------- 2. 节点 ----------

// 岗位分析：和 S1 一样
async function analyzeJd(state: InterviewStateType) {
  const reply = await model.invoke(
    `你是资深面试官。请从下面的岗位描述中提炼 3 个最核心的考察方向，用顿号分隔，只输出关键词，不要解释。
岗位描述：${state.jd}`
  );
  return { focus: String(reply.content) };
}

// 面试官：第 1 轮出首题，之后根据上一轮的回答和评语追问
async function askQuestion(state: InterviewStateType) {
  const round = state.round + 1; // 每进一次面试官节点，轮数 +1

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

// 模拟候选人：S2 先用模型扮演一个"答得中等"的候选人，S3 换成真人输入
async function mockCandidate(state: InterviewStateType) {
  const reply = await model.invoke(
    `你是一名参加「${state.level}」面试的候选人。面试官问：${state.question}
请用 1-2 句话回答，保持"偏弱水平"：只说出最表面的意思，很笼统、没有具体细节和例子，明显留出可被追问的薄弱点（这样模拟面试才会进入追问环节）。只输出回答内容，不要多余的话。`
  );
  return { answer: String(reply.content) };
}

// 评分官：给回答打分并写评语（S4 会改成结构化输出，现在先用正则从文本里抠数字）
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
  // 把解析出的数字限制在 0-10 之间；解析失败就按 0 分处理
  const score = match ? Math.min(10, Math.max(0, Number(match[0]))) : 0;

  // 把这一轮问答追加到 history 末尾，下一轮会读到更新后的 state.history
  const history =
    `${state.history}\n第 ${state.round} 轮\nQ: ${state.question}\nA: ${state.answer}\n得分: ${score} | 评语: ${text.replace(/\n/g, " ")}`.trim();

  return { score, feedback: text, history };
}

// 报告：循环退出后，根据全部问答记录生成总结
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

// ---------- 3. 条件边：判断函数 ----------
// 输入是当前 state，输出是"下一步去哪个节点"的名字
function routeAfterScore(state: InterviewStateType): string {
  if (state.score >= PASS_SCORE) return "report"; // 过关了 → 结束，出报告
  if (state.round >= MAX_ROUNDS) return "report"; // 轮数到上限 → 强制结束（防死循环）
  return "askQuestion"; // 没过关且还有次数 → 回到面试官继续追问（这就是循环）
}

// ---------- 4. 连图 ----------
const graph = new StateGraph(InterviewState)
  .addNode("analyzeJd", analyzeJd)
  .addNode("askQuestion", askQuestion)
  .addNode("mockCandidate", mockCandidate)
  .addNode("scoreAnswer", scoreAnswer)
  .addNode("writeReport", writeReport)
  .addEdge(START, "analyzeJd")
  .addEdge("analyzeJd", "askQuestion")
  .addEdge("askQuestion", "mockCandidate")
  .addEdge("mockCandidate", "scoreAnswer")
  // 条件边：从 scoreAnswer 出来后不写死下一站，而是调用 routeAfterScore 问它
  .addConditionalEdges("scoreAnswer", routeAfterScore, {
    askQuestion: "askQuestion", // 函数返回 "askQuestion" → 去 askQuestion 节点
    report: "writeReport", // 函数返回 "report" → 去 writeReport 节点
  })
  .addEdge("writeReport", END)
  .compile();

// ---------- 5. 启动 ----------
const jd = `岗位职责：1. 参与基于大语言模型的 AI 应用开发；2. 负责 Agent 工作流的设计与实现。
任职要求：1. 熟悉 Python 或 TypeScript；2. 了解 LangChain / LangGraph 等框架；3. 有 RAG、Agent 相关项目实践优先。`;

const result = await graph.invoke({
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
});

console.log("面试结束，共进行了", result.round, "轮\n");
console.log("========== 问答记录 ==========\n" + result.history.trim());
console.log("\n========== 评估报告 ==========\n" + result.report);

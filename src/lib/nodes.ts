// 所有节点函数 + 条件边判断函数。图的结构在 graph.ts 里组装。

import { interrupt } from "@langchain/langgraph";
import { model } from "./model.ts";
import { evaluateAnswer } from "./scoring.ts";
import { rubric } from "./rubric.ts";
import { nextStep } from "./plan.ts";
import { ComprehensiveJdSchema } from "./state.ts";
import { JdAnalysisSchema, type BankRef, type InterviewStateType } from "./state.ts";
import { retrieveQuestions } from "./rag.ts";
import { appendSession, memoryPreview } from "./memory.ts";

// 岗位分析：一次结构化调用同时拿到考察方向和检索关键词
const analyzer = model.withStructuredOutput(JdAnalysisSchema, { name: "analyze_jd" });
const comprehensiveAnalyzer = model.withStructuredOutput(ComprehensiveJdSchema, {
  name: "analyze_jd_comprehensive",
});

// S7.2：读取历史面试记忆，取出最近几场暴露的薄弱点，供出题节点重点复测
export async function loadMemory(state: InterviewStateType) {
  // 只读当前用户自己的历史记录（本地模式 userId 固定为 "local"）
  try {
    return { pastWeaknesses: (await memoryPreview(state.userId)).weaknesses };
  } catch (err) {
    console.error("[memory] 历史暂不可用，跳过薄弱点提示", err);
    return { pastWeaknesses: [] };
  }
}

// 岗位分析：提炼考察方向，并顺带产出检索题库用的关键词（省掉单独一次查询改写调用，降低首题等待时间）
export async function analyzeJd(state: InterviewStateType) {
  if (state.retry) return { focus: state.focus, searchKeywords: [] };
  if (state.mode === "comprehensive") {
    const { topics } = await comprehensiveAnalyzer.invoke(
      `你是资深面试官。为「${state.level}」候选人从以下岗位描述中提炼恰好 3 个互不重叠的核心考察方向，每个方向用简短的技术主题表示。如岗位范围窄，拆成不同子能力。
岗位描述：${state.jd}`
    );
    return { topics, focus: topics.join("、") };
  }
  const result = await analyzer.invoke(
    `你是资深面试官。请从下面的岗位描述中提炼 3 个最核心的考察方向（用顿号分隔），并给出 6-10 个用于检索面试题库的关键词（包含同义说法和英文术语）。
岗位描述：${state.jd}`
  );
  return { focus: result.focus, searchKeywords: result.searchKeywords };
}

// S7.1：题库检索（RAG 的检索环节）。用"考察方向 + 历史薄弱点"去题库里挑最相关的 3 道题
export async function retrieveBank(state: InterviewStateType) {
  // 查询改写关键词已由 analyzeJd 一次性产出（searchKeywords），这里直接做本地检索，不再调模型
  const step = nextStep(state);
  if (!step) throw new Error("面试已结束");
  if (state.retry) return { bankRefs: [] }; // 原题重练不引入其他题目的评分依据
  const query = state.mode === "comprehensive" ? state.topics[step.topicIndex] : [
    state.focus,
    ...state.searchKeywords,
  ].join(" ");
  // 历史薄弱点只影响当前主题内的顺序，避免跨岗位带入无关题目。
  const prior = new Set(retrieveQuestions(state.pastWeaknesses.slice(0, 2).join(" "), 3).map(h => h.id));
  const rank = (hit: { score: number; id: string }) => hit.score * (prior.has(hit.id) ? 1.2 : 1);
  const hits = retrieveQuestions(query, 6).sort((a, b) => rank(b) - rank(a)).slice(0, 3);
  const bankRefs: BankRef[] = hits.map(({ id, topic, question }) => ({ id, topic, question }));
  return { bankRefs };
}

// 面试官：第 1 轮出首题，之后根据上一轮结构化评分的薄弱点和追问建议追问
export async function askQuestion(state: InterviewStateType) {
  const round = state.round + 1;
  let question: string;

  const step = nextStep(state);
  if (!step) throw new Error("面试已结束");
  const topic = state.topics?.[step.topicIndex] ?? state.focus;
  if (state.retry && round === 1) {
    question = state.retry.question;
  } else if (!step.followUp) {
    // 题库参考（RAG 检索结果拼进提示词；题库为空就不拼这一段）
    const bankHint =
      state.bankRefs.length > 0
        ? `可参考的题库题目（优先从中选一道与考察方向相关的题，可改写得更具体）：
${state.bankRefs.map((r, i) => `${i + 1}. [${r.topic}] ${r.question}`).join("\n")}`
        : "";
    // 历史薄弱点（记忆注入：有历史记录时优先复测）
    const weaknessHint =
      state.pastWeaknesses.length > 0
        ? `候选人过往面试暴露的薄弱点（仅优先复测与当前方向有关的内容）：
${state.pastWeaknesses.map((w, i) => `${i + 1}. ${w}`).join("\n")}`
        : "";

    const reply = await model.invoke(
      `你在面试一个「${state.level}」级别的候选人。当前考察方向：${topic}。请针对该方向提出一个新的面试问题。只问一个问题，不要给答案，不要寒暄。
${weaknessHint}
${bankHint}`
    );
    question = String(reply.content);
  } else {
    const ev = state.evaluation;
    const reply = await model.invoke(
      `你在面试一个「${state.level}」级别的候选人。当前考察方向：${topic}。
上一轮问题：${state.question}
候选人的回答：${state.answer}
上一轮得分：${ev?.score ?? 0}
薄弱点：${(ev?.weaknesses ?? []).join("；")}
建议追问方向：${ev?.followUpHint ?? ""}
请沿着"建议追问方向"提出一个更具体的追问（不要重复上一个问题）。只输出问题。`
    );
    question = String(reply.content);
  }

  return { round, question, ...step, bankRefs: step.followUp ? [] : state.bankRefs };
}

// 真人回答节点：interrupt 暂停图，等外部输入后恢复
export async function humanAnswer(state: InterviewStateType) {
  const answer = interrupt({
    round: state.round,
    question: state.question,
  }) as string;
  return { answer };
}

// 评分官：结构化输出，直接拿对象；同时把分数和薄弱点累计进 state，供最后写记忆用
export async function scoreAnswer(state: InterviewStateType) {
  const evaluation = await evaluateAnswer(state.question, state.answer, state.level, state.bankRefs);
  const breakdown = rubric.map(({ key, label }) => `${label} ${evaluation.dimensions[key].score}`).join("、");

  const topic = state.topics?.[state.topicIndex];
  const label = topic ? ` · ${topic}（${state.followUp ? "追问" : "主问题"}）` : "";
  const history =
    `${state.history}\n第 ${state.round} 轮${label}\nQ: ${state.question}\nA: ${state.answer}\n得分: ${evaluation.score} | 亮点: ${evaluation.strengths.join("；")} | 薄弱点: ${evaluation.weaknesses.join("；")} | 追问建议: ${evaluation.followUpHint}`.trim();

  return {
    evaluation,
    history: `${history}\n五维得分：${breakdown}`,
    scores: [...state.scores, evaluation.score],
    weaknesses: [...state.weaknesses, ...evaluation.weaknesses],
    rounds: [
      ...state.rounds,
      { round: state.round, question: state.question, answer: state.answer, evaluation,
        ...(state.retry && state.round === 1 ? { previousScore: state.retry.previousScore } : {}),
        ...(topic ? { topic, followUp: state.followUp } : {}) },
    ],
  };
}

// 报告：循环退出后生成总结，并把这场面试的得分与薄弱点写入本地记忆文件
export async function writeReport(state: InterviewStateType) {
  const reply = await model.invoke(
    `你是一位面试辅导老师。根据下面的模拟面试记录，给出一份简短评估报告：整体表现、最突出的 2 个薄弱点、接下来 1 周的学习建议。
面试级别：${state.level}
考察方向：${state.focus}
${state.mode === "comprehensive" ? "请按三个方向逐项引用主问题与追问的实际得分和回答证据，说明掌握情况，再给出综合建议。没有追问时不要虚构追问。" : ""}

面试记录：
${state.history}`
  );

  // 持久化：薄弱点 + 报告正文 + 结构化问答记录（供"我的面试记录"页回看）
  // 每条薄弱点截断到 120 字，避免记忆越来越大
  try {
    await appendSession(state.userId, {
      date: new Date().toISOString(),
      level: state.level,
      focus: state.focus,
      scores: state.scores,
      weaknesses: state.weaknesses.map((w) => w.slice(0, 120)),
      report: String(reply.content),
      rounds: state.rounds,
    });
  } catch (err) {
    // 记忆写失败不影响报告返回
    console.error("[memory] 写入面试记忆失败:", err);
    return { report: String(reply.content), reportSaved: false };
  }

  return { report: String(reply.content), reportSaved: true };
}

// 追问复用上轮上下文，切换方向时重新检索。
export function routeAfterScore(state: InterviewStateType): string {
  const step = nextStep(state);
  if (!step) return "report";
  return step.followUp ? "askQuestion" : "retrieveBank";
}

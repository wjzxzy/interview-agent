// 所有节点函数 + 条件边判断函数。图的结构在 graph.ts 里组装。

import { interrupt } from "@langchain/langgraph";
import { model, scoringModel, buildScorePrompt, MAX_ROUNDS, PASS_SCORE } from "./model.ts";
import { ScoreSchema, type BankRef, type InterviewStateType } from "./state.ts";
import { retrieveQuestions } from "./rag.ts";
import { appendSession, readSessions, recentWeaknesses } from "./memory.ts";

// 把评分专用模型（temperature 0，口径稳定）包装成"按 ScoreSchema 输出"的评分函数
const scorer = scoringModel.withStructuredOutput(ScoreSchema, { name: "score_answer" });

// S7.2：读取历史面试记忆，取出最近几场暴露的薄弱点，供出题节点重点复测
export async function loadMemory(state: InterviewStateType) {
  // 只读当前用户自己的历史记录（本地模式 userId 固定为 "local"）
  const sessions = await readSessions(state.userId);
  const pastWeaknesses = recentWeaknesses(sessions);
  return { pastWeaknesses };
}

// 岗位分析：提炼考察方向
export async function analyzeJd(state: InterviewStateType) {
  const reply = await model.invoke(
    `你是资深面试官。请从下面的岗位描述中提炼 3 个最核心的考察方向，用顿号分隔，只输出关键词，不要解释。
岗位描述：${state.jd}`
  );
  return { focus: String(reply.content) };
}

// S7.1：题库检索（RAG 的检索环节）。用"考察方向 + 历史薄弱点"去题库里挑最相关的 3 道题
export async function retrieveBank(state: InterviewStateType) {
  const baseQuery = [state.focus, ...state.pastWeaknesses.slice(0, 2)].join(" ");

  // 查询改写：让模型把考察方向扩写成同义/相关检索词，弥补关键词匹配对"换种说法"不敏感的短板
  // 改写失败（网络/模型异常）就退回原查询，不影响主流程
  let expansion = "";
  try {
    const reply = await model.invoke(
      `你是检索助手。请把下面的面试考察方向改写成 6-10 个用于检索题库的关键词，包含同义说法和英文术语，用顿号分隔，只输出关键词，不要解释。
考察方向：${state.focus}`
    );
    expansion = String(reply.content).replace(/\s+/g, " ").trim();
  } catch (err) {
    console.error("[retrieveBank] 查询改写失败，改用原始查询:", err);
  }

  const hits = retrieveQuestions([baseQuery, expansion].join(" "), 3);
  const bankRefs: BankRef[] = hits.map(({ id, topic, question }) => ({ id, topic, question }));
  return { bankRefs };
}

// 面试官：第 1 轮出首题，之后根据上一轮结构化评分的薄弱点和追问建议追问
export async function askQuestion(state: InterviewStateType) {
  const round = state.round + 1;
  let question: string;

  if (round === 1) {
    // 题库参考（RAG 检索结果拼进提示词；题库为空就不拼这一段）
    const bankHint =
      state.bankRefs.length > 0
        ? `可参考的题库题目（优先从中选一道与考察方向相关的题，可改写得更具体）：
${state.bankRefs.map((r, i) => `${i + 1}. [${r.topic}] ${r.question}`).join("\n")}`
        : "";
    // 历史薄弱点（记忆注入：有历史记录时优先复测）
    const weaknessHint =
      state.pastWeaknesses.length > 0
        ? `候选人过往面试暴露的薄弱点（请优先针对这些点设计第一题）：
${state.pastWeaknesses.map((w, i) => `${i + 1}. ${w}`).join("\n")}`
        : "";

    const reply = await model.invoke(
      `你在面试一个「${state.level}」级别的候选人。考察方向：${state.focus}。提出第一个面试问题，难度匹配「${state.level}」。只问一个问题，不要给答案，不要寒暄。
${weaknessHint}
${bankHint}`
    );
    question = String(reply.content);
  } else {
    const ev = state.evaluation;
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
  const evaluation = await scorer.invoke(buildScorePrompt(state.question, state.answer));

  const history =
    `${state.history}\n第 ${state.round} 轮\nQ: ${state.question}\nA: ${state.answer}\n得分: ${evaluation.score} | 亮点: ${evaluation.strengths.join("；")} | 薄弱点: ${evaluation.weaknesses.join("；")} | 追问建议: ${evaluation.followUpHint}`.trim();

  return {
    evaluation,
    history,
    scores: [...state.scores, evaluation.score],
    weaknesses: [...state.weaknesses, ...evaluation.weaknesses],
    rounds: [
      ...state.rounds,
      { round: state.round, question: state.question, answer: state.answer, evaluation },
    ],
  };
}

// 报告：循环退出后生成总结，并把这场面试的得分与薄弱点写入本地记忆文件
export async function writeReport(state: InterviewStateType) {
  const reply = await model.invoke(
    `你是一位面试辅导老师。根据下面的模拟面试记录，给出一份简短评估报告：整体表现、最突出的 2 个薄弱点、接下来 1 周的学习建议。
面试级别：${state.level}
考察方向：${state.focus}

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
  }

  return { report: String(reply.content) };
}

// 条件边：过关或到轮数上限就去出报告，否则回面试官继续追问
export function routeAfterScore(state: InterviewStateType): string {
  const score = state.evaluation?.score ?? 0;
  if (score >= PASS_SCORE) return "report";
  if (state.round >= MAX_ROUNDS) return "report";
  return "askQuestion";
}

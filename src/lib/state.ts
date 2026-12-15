// 全项目共用的"数据定义"：评分 schema 和面试状态。
// 放在 lib/ 里，S5 命令行版和 S6 网页版都从这里 import，保证两边状态结构一致。

import { Annotation } from "@langchain/langgraph";
import { z } from "zod";

// ---------- 评分结果的 Zod schema ----------
export const ScoreSchema = z.object({
  score: z.number().int().min(0).max(10).describe("0-10 的整数得分，7 分及格"),
  strengths: z.array(z.string()).describe("回答中做得好的 1-2 个点"),
  weaknesses: z.array(z.string()).describe("回答暴露的 1-2 个薄弱点，要具体"),
  followUpHint: z.string().describe("建议面试官下一轮追问的一个具体方向或问题"),
});

// 从 schema 推导出的 TS 类型（只维护 schema 这一份定义）
export type Evaluation = z.infer<typeof ScoreSchema>;

// 题库题目引用（由检索节点写入 state，前端和提示词都用它）
export interface BankRef {
  id: string;
  topic: string;
  question: string;
}

// 岗位分析的结构化输出：一次模型调用同时产出"考察方向"和"检索关键词"，
// 这样 retrieveBank 节点不需要再单独调一次模型做查询改写（省一次完整 LLM 往返）
export const JdAnalysisSchema = z.object({
  focus: z.string().describe("3 个最核心的考察方向，用顿号分隔"),
  searchKeywords: z
    .array(z.string())
    .describe("用于检索题库的 6-10 个关键词，包含同义说法和英文术语"),
});
export type JdAnalysis = z.infer<typeof JdAnalysisSchema>;

// 单轮问答记录（结构化保存，用于复盘页展示和历史报告持久化）
export interface RoundRecord {
  round: number;
  question: string;
  answer: string;
  evaluation: Evaluation;
}

// ---------- 面试状态（state） ----------
export const InterviewState = Annotation.Root({
  jd: Annotation<string>(),
  level: Annotation<string>(),
  focus: Annotation<string>(),
  round: Annotation<number>(),
  question: Annotation<string>(),
  answer: Annotation<string>(),
  evaluation: Annotation<Evaluation | null>(),
  history: Annotation<string>(),
  report: Annotation<string>(),
  // S7.1：RAG 检索出的题库参考题
  bankRefs: Annotation<BankRef[]>(),
  // S7.2：从历史面试记忆里读出的薄弱点（本场要重点复测的）
  pastWeaknesses: Annotation<string[]>(),
  // S7.2：本场每一轮的得分和薄弱点累计，面试结束时写回记忆文件
  scores: Annotation<number[]>(),
  weaknesses: Annotation<string[]>(),
  // 多用户隔离：当前面试归属的用户（数据库模式下是 users.id 的字符串，本地模式固定 "local"）
  userId: Annotation<string>(),
  // 每一轮的结构化问答与评分（随报告一起持久化，供"我的面试记录"详情页展示）
  rounds: Annotation<RoundRecord[]>(),
  // 岗位分析顺带产出的检索关键词（供题库检索使用）
  searchKeywords: Annotation<string[]>(),
});

export type InterviewStateType = typeof InterviewState.State;

// 初始 state 的默认值：每个入口（命令行 / 网页）都用它来组装初始值，避免漏字段
export const initialInterviewState: InterviewStateType = {
  jd: "",
  level: "实习",
  focus: "",
  round: 0,
  question: "",
  answer: "",
  evaluation: null,
  history: "",
  report: "",
  bankRefs: [],
  pastWeaknesses: [],
  scores: [],
  weaknesses: [],
  userId: "local",
  rounds: [],
  searchKeywords: [],
};

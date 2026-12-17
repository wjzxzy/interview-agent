import { scoringModel, buildScorePrompt } from "./model.ts";
import { RawScoreSchema, finalizeScore, type BankRef } from "./state.ts";
import { questionBank } from "./rag.ts";

const scorer = scoringModel.withStructuredOutput(RawScoreSchema, { name: "score_answer", includeRaw: true });

// 仅兼容线上出现的单个多余右括号。拒绝截断、拼接或字段不合法的评分。
function recoverScore(calls: { function: { name: string; arguments: string } }[] | undefined) {
  if (calls?.length !== 1 || calls[0].function?.name !== "score_answer") return null;
  const args = calls[0].function.arguments;
  if (typeof args !== "string" || !args.trimEnd().endsWith("}")) return null;
  try {
    const result = RawScoreSchema.safeParse(JSON.parse(args.trimEnd().slice(0, -1)));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export async function evaluateAnswer(question: string, answer: string, level = "实习", refs: BankRef[] = []) {
  const references = refs.map(ref => questionBank.find(q => q.id === ref.id))
    .map(q => q ? `${q.question} 要点：${q.keyPoints.join("；")}` : "")
    .filter(Boolean).join("\n");
  const { parsed, raw } = await scorer.invoke(buildScorePrompt(question, answer, level, references));
  const score = parsed ?? recoverScore(raw.additional_kwargs.tool_calls);
  if (!score) throw new Error("评分结果格式异常");
  return finalizeScore(score);
}

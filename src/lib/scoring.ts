import { scoringModel, buildScorePrompt } from "./model.ts";
import { RawScoreSchema, finalizeScore, type BankRef } from "./state.ts";
import { questionBank } from "./rag.ts";

const scorer = scoringModel.withStructuredOutput(RawScoreSchema, { name: "score_answer" });

export async function evaluateAnswer(question: string, answer: string, level = "实习", refs: BankRef[] = []) {
  const references = refs.map(ref => questionBank.find(q => q.id === ref.id))
    .map(q => q ? `${q.question} 要点：${q.keyPoints.join("；")}` : "")
    .filter(Boolean).join("\n");
  const raw = await scorer.invoke(buildScorePrompt(question, answer, level, references));
  return finalizeScore(raw);
}

import type { InterviewStateType } from "./state.ts";
import { MAX_ROUNDS, PASS_SCORE } from "./model.ts";

// 路由、检索和出题读取同一份决策，只有出题成功后才更新进度。
export function nextStep(state: InterviewStateType) {
  if (state.round === 0) return { topicIndex: 0, followUp: false };
  const score = state.evaluation?.score ?? 0;
  // 兼容尚未包含 mode 的旧存档。
  if (state.mode !== "comprehensive") {
    if (score >= PASS_SCORE || state.round >= MAX_ROUNDS) return null;
    return { topicIndex: 0, followUp: true };
  }
  if (!state.followUp && score < PASS_SCORE) {
    return { topicIndex: state.topicIndex, followUp: true };
  }
  const nextIdx = state.topicIndex + 1;
  if (nextIdx >= state.topics.length) return null;
  return { topicIndex: nextIdx, followUp: false };
}

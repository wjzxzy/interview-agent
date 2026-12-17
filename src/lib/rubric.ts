export const rubric = [
  { key: "accuracy", label: "技术正确性", weight: 40 },
  { key: "coverage", label: "知识覆盖度", weight: 25 },
  { key: "depth", label: "理解深度", weight: 15 },
  { key: "practice", label: "实践能力", weight: 10 },
  { key: "clarity", label: "表达逻辑", weight: 10 },
] as const;

export type RubricKey = (typeof rubric)[number]["key"];

export function weightedScore(
  dimensions: Record<RubricKey, { score: number }>,
): number {
  let total = 0;
  for (const { key, weight } of rubric) {
    total += dimensions[key].score * weight;
  }
  return total / 100;
}

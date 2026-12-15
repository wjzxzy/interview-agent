// 模型与全局常量：全项目只在这里创建模型实例，其他文件 import 使用。

import "dotenv/config";
import { ChatDeepSeek } from "@langchain/deepseek";

// 通用模型（出题 / 追问 / 改写 / 报告），temperature 0.3 兼顾稳定与表达
export const model = new ChatDeepSeek({
  model: "deepseek-chat",
  temperature: 0.3,
});

// 评分专用模型：temperature 0，同样回答每次得分尽量一致（评分一致性评测用）
export const scoringModel = new ChatDeepSeek({
  model: "deepseek-chat",
  temperature: 0,
});

export const MAX_ROUNDS = 3; // 最多面几轮，防止无限追问
export const PASS_SCORE = 7; // 过关分数线

// 统一的评分提示词（评分节点和评测脚本共用同一份，避免"评的分"和"测的分"口径不一致）
// 带评分锚点：给出每个分段的含义，减少模型自由发挥造成的分数漂移
export function buildScorePrompt(question: string, answer: string): string {
  return `你是严格的技术面试官，给候选人的回答打分（0-10 的整数，7 分及格）。
评分标准：
- 0-2 分：答非所问、空白或完全错误
- 3-4 分：只说出表面概念，缺少关键细节或例子
- 5-6 分：方向正确、要点部分覆盖，但不够深入或有明显遗漏
- 7-8 分：要点完整、有具体例子或实现细节，基本达到岗位要求
- 9-10 分：全面准确、有深度或有自己的思考

问题：${question}
候选人回答：${answer}

请给出分数、回答亮点、薄弱点，以及下一轮建议追问的方向。`;
}

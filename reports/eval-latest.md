# 评测结果（2026/12/15 21:19:55）

```
== 评分评测（固定样例 + 期望区间）==
  ✓ s01-strong-chain-agent: 得分 8（期望 7-10）| 关键词: -
  ✓ s02-strong-any-unknown: 得分 8（期望 7-10）| 关键词: -
  ✓ s03-weak-rag-vague: 得分 2（期望 0-4）| 关键词: 命中 检索,流程,切分,向量
  ✓ s04-weak-blank-interrupt: 得分 0（期望 0-3）| 关键词: 命中 interrupt,恢复,暂停,checkpoint
  ✓ s05-mid-sse-websocket: 得分 4（期望 4-7）| 关键词: -
  ✓ s06-mid-token-cost: 得分 3（期望 3-7）| 关键词: -
评分评测通过：6/6

== 检索评测（查询 -> top3 是否命中预期题目）==
  ✓ "检索增强生成是什么" → [rag-01, rag-03, rag-02]（期望含 rag-01）
  ✓ "函数调用 function calling 怎么工作" → [agent-01, lg-01, agent-02]（期望含 agent-01）
  ✓ "checkpointer 断点续传和存档" → [lg-04, ts-01, lg-03]（期望含 lg-03/lg-04）
  ✓ "提示模板是什么" → [lc-02, eng-03, eng-02]（期望含 lc-02）
  ✓ "怎么防止 Agent 死循环" → [agent-02, lg-02, agent-03]（期望含 agent-02）
  ✓ "向量检索 召回率 精确率" → [rag-03, rag-01, rag-02]（期望含 rag-03）
  ✓ "SSE 流式推送为什么适合对话" → [eng-04, lg-04, eng-02]（期望含 eng-04）
  ✓ "结构化输出和 JSON schema" → [lc-03, agent-01, eng-04]（期望含 lc-03）
检索评测通过：8/8

总计通过：14/14
```

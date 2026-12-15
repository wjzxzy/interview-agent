// S7.2 跨场次薄弱点记忆：把每场面试的得分和薄弱点存到本地 data/memory.json，下次开场时读出来重点复测。
// 用本地 JSON 文件最简单直观；生产环境应换成数据库（多实例、多用户、并发写入都不是文件擅长的）。

import fs from "node:fs";
import path from "node:path";

export interface MemorySession {
  date: string; // ISO 时间
  level: string;
  focus: string;
  scores: number[];
  weaknesses: string[];
}

// 本地开发时 process.cwd() 就是项目根目录，所以文件在 面试模拟/data/memory.json
const MEMORY_FILE = path.join(process.cwd(), "data", "memory.json");

// 读全部历史记录；文件不存在或格式损坏时当作"没有历史"，不让程序崩
export function readSessions(): MemorySession[] {
  try {
    const raw = fs.readFileSync(MEMORY_FILE, "utf8");
    const data = JSON.parse(raw) as { sessions?: MemorySession[] };
    return Array.isArray(data.sessions) ? data.sessions : [];
  } catch {
    return [];
  }
}

// 追加一场面试记录
export function appendSession(session: MemorySession): void {
  const sessions = readSessions();
  sessions.push(session);
  fs.mkdirSync(path.dirname(MEMORY_FILE), { recursive: true });
  fs.writeFileSync(MEMORY_FILE, JSON.stringify({ sessions }, null, 2), "utf8");
}

// 从最近几场面试里提取薄弱点：越新的越靠前，去重，最多取 maxItems 条
export function recentWeaknesses(
  sessions: MemorySession[],
  maxSessions = 2,
  maxItems = 4
): string[] {
  const result: string[] = [];
  for (const s of sessions.slice(-maxSessions).reverse()) {
    for (const w of s.weaknesses) {
      const text = w.trim();
      if (text && !result.includes(text)) result.push(text);
      if (result.length >= maxItems) return result;
    }
  }
  return result;
}

// 给页面开场表单用的小结：一共面过几场、这次会重点复测哪些薄弱点
export function memoryPreview(): { sessionCount: number; weaknesses: string[] } {
  const sessions = readSessions();
  return {
    sessionCount: sessions.length,
    weaknesses: recentWeaknesses(sessions),
  };
}

// 跨场次薄弱点记忆（S7.2 + S8 + S9 多用户隔离）：
//   配了 DATABASE_URL → 存 Postgres 的 interview_sessions 表，按 user_id 隔离（每个账号只看自己的历史）
//   没配             → 存本地 data/memory.json 文件（本地单用户，零依赖）
// 两套存储对外暴露同一组 async 函数，调用方（节点、接口）不需要关心底层是哪一种。

import fs from "node:fs";
import path from "node:path";
import type pg from "pg";
import { getPool } from "./db.ts";

export interface MemorySession {
  date: string; // ISO 时间
  level: string;
  focus: string;
  scores: number[];
  weaknesses: string[];
}

// ---------- 本地文件实现（单用户） ----------

// 本地开发时 process.cwd() 就是项目根目录，所以文件在 面试模拟/data/memory.json
const MEMORY_FILE = path.join(process.cwd(), "data", "memory.json");

function readSessionsFromFile(): MemorySession[] {
  try {
    const raw = fs.readFileSync(MEMORY_FILE, "utf8");
    const data = JSON.parse(raw) as { sessions?: MemorySession[] };
    return Array.isArray(data.sessions) ? data.sessions : [];
  } catch {
    return []; // 文件不存在或格式损坏时当作"没有历史"，不让程序崩
  }
}

function appendSessionToFile(session: MemorySession): void {
  const sessions = readSessionsFromFile();
  sessions.push(session);
  fs.mkdirSync(path.dirname(MEMORY_FILE), { recursive: true });
  fs.writeFileSync(MEMORY_FILE, JSON.stringify({ sessions }, null, 2), "utf8");
}

// ---------- Postgres 实现（按 user_id 隔离） ----------

const CREATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS interview_sessions (
    id serial PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT now(),
    level text NOT NULL,
    focus text NOT NULL,
    scores jsonb NOT NULL DEFAULT '[]'::jsonb,
    weaknesses jsonb NOT NULL DEFAULT '[]'::jsonb,
    user_id text NOT NULL DEFAULT 'local'
  )
`;
// 兼容旧表：S8 之前建的 interview_sessions 没有 user_id 列，启动时自动补上
const ADD_USER_ID_SQL = `ALTER TABLE interview_sessions ADD COLUMN IF NOT EXISTS user_id text NOT NULL DEFAULT 'local'`;

// 建表/迁移只做一次（幂等 SQL），后续查询不再重复执行
let tableReady: Promise<void> | undefined;
function ensureMemoryTable(pool: pg.Pool): Promise<void> {
  if (!tableReady) {
    tableReady = (async () => {
      await pool.query(CREATE_TABLE_SQL);
      await pool.query(ADD_USER_ID_SQL);
    })().catch((err) => {
      tableReady = undefined; // 失败不缓存，下次重试
      throw err;
    });
  }
  return tableReady;
}

async function readSessionsFromDb(pool: pg.Pool, userId: string): Promise<MemorySession[]> {
  await ensureMemoryTable(pool);
  const result = await pool.query(
    `SELECT created_at, level, focus, scores, weaknesses
     FROM interview_sessions WHERE user_id = $1 ORDER BY id ASC`,
    [userId]
  );
  return result.rows.map((row) => ({
    date: new Date(row.created_at as string | Date).toISOString(),
    level: String(row.level ?? ""),
    focus: String(row.focus ?? ""),
    scores: Array.isArray(row.scores) ? (row.scores as number[]) : [],
    weaknesses: Array.isArray(row.weaknesses) ? (row.weaknesses as string[]) : [],
  }));
}

async function appendSessionToDb(pool: pg.Pool, userId: string, session: MemorySession): Promise<void> {
  await ensureMemoryTable(pool);
  await pool.query(
    `INSERT INTO interview_sessions (level, focus, scores, weaknesses, user_id)
     VALUES ($1, $2, $3::jsonb, $4::jsonb, $5)`,
    [
      session.level,
      session.focus,
      JSON.stringify(session.scores),
      JSON.stringify(session.weaknesses),
      userId,
    ]
  );
}

// ---------- 对外统一接口 ----------

// 读某个用户的全部历史记录（按时间先后）
export async function readSessions(userId: string): Promise<MemorySession[]> {
  const pool = getPool();
  if (pool) return readSessionsFromDb(pool, userId);
  return readSessionsFromFile();
}

// 追加一场面试记录（写到 userId 名下）
export async function appendSession(userId: string, session: MemorySession): Promise<void> {
  const pool = getPool();
  if (pool) {
    await appendSessionToDb(pool, userId, session);
    return;
  }
  appendSessionToFile(session);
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
export async function memoryPreview(
  userId: string
): Promise<{ sessionCount: number; weaknesses: string[] }> {
  const sessions = await readSessions(userId);
  return {
    sessionCount: sessions.length,
    weaknesses: recentWeaknesses(sessions),
  };
}

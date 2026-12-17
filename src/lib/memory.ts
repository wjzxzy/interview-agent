// 跨场次薄弱点记忆（S7.2 + S8 + S9 多用户隔离）：
//   配了 DATABASE_URL → 存 Postgres 的 interview_sessions 表，按 user_id 隔离（每个账号只看自己的历史）
//   没配             → 存本地 data/memory.json 文件（本地单用户，零依赖）
// 两套存储对外暴露同一组 async 函数，调用方（节点、接口）不需要关心底层是哪一种。

import fs from "node:fs";
import path from "node:path";
import type pg from "pg";
import { getPool } from "./db.ts";
import type { RoundRecord } from "./state.ts";

export interface MemorySession {
  date: string; // ISO 时间
  level: string;
  focus: string;
  scores: number[];
  weaknesses: string[];
  report: string; // 评估报告正文（Markdown）
  rounds: RoundRecord[]; // 每轮的结构化问答与评分
}

// "我的面试记录"列表项（不含报告正文和问答明细，详情页再取）
export interface HistorySummary {
  id: string;
  date: string;
  level: string;
  focus: string;
  scores: number[];
  weaknessCount: number;
}

// ---------- 本地文件实现（单用户） ----------

// 本地开发时 process.cwd() 就是项目根目录，所以文件在 面试模拟/data/memory.json
const MEMORY_FILE = path.join(process.cwd(), "data", "memory.json");

function readArchive() {
  try {
    const raw = fs.readFileSync(MEMORY_FILE, "utf8");
    const data = JSON.parse(raw) as { sessions?: Partial<MemorySession>[] };
    if (!Array.isArray(data?.sessions) || data.sessions.some(s => !s || typeof s !== "object" || Array.isArray(s))) {
      throw new Error("历史文件结构异常，已停止写入");
    }
    return { ...data, sessions: data.sessions };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { sessions: [] as Partial<MemorySession>[] };
    throw error;
  }
}

function readSessionsFromFile(): MemorySession[] {
  const data = readArchive();
  // 兼容早期没有 report / rounds 字段的旧记录
  return data.sessions.map((s) => ({
    date: String(s.date ?? ""),
    level: String(s.level ?? ""),
    focus: String(s.focus ?? ""),
    scores: Array.isArray(s.scores) ? (s.scores as number[]) : [],
    weaknesses: Array.isArray(s.weaknesses) ? (s.weaknesses as string[]) : [],
    report: typeof s.report === "string" ? s.report : "",
    rounds: Array.isArray(s.rounds) ? (s.rounds as RoundRecord[]) : [],
  }));
}

function appendSessionToFile(session: MemorySession): void {
  const archive = readArchive();
  archive.sessions.push(session);
  fs.mkdirSync(path.dirname(MEMORY_FILE), { recursive: true });
  // 同目录写完再替换，保留旧版本的未知字段，避免中途失败截断历史。
  const temp = MEMORY_FILE + "." + crypto.randomUUID() + ".tmp";
  try {
    fs.writeFileSync(temp, JSON.stringify(archive, null, 2), { flag: "wx", encoding: "utf8" });
    fs.renameSync(temp, MEMORY_FILE);
  } finally {
    fs.rmSync(temp, { force: true });
  }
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
    user_id text NOT NULL DEFAULT 'local',
    report text NOT NULL DEFAULT '',
    rounds jsonb NOT NULL DEFAULT '[]'::jsonb
  )
`;
// 兼容旧表：早期建的 interview_sessions 没有 user_id / report / rounds 列，启动时自动补上（幂等）
const ADD_COLUMNS_SQL = [
  `ALTER TABLE interview_sessions ADD COLUMN IF NOT EXISTS user_id text NOT NULL DEFAULT 'local'`,
  `ALTER TABLE interview_sessions ADD COLUMN IF NOT EXISTS report text NOT NULL DEFAULT ''`,
  `ALTER TABLE interview_sessions ADD COLUMN IF NOT EXISTS rounds jsonb NOT NULL DEFAULT '[]'::jsonb`,
];

// 建表/迁移只做一次（幂等 SQL），后续查询不再重复执行
let tableReady: Promise<void> | undefined;
function ensureMemoryTable(pool: pg.Pool): Promise<void> {
  if (!tableReady) {
    tableReady = (async () => {
      await pool.query(CREATE_TABLE_SQL);
      for (const sql of ADD_COLUMNS_SQL) await pool.query(sql);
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
    `SELECT created_at, level, focus, scores, weaknesses, report, rounds
     FROM interview_sessions WHERE user_id = $1 ORDER BY id ASC`,
    [userId]
  );
  return result.rows.map((row) => ({
    date: new Date(row.created_at as string | Date).toISOString(),
    level: String(row.level ?? ""),
    focus: String(row.focus ?? ""),
    scores: Array.isArray(row.scores) ? (row.scores as number[]) : [],
    weaknesses: Array.isArray(row.weaknesses) ? (row.weaknesses as string[]) : [],
    report: String(row.report ?? ""),
    rounds: Array.isArray(row.rounds) ? (row.rounds as RoundRecord[]) : [],
  }));
}

async function appendSessionToDb(pool: pg.Pool, userId: string, session: MemorySession): Promise<void> {
  await ensureMemoryTable(pool);
  await pool.query(
    `INSERT INTO interview_sessions (level, focus, scores, weaknesses, user_id, report, rounds)
     VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7::jsonb)`,
    [
      session.level,
      session.focus,
      JSON.stringify(session.scores),
      JSON.stringify(session.weaknesses),
      userId,
      session.report,
      JSON.stringify(session.rounds),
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

// ---------- 历史记录查询（"我的面试记录"页用） ----------

// 列表：按时间倒序，只返回摘要（不含报告正文与问答明细）
export async function listHistory(userId: string): Promise<HistorySummary[]> {
  const pool = getPool();
  if (pool) {
    await ensureMemoryTable(pool);
    const result = await pool.query(
      `SELECT id, created_at, level, focus, scores, weaknesses
       FROM interview_sessions WHERE user_id = $1 ORDER BY id DESC`,
      [userId]
    );
    return result.rows.map((row) => ({
      id: String(row.id),
      date: new Date(row.created_at as string | Date).toISOString(),
      level: String(row.level ?? ""),
      focus: String(row.focus ?? ""),
      scores: Array.isArray(row.scores) ? (row.scores as number[]) : [],
      weaknessCount: Array.isArray(row.weaknesses) ? row.weaknesses.length : 0,
    }));
  }

  // 本地文件模式：用数组下标当 id（倒序返回）
  const sessions = readSessionsFromFile();
  return sessions
    .map((s, index) => ({ s, id: String(index) }))
    .reverse()
    .map(({ s, id }) => ({
      id,
      date: s.date,
      level: s.level,
      focus: s.focus,
      scores: s.scores,
      weaknessCount: s.weaknesses.length,
    }));
}

// 详情：按 id 取某一场的完整记录；必须同时匹配 userId（防止越权查看别人的记录）
export async function getHistorySession(
  userId: string,
  id: string
): Promise<MemorySession | null> {
  const pool = getPool();
  if (pool) {
    await ensureMemoryTable(pool);
    const numericId = Number(id);
    if (!Number.isInteger(numericId) || numericId <= 0) return null;
    const result = await pool.query(
      `SELECT created_at, level, focus, scores, weaknesses, report, rounds
       FROM interview_sessions WHERE id = $1 AND user_id = $2`,
      [numericId, userId]
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      date: new Date(row.created_at as string | Date).toISOString(),
      level: String(row.level ?? ""),
      focus: String(row.focus ?? ""),
      scores: Array.isArray(row.scores) ? (row.scores as number[]) : [],
      weaknesses: Array.isArray(row.weaknesses) ? (row.weaknesses as string[]) : [],
      report: String(row.report ?? ""),
      rounds: Array.isArray(row.rounds) ? (row.rounds as RoundRecord[]) : [],
    };
  }

  const index = Number(id);
  const sessions = readSessionsFromFile();
  if (!Number.isInteger(index) || index < 0 || index >= sessions.length) return null;
  return sessions[index];
}

// 从最近几场面试里提取薄弱点：越新的越靠前，去重，最多取 maxItems 条
export function recentWeaknesses(
  sessions: Pick<MemorySession, "weaknesses">[],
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
  const pool = getPool();
  if (pool) {
    await ensureMemoryTable(pool);
    // 开场无需从数据库下载历次长报告和完整问答。
    const { rows } = await pool.query(
      `SELECT weaknesses, COUNT(*) OVER () AS total
       FROM interview_sessions WHERE user_id = $1 ORDER BY id DESC LIMIT 2`,
      [userId]
    );
    const recent = rows.map(row => ({
      weaknesses: Array.isArray(row.weaknesses) ? row.weaknesses : [],
    })).reverse();
    return { sessionCount: Number(rows[0]?.total ?? 0), weaknesses: recentWeaknesses(recent) };
  }
  const sessions = readSessionsFromFile();
  return {
    sessionCount: sessions.length,
    weaknesses: recentWeaknesses(sessions),
  };
}

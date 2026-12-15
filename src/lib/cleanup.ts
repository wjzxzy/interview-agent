// checkpoint 过期清理（S12）：
// 每场面试会在 checkpoints / checkpoint_blobs / checkpoint_writes 三张表里留下多条记录，
// 不清理会越积越多。这里用 interview_threads 记录每场面试的归属和最近活动时间，
// 清理规则：超过 CHECKPOINT_RETENTION_DAYS（默认 7 天）没有新活动的会话，连同三张表的 checkpoint 一起删掉。
// 触发方式：① 冷启动初始化图时顺带执行（24 小时内最多真正跑一次）② 手动 `npm run cleanup`。

import type pg from "pg";
import { getPool } from "./db.ts";

const DEFAULT_RETENTION_DAYS = 7;
const AUTO_CLEAN_INTERVAL_HOURS = 24;

let tablesReady: Promise<void> | undefined;
export function ensureThreadsTables(pool: pg.Pool): Promise<void> {
  if (!tablesReady) {
    tablesReady = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS interview_threads (
          thread_id text PRIMARY KEY,
          user_id text NOT NULL DEFAULT 'local',
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS maintenance_state (
          key text PRIMARY KEY,
          value timestamptz NOT NULL
        )
      `);
    })().catch((err) => {
      tablesReady = undefined;
      throw err;
    });
  }
  return tablesReady;
}

// 开始一场面试时登记 thread（记录归属用户和创建时间）
export async function registerInterviewThread(threadId: string, userId: string): Promise<void> {
  const pool = getPool();
  if (!pool) return;
  await ensureThreadsTables(pool);
  await pool.query(
    `INSERT INTO interview_threads (thread_id, user_id) VALUES ($1, $2)
     ON CONFLICT (thread_id) DO NOTHING`,
    [threadId, userId]
  );
}

// 每回答一轮就更新一次"最近活动时间"，清理时按它判断是否过期
export async function touchInterviewThread(threadId: string): Promise<void> {
  const pool = getPool();
  if (!pool) return;
  await ensureThreadsTables(pool);
  await pool.query(`UPDATE interview_threads SET updated_at = now() WHERE thread_id = $1`, [threadId]);
}

export function retentionDays(): number {
  const raw = Number(process.env.CHECKPOINT_RETENTION_DAYS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_RETENTION_DAYS;
}

// 真正执行清理：找出过期 thread，在一个事务里删掉三张 checkpoint 表和登记记录
export async function cleanupExpiredThreads(
  pool: pg.Pool,
  days = retentionDays()
): Promise<{ threads: number }> {
  await ensureThreadsTables(pool);
  const dayCount = Math.max(1, Math.ceil(days));

  const old = await pool.query(
    `SELECT thread_id FROM interview_threads
     WHERE updated_at < now() - ($1::int * interval '1 day')`,
    [dayCount]
  );
  const ids = old.rows.map((r) => String(r.thread_id));
  if (ids.length === 0) return { threads: 0 };

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`DELETE FROM checkpoint_writes WHERE thread_id = ANY($1::text[])`, [ids]);
    await client.query(`DELETE FROM checkpoint_blobs WHERE thread_id = ANY($1::text[])`, [ids]);
    await client.query(`DELETE FROM checkpoints WHERE thread_id = ANY($1::text[])`, [ids]);
    await client.query(`DELETE FROM interview_threads WHERE thread_id = ANY($1::text[])`, [ids]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return { threads: ids.length };
}

// 自动清理：24 小时内最多真正清理一次（用 maintenance_state 表记录上次执行时间，多实例共享）
export async function maybeAutoCleanup(pool: pg.Pool): Promise<{ threads: number }> {
  await ensureThreadsTables(pool);
  const last = await pool.query(
    `SELECT value FROM maintenance_state WHERE key = 'checkpoint_cleanup'`
  );
  const lastValue = last.rows[0]?.value;
  const lastRun = lastValue ? new Date(lastValue as string | Date).getTime() : 0;
  if (Date.now() - lastRun < AUTO_CLEAN_INTERVAL_HOURS * 3600 * 1000) {
    return { threads: 0 };
  }

  const result = await cleanupExpiredThreads(pool);
  await pool.query(
    `INSERT INTO maintenance_state (key, value) VALUES ('checkpoint_cleanup', now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`
  );
  return result;
}

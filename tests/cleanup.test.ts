import { afterEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { cleanupExpiredThreads, retentionDays } from "../src/lib/cleanup.ts";

// 用假的连接池验证清理逻辑（不需要真实数据库，可在 CI 离线运行）
function makeFakePool(oldThreadIds: string[], options?: { failOnDelete?: boolean }) {
  const poolQueries: { sql: string; params?: unknown[] }[] = [];
  const clientQueries: { sql: string }[] = [];
  let connectCalls = 0;
  let released = 0;

  const pool = {
    query: async (sql: string, params?: unknown[]) => {
      poolQueries.push({ sql, params });
      if (sql.includes("SELECT thread_id FROM interview_threads")) {
        return { rows: oldThreadIds.map((thread_id) => ({ thread_id })) };
      }
      return { rows: [] };
    },
    connect: async () => {
      connectCalls++;
      return {
        query: async (sql: string) => {
          clientQueries.push({ sql });
          if (options?.failOnDelete && sql.startsWith("DELETE FROM checkpoint_writes")) {
            throw new Error("模拟删除失败");
          }
          return { rows: [] };
        },
        release: () => {
          released++;
        },
      };
    },
  };

  return {
    pool: pool as unknown as Pool,
    poolQueries,
    clientQueries,
    getConnectCalls: () => connectCalls,
    getReleased: () => released,
  };
}

describe("retentionDays", () => {
  const original = process.env.CHECKPOINT_RETENTION_DAYS;
  afterEach(() => {
    if (original === undefined) delete process.env.CHECKPOINT_RETENTION_DAYS;
    else process.env.CHECKPOINT_RETENTION_DAYS = original;
  });

  it("未配置或非法值使用默认 7 天", () => {
    delete process.env.CHECKPOINT_RETENTION_DAYS;
    expect(retentionDays()).toBe(7);
    process.env.CHECKPOINT_RETENTION_DAYS = "-1";
    expect(retentionDays()).toBe(7);
    process.env.CHECKPOINT_RETENTION_DAYS = "abc";
    expect(retentionDays()).toBe(7);
  });

  it("配置了正数则生效", () => {
    process.env.CHECKPOINT_RETENTION_DAYS = "30";
    expect(retentionDays()).toBe(30);
  });
});

describe("cleanupExpiredThreads", () => {
  it("有过期会话时：事务内删除三张 checkpoint 表 + 登记表，并提交", async () => {
    const fake = makeFakePool(["old-1", "old-2"]);
    const result = await cleanupExpiredThreads(fake.pool, 7);

    expect(result).toEqual({ threads: 2 });
    expect(fake.getConnectCalls()).toBe(1);
    expect(fake.getReleased()).toBe(1);

    // 查询过期会话时把天数作为参数传入（避免拼接 SQL）
    const select = fake.poolQueries.find((q) => q.sql.includes("SELECT thread_id FROM interview_threads"));
    expect(select?.params).toEqual([7]);
    expect(select?.sql).toContain("updated_at < now()");

    const sqls = fake.clientQueries.map((q) => q.sql);
    expect(sqls[0]).toBe("BEGIN");
    expect(sqls[sqls.length - 1]).toBe("COMMIT");
    expect(sqls.some((s) => s.includes("DELETE FROM checkpoint_writes"))).toBe(true);
    expect(sqls.some((s) => s.includes("DELETE FROM checkpoint_blobs"))).toBe(true);
    expect(sqls.some((s) => s.includes("DELETE FROM checkpoints"))).toBe(true);
    expect(sqls.some((s) => s.includes("DELETE FROM interview_threads"))).toBe(true);
  });

  it("没有过期会话时什么都不删，也不开事务", async () => {
    const fake = makeFakePool([]);
    const result = await cleanupExpiredThreads(fake.pool, 7);
    expect(result).toEqual({ threads: 0 });
    expect(fake.getConnectCalls()).toBe(0);
    expect(fake.clientQueries).toHaveLength(0);
  });

  it("小数天数向上取整且至少 1 天", async () => {
    const fake = makeFakePool([]);
    await cleanupExpiredThreads(fake.pool, 0.2);
    const select = fake.poolQueries.find((q) => q.sql.includes("SELECT thread_id FROM interview_threads"));
    expect(select?.params).toEqual([1]);
  });

  it("删除过程中出错会回滚事务并继续抛出错误", async () => {
    const fake = makeFakePool(["old-1"], { failOnDelete: true });
    await expect(cleanupExpiredThreads(fake.pool, 7)).rejects.toThrow("模拟删除失败");
    const sqls = fake.clientQueries.map((q) => q.sql);
    expect(sqls).toContain("ROLLBACK");
    expect(sqls).not.toContain("COMMIT");
    expect(fake.getReleased()).toBe(1);
  });
});

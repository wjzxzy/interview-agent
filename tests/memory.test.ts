import { expect, it, vi } from "vitest";
import fs from "node:fs";
import { getPool } from "../src/lib/db.ts";
import { appendSession, memoryPreview } from "../src/lib/memory.ts";

vi.mock("../src/lib/db.ts", () => ({ getPool: vi.fn(() => null) }));

const session = { level: "实习", date: "", report: "新报告", scores: [], weaknesses: [], rounds: [], focus: "JS" };

it.each(["{", "{}", '{"sessions":[null]}'])("本地历史损坏不覆盖原文件 %s", async raw => {
  const read = vi.spyOn(fs, "readFileSync").mockReturnValue(raw);
  const write = vi.spyOn(fs, "writeFileSync").mockImplementation(() => {});
  const rename = vi.spyOn(fs, "renameSync").mockImplementation(() => {});
  try {
    await expect(appendSession("local", session)).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
    expect(rename).not.toHaveBeenCalled();
  } finally {
    read.mockRestore();
    write.mockRestore();
    rename.mockRestore();
  }
});

it("先写临时文件，替换前保留旧数据和未知字段", async () => {
  const archive = { version: 1, sessions: [{ note: "旧数据" }] };
  vi.spyOn(fs, "readFileSync").mockReturnValue(JSON.stringify(archive));
  vi.spyOn(fs, "mkdirSync").mockImplementation(() => undefined);
  const write = vi.spyOn(fs, "writeFileSync").mockImplementation(() => {});
  const rename = vi.spyOn(fs, "renameSync").mockImplementation(() => {});
  vi.spyOn(fs, "rmSync").mockImplementation(() => {});
  try {
    await appendSession("local", session);
    const [temp, data] = write.mock.calls[0];
    expect(String(temp)).toMatch(/\.tmp$/);
    expect(JSON.parse(String(data))).toEqual({ version: 1, sessions: [...archive.sessions, session] });
    expect(rename).toHaveBeenCalledWith(temp, expect.stringMatching(/memory\.json$/));
  } finally {
    vi.restoreAllMocks();
  }
});

it("数据库开场只读取最近两场的薄弱点，保留总场数和新旧顺序", async () => {
  const query = vi.fn(async () => ({ rows: [
    { total: "24", weaknesses: ["新", "重复"] },
    { total: "24", weaknesses: ["重复", "旧"] },
  ] }));
  vi.mocked(getPool).mockReturnValueOnce({ query } as unknown as ReturnType<typeof getPool>);
  await expect(memoryPreview("42")).resolves.toEqual({ sessionCount: 24, weaknesses: ["新", "重复", "旧"] });
  expect(query).toHaveBeenLastCalledWith(expect.stringContaining("ORDER BY id DESC LIMIT 2"), ["42"]);
});

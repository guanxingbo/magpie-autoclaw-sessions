// What the reader makes of a store in AutoClaw's shape (test/fixture.mjs).
import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { rmSync } from "node:fs";
import { IDS, LONG_RESULT, makeOtherStore, makeStore } from "./fixture.mjs";
import * as store from "../lib/reader.mjs";
import { fileNameFor, JSON_TAIL, jsonEntry, jsonHead, markdownEntry, markdownHead, MARKDOWN_TAIL, renderJson, renderMarkdown, stamp } from "../lib/render.mjs";

const { file, dir } = makeStore();
const open = () => store.open(file);
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const withStore = (fn) => {
  const co = open();
  try {
    return fn(co);
  } finally {
    co.db.close();
  }
};
const withStoreAsync = async (fn) => {
  const co = open();
  try {
    return await fn(co);
  } finally {
    co.db.close();
  }
};

describe("open", () => {
  test("opens the store read-only", () =>
    withStore((co) => {
      expect(() => co.db.query("update work_sessions set title = 'x'").run()).toThrow(/readonly/i);
      expect(co.userVersion).toBe(89);
    }));

  test("refuses a file that is not AutoClaw's", () => {
    expect(() => store.open(makeOtherStore(dir))).toThrow(expect.objectContaining({ code: "schema" }));
  });

  test("keeps the turn list to the columns before the snapshots", () =>
    withStore((co) => {
      expect(co.list).toEqual(["run_id", "session_id", "status", "connection_model", "created_at", "updated_at"]);
      expect(co.details).toContain("usage_json");
      expect(co.details).not.toContain("tool_snapshot_json");
    }));
});

describe("readTree", () => {
  const tree = withStore(store.readTree);

  test("projects, with the default first and their folders", () => {
    expect(tree.projects.map((p) => p.name)).toEqual(["默认项目", "ZZTEST"]);
    expect(tree.projects[0]).toMatchObject({ id: IDS.P1, rootPath: "C:\\data\\projects\\Default", isDefault: true });
    expect(tree.projects[0].folders).toEqual([{ path: "C:\\data\\projects\\Default", primary: true }]);
    expect(tree.projects[1].folders).toEqual([]);
  });

  test("sessions newest first, with what their turns say", () => {
    expect(tree.sessions.map((s) => s.id)).toEqual([IDS.D, IDS.C, IDS.B, IDS.A]);
    const a = tree.sessions.find((s) => s.id === IDS.A);
    expect(a).toMatchObject({ projectId: IDS.P1, title: "排查数据库连接", turns: 1, merged: 1, lastStatus: "completed", lastModel: "zai_glm-5.4", archived: false, deleted: false });
    expect(tree.sessions.find((s) => s.id === IDS.B)).toMatchObject({ archived: true, projectId: IDS.P2, turns: 1 });
    expect(tree.sessions.find((s) => s.id === IDS.C).deleted).toBe(true);
    expect(tree.sessions.find((s) => s.id === IDS.D)).toMatchObject({ turns: 0, merged: 0, active: "" });
  });
});

describe("readSession", () => {
  test("a session with its turns, tokens, head and forks", () =>
    withStore((co) => {
      const s = store.readSession(co, IDS.A);
      expect(s.title).toBe("排查数据库连接");
      expect(s.counts).toMatchObject({ request: 2, tool_call: 2, tool_result: 2, answer: 1, reasoning: 1, resource: 1, attachment: 1, compaction: 1 });
      expect(s.turns.map((t) => t.status)).toEqual(["completed", "merged"]);
      expect(s.turns[0].usage.totalTokens).toBe(42);
      expect(s.tokens).toEqual({ total: 42, input: 30, output: 12, cacheRead: 100 });
      expect(s.head).toMatchObject({ nextSeq: 14, count: 13 });
      expect(s.fork).toEqual({ parent: "", at: "", children: [IDS.D] });
      const d = store.readSession(co, IDS.D);
      expect(d.fork).toMatchObject({ parent: IDS.A });
      expect(d.turns).toEqual([]);
    }));

  test("a session that isn't there, or a name that can't be one", () =>
    withStore((co) => {
      for (const id of ["99999999-9999-4999-8999-999999999999", "'; drop table work_sessions", ""]) {
        expect(() => store.readSession(co, id)).toThrow(expect.objectContaining({ code: "notfound" }));
      }
    }));
});

describe("readEntries", () => {
  const seqs = (entries) => entries.map((e) => e.seq);

  test("from the start, in order, as the interface shows them", () =>
    withStore((co) => {
      const all = store.readEntries(co, IDS.A);
      expect(seqs(all)).toEqual(Array.from({ length: 13 }, (_, i) => i + 1));
      expect(all[0]).toMatchObject({ type: "user", text: "帮我看看数据库连接", guide: false, runId: IDS.runA1, id: `${IDS.runA1}:request:1` });
      expect(all[2]).toMatchObject({ type: "reasoning", text: "先查连接串，再试一次。" });
      expect(all[3]).toMatchObject({ type: "assistant", text: "我来查。" });
      expect(all[4]).toMatchObject({ type: "call", name: "Bash", input: { command: "sqlite3 runtime.sqlite" } });
      expect(all[6]).toMatchObject({ type: "assistant", text: "" }); // a step that only called a tool
      expect(all[7]).toMatchObject({ type: "answer", text: "连接正常。" });
      expect(all[8]).toMatchObject({ type: "user", text: "顺便看看索引", guide: true });
      expect(all[11]).toMatchObject({ type: "attachment", name: "shot.png", bytes: 2048, mediaType: "image/png", path: "projects/Default/shot.png" });
      expect(all[12]).toMatchObject({ type: "compaction", reason: "window_full", text: "更早的内容摘要。" });
      expect(all[1]).toMatchObject({ type: "resource", kind: "memory.projections" });
      expect(all[1].content).toBeUndefined(); // context, not conversation
    }));

  test("the end first, and a window of it", () =>
    withStore((co) => {
      expect(seqs(store.readEntries(co, IDS.A, { limit: 5, desc: true }))).toEqual([9, 10, 11, 12, 13]);
      expect(seqs(store.readEntries(co, IDS.A, { after: 8 }))).toEqual([9, 10, 11, 12, 13]);
      expect(seqs(store.readEntries(co, IDS.A, { before: 3 }))).toEqual([1, 2]);
      expect(seqs(store.readEntries(co, IDS.A, { after: 5, before: 8 }))).toEqual([6, 7]);
      expect(store.readEntries(co, IDS.D)).toEqual([]);
    }));

  test("the assistant entry an answer repeats is marked, on a page of its own too", () =>
    withStore((co) => {
      expect(store.readEntries(co, IDS.B).map((e) => [e.type, !!e.repeat])).toEqual([
        ["user", false],
        ["assistant", true],
        ["answer", false],
      ]);
      expect(store.readEntries(co, IDS.B, { after: 1, before: 3 })[0].repeat).toBe(true); // found by its run, not by its neighbours
      expect(store.readAll(co, IDS.B)[1].repeat).toBe(true);
      expect(store.readEntries(co, IDS.A)[3].repeat).toBeUndefined(); // said before the tools: not the answer
    }));

  test("a tool result is cut, and says how long it is", () =>
    withStore((co) => {
      const cut = store.readEntries(co, IDS.A, { after: 5, before: 7 })[0];
      expect(cut).toMatchObject({ type: "result", name: "Bash", status: "success", error: null, more: true, size: LONG_RESULT.length });
      expect(cut.text).toHaveLength(600);
      expect(cut.text).toBe(LONG_RESULT.slice(0, 600));
      const whole = store.readEntries(co, IDS.A, { after: 5, before: 7, clip: Infinity })[0];
      expect(whole).toMatchObject({ more: false, text: LONG_RESULT });
    }));

  test("a result in parts, and one that failed", () =>
    withStore((co) => {
      const failed = store.readEntries(co, IDS.A, { after: 10, before: 12 })[0];
      expect(failed).toMatchObject({ text: "idx_one\nidx_two", status: "error", error: { code: "E_SQLITE", message: "no such table" } });
    }));

  test("one entry whole", () =>
    withStore((co) => {
      const cut = store.readEntries(co, IDS.A, { after: 5, before: 7 })[0];
      const whole = store.readEntry(co, IDS.A, cut.id);
      expect(whole).toMatchObject({ seq: 6, id: `${IDS.runA1}:tool_result:6`, type: "tool_result" });
      expect(whole.data.content).toBe(LONG_RESULT);
      expect(() => store.readEntry(co, IDS.A, "nope")).toThrow(expect.objectContaining({ code: "notfound" }));
    }));

  test("every entry, for an export", () =>
    withStore((co) => {
      expect(store.readAll(co, IDS.A)).toHaveLength(13);
      const raw = store.readRaw(co, IDS.A);
      expect(raw).toHaveLength(13);
      expect(raw[5]).toMatchObject({ seq: 6, id: `${IDS.runA1}:tool_result:6`, schema: "2.7.0" });
      expect(raw[5].data.content).toBe(LONG_RESULT);
    }));

  test("walked a page at a time, as what is read whole, with a breath between pages", async () => {
    await withStoreAsync(async (co) => {
      let ticks = 0;
      const timer = setInterval(() => ticks++, 0); // runs whenever the host gets its turn
      try {
        const walked = [];
        for await (const e of store.walkEntries(co, IDS.A, { clip: 100, page: 5 })) walked.push(e);
        expect(walked).toEqual(store.readAll(co, IDS.A, { clip: 100 }));
        const raw = [];
        for await (const e of store.walkRaw(co, IDS.A, { page: 5 })) raw.push(e);
        expect(raw).toEqual(store.readRaw(co, IDS.A));
        expect(ticks).toBeGreaterThan(0);
      } finally {
        clearInterval(timer);
      }
      const part = [];
      for await (const e of store.walkRaw(co, IDS.A, { page: 5, before: 8 })) part.push(e);
      expect(part.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]); // held at the head the export began at
      const none = [];
      for await (const e of store.walkEntries(co, IDS.D, { page: 5 })) none.push(e);
      expect(none).toEqual([]);
    });
  });

  test("counts", () =>
    withStore((co) => {
      expect(store.readCounts(co)).toEqual({ sessions: 3, projects: 2 });
    }));
});

describe("search", () => {
  test("three characters or more ask the store's index", () =>
    withStore((co) => {
      const r = store.search(co, "数据库连接");
      expect(r.how).toBe("full-text");
      expect(r.hits.map((h) => [h.sessionId, h.seq])).toEqual([[IDS.A, 1]]);
      expect(r.hits[0].snippet).toContain("数据库连接");
      expect(r.hits[0].type).toBe("request");
    }));

  test("less falls back to a scan", () =>
    withStore((co) => {
      const r = store.search(co, "周报");
      expect(r.how).toBe("scan");
      expect(r.hits.map((h) => h.seq)).toEqual([1]); // the prompt says it; the reply doesn't
      expect(r.hits[0].sessionId).toBe(IDS.B);
    }));

  test("nothing, or a word nobody said", () =>
    withStore((co) => {
      expect(store.search(co, "   ")).toEqual({ query: "", how: "", hits: [] });
      expect(store.search(co, "没有人说过的话")).toMatchObject({ hits: [] });
    }));

  test("a quote is a character, not syntax", () =>
    withStore((co) => {
      expect(() => store.search(co, '" or 1=1 --')).not.toThrow();
    }));
});

describe("digest", () => {
  test("the same while nothing changed, else not", () => {
    const before = withStore(store.digest);
    expect(withStore(store.digest)).toBe(before);
    const writer = new Database(file);
    writer.query("update work_sessions set title = '新的标题' where session_id = ?").run(IDS.D);
    const retitled = withStore(store.digest);
    expect(retitled).not.toBe(before);
    writer.query("insert into work_runs (run_id, session_id, status, text, accept_order, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?)")
      .run("dddddddd-dddd-4ddd-8ddd-dddddddddddd", IDS.D, "running", "继续", 5, "2026-11-25T00:00:00.000Z", "2026-11-25T00:00:00.000Z");
    expect(withStore(store.digest)).not.toBe(retitled);
    writer.close();
  });
});

describe("exports", () => {
  test("names and times", () => {
    expect(stamp("2026-12-06T11:42:05.000Z")).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(stamp("not a time")).toBe("not a time");
    // the day and hour in the reader's own time, as a file is named where it lands
    const d = new Date("2026-12-06T11:42:05.000Z");
    const two = (n) => String(n).padStart(2, "0");
    const when = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;
    const name = fileNameFor({ id: IDS.A, title: '排查/连接: "数据库"?', updatedAt: "2026-12-06T11:42:05.000Z" }, "md");
    expect(name).toBe(`${when} 排查 连接 数据库.md`);
    expect(fileNameFor({ id: IDS.A, title: "", createdAt: "2026-12-06T11:42:05.000Z" }, "json")).toBe(`${when} untitled.json`);
    expect(fileNameFor({ id: IDS.A, title: "x".repeat(300), createdAt: "2026-12-06T11:42:05.000Z" }, "md")).toBe(`${when} ${"x".repeat(80)}.md`);
  });

  test("Markdown in the shape of magpie's read_session", () =>
    withStore((co) => {
      const session = store.readSession(co, IDS.A);
      const project = store.readProject(co, IDS.P1);
      const entries = store.readAll(co, IDS.A, { clip: 100 });
      const md = renderMarkdown({ session, project, entries, toolLimit: 100 });
      expect(md.split("\n")[0]).toBe(`autoclaw:${IDS.A} · 排查数据库连接`);
      expect(md).toContain(`默认项目 · C:\\data\\projects\\Default · ${stamp(session.createdAt)} to ${stamp(session.updatedAt)}\n`);
      expect(md).toContain("\n[1] user:\n帮我看看数据库连接\n");
      expect(md).toContain(`\n[5] assistant called Bash: {"command":"sqlite3 runtime.sqlite"}\n`);
      expect(md).toContain("\n[6] tool answered: line 00");
      expect(md).toContain(`cut at 100 of ${LONG_RESULT.length} characters`);
      expect(md).toContain("\n[8] answer:\n连接正常。");
      expect(md).not.toContain("[7]"); // nothing said
      expect(md).not.toContain("\n[2]"); // context, not conversation
      expect(md.endsWith("\n")).toBe(true);
    }));

  test("Markdown says an answer once", () =>
    withStore((co) => {
      const md = renderMarkdown({ session: store.readSession(co, IDS.B), project: store.readProject(co, IDS.P2), entries: store.readAll(co, IDS.B) });
      expect(md).toContain("\n[3] answer:\n本周完成了三件事。");
      expect(md).not.toContain("[2]"); // the assistant entry the answer repeats
    }));

  test("written a piece at a time is the text read whole", () =>
    withStore((co) => {
      const session = store.readSession(co, IDS.A);
      const project = store.readProject(co, IDS.P1);
      const entries = store.readAll(co, IDS.A, { clip: 100 });
      const whole = renderMarkdown({ session, project, entries, toolLimit: 100 });
      expect(markdownHead({ session, project }) + entries.map((e) => markdownEntry(e, 100)).join("") + MARKDOWN_TAIL).toBe(whole);
      expect(whole.endsWith("\n")).toBe(true);

      const raw = store.readRaw(co, IDS.A);
      const source = { edition: "official", schema: 89 };
      const json = renderJson({ session, project, turns: session.turns, entries: raw, source });
      const at = /"exportedAt": "[^"]+"/; // the one thing that differs between two writes
      const pieces = jsonHead({ session, project, turns: session.turns, source }) + raw.map((e) => `\n    ${jsonEntry(e)}`).join(",") + JSON_TAIL;
      expect(pieces.replace(at, "")).toBe(json.replace(at, ""));
      expect(json).toBe(JSON.stringify(JSON.parse(json), null, 2) + "\n"); // as pretty as JSON makes it whole
    }));

  test("JSON with everything", () =>
    withStore((co) => {
      const session = store.readSession(co, IDS.A);
      const json = renderJson({ session, project: store.readProject(co, IDS.P1), turns: session.turns, entries: store.readRaw(co, IDS.A), source: { edition: "official", schema: 89 } });
      const back = JSON.parse(json);
      expect(back.format).toBe("autoclaw-sessions/1");
      expect(back.source).toEqual({ edition: "official", schema: 89 });
      expect(back.entries).toHaveLength(13);
      expect(back.entries[5].data.content).toBe(LONG_RESULT);
      expect(back.session.counts).toBeUndefined();
    }));
});

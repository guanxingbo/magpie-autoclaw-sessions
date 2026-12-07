// A store in AutoClaw's shape to look at the page against, with nothing real
// in it: the tests' fixture (test/fixture.mjs) and, beside it, one long
// session to scroll through. For test/serve.mjs's AUTOCLAW_SESSIONS_FAKE_STORE.
//
//   bun run test/make-store.mjs [folder]        makes one; says where
//   bun run test/make-store.mjs <file> append   adds a turn to a session of
//                                               it, as AutoClaw writing would
//   bun run test/make-store.mjs <file> start    begins a turn and leaves it
//                                               running (a session "进行中")
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IDS, makeStore } from "./fixture.mjs";

const [what, command] = process.argv.slice(2);

if (what && command === "append") {
  // one more question and its answer, on the tests' first session
  const db = new Database(what);
  const n = db.query("select count(*) as n from work_runs").get().n;
  const run = `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, "0")}`;
  const seq = db.query("select next_session_seq as n from neutral_session_heads where session_id = ?").get(IDS.A).n;
  const at = new Date().toISOString();
  const put = (i, type, data) =>
    db
      .query("insert into neutral_session_entries (session_id, entry_id, parent_entry_id, session_seq, run_id, entry_type, payload, committed_at) values (?,?,?,?,?,?,?,?)")
      .run(IDS.A, `${run}:${type}:${seq + i}`, i ? `${run}:${["request", "assistant", "answer"][i - 1]}:${seq + i - 1}` : null, seq + i, run, type, JSON.stringify({ data, producer: "test-harness", schemaVersion: "2.7.0" }), at);
  put(0, "request", { text: `追加的第 ${n - 3} 个问题`, model: { model: "zai_glm-5.4" } });
  put(1, "assistant", { text: `这是对第 ${n - 3} 个问题的回答。`, toolCalls: [], finishReason: "stop" });
  put(2, "answer", { text: `这是对第 ${n - 3} 个问题的回答。`, finishReason: "stop" });
  db.query("update work_runs set status = 'completed' where session_id = ? and status in ('running', 'queued')").run(IDS.A);
  db.query("insert into work_runs (run_id, session_id, status, text, accept_order, connection_provider, connection_model, created_at, updated_at, tool_snapshot_json) values (?,?,?,?,?,?,?,?,?,?)").run(
    run, IDS.A, "completed", `追加的第 ${n - 3} 个问题`, n + 1, "test", "zai_glm-5.4", at, at, "[]",
  );
  db.query("update neutral_session_heads set next_session_seq = ?, entry_count = entry_count + 3, updated_at = ? where session_id = ?").run(seq + 3, at, IDS.A);
  db.query("update work_sessions set updated_at = ? where session_id = ?").run(at, IDS.A);
  db.close();
  console.log(JSON.stringify({ appended: 3, nextSessionSeq: seq + 3 }));
} else if (what && command === "start") {
  // a turn begun and not answered: the session shows as active until ended
  const db = new Database(what);
  const n = db.query("select count(*) as n from work_runs").get().n;
  const run = `eeeeeeee-eeee-4eee-8eee-${String(n).padStart(12, "0")}`;
  const seq = db.query("select next_session_seq as n from neutral_session_heads where session_id = ?").get(IDS.A).n;
  const at = new Date().toISOString();
  db.query("insert into neutral_session_entries (session_id, entry_id, session_seq, run_id, entry_type, payload, committed_at) values (?,?,?,?,?,?,?)").run(
    IDS.A, `${run}:request:${seq}`, seq, run, "request", JSON.stringify({ data: { text: "一个还要等一会的请求", model: { model: "zai_glm-5.4" } }, producer: "test-harness", schemaVersion: "2.7.0" }), at,
  );
  db.query("insert into work_runs (run_id, session_id, status, text, accept_order, connection_provider, connection_model, created_at, updated_at, tool_snapshot_json) values (?,?,?,?,?,?,?,?,?,?)").run(
    run, IDS.A, "running", "一个还要等一会的请求", n + 1, "test", "zai_glm-5.4", at, at, "[]",
  );
  db.query("update neutral_session_heads set next_session_seq = ?, entry_count = entry_count + 1, updated_at = ? where session_id = ?").run(seq + 1, at, IDS.A);
  db.query("update work_sessions set updated_at = ? where session_id = ?").run(at, IDS.A);
  db.close();
  console.log(JSON.stringify({ started: run, nextSessionSeq: seq + 1 }));
} else {
  const { file, dir } = makeStore(what || mkdtempSync(join(tmpdir(), "autoclaw-play-")));
  // a long session: forty turns, each a question, some thinking, a tool call
  // with a page of output, and an answer
  const db = new Database(file);
  const T0 = Date.parse("2026-11-20T01:00:00.000Z");
  const session = "55555555-5555-4555-8555-555555555555";
  db.query("insert into work_sessions (session_id, created_at, updated_at, title, workspace_id) values (?,?,?,?,?)").run(session, new Date(T0).toISOString(), new Date(T0).toISOString(), "长会话（翻页用）", IDS.P1);
  const entries = [];
  const output = Array.from({ length: 30 }, (_, i) => `line ${String(i).padStart(3, "0")} of a tool's output`).join("\n");
  for (let turn = 0; turn < 40; turn++) {
    const run = `ab000000-0000-4000-8000-${String(turn).padStart(12, "0")}`;
    const rows = [
      ["request", { text: `第 ${turn + 1} 个问题：看看第 ${turn + 1} 项的配置`, model: { model: "zai_glm-5.4" } }],
      ["reasoning", { text: "先读配置文件，再对比默认值，最后给出结论。" }],
      ["assistant", { text: "我来查看。", toolCalls: [{ id: `c${turn}`, name: "Read", input: { path: `config/item-${turn + 1}.json` } }], finishReason: "tool-calls" }],
      ["tool_call", { toolCallId: `c${turn}`, toolName: "Read", input: { path: `config/item-${turn + 1}.json` } }],
      ["tool_result", { toolCallId: `c${turn}`, toolName: "Read", content: `${turn === 7 ? "错误：" : ""}${output}\n第 ${turn + 1} 项的配置内容`, status: turn === 7 ? "error" : "success", error: turn === 7 ? { code: "ENOENT", message: "no such file" } : null }],
      ["assistant", { text: "", toolCalls: [], finishReason: "stop" }],
      ["answer", { text: `第 ${turn + 1} 项的配置没问题。结论：保持默认。`, finishReason: "stop" }],
    ];
    rows.forEach(([type, data], i) => entries.push([entries.length + 1, run, type, data]));
  }
  const put = db.query("insert into neutral_session_entries (session_id, entry_id, parent_entry_id, session_seq, run_id, entry_type, payload, committed_at) values (?,?,?,?,?,?,?,?)");
  entries.forEach(([seq, run, type, data], i) =>
    put.run(session, `${run}:${type}:${seq}`, i ? entries[i - 1][0] : null, seq, run, type, JSON.stringify({ data, producer: "test-harness", schemaVersion: "2.7.0" }), new Date(T0 + seq * 1000).toISOString()),
  );
  db.query("insert into neutral_session_heads (session_id, next_session_seq, entry_count, updated_at) values (?,?,?,?)").run(session, entries.length + 1, entries.length, new Date().toISOString());
  for (let turn = 0; turn < 40; turn++) {
    const run = `ab000000-0000-4000-8000-${String(turn).padStart(12, "0")}`;
    db.query("insert into work_runs (run_id, session_id, status, text, accept_order, connection_provider, connection_model, created_at, updated_at, tool_snapshot_json) values (?,?,?,?,?,?,?,?,?,?)").run(
      run, session, "completed", `第 ${turn + 1} 个问题`, turn + 100, "test", "zai_glm-5.4", new Date(T0).toISOString(), new Date(T0).toISOString(), "[]",
    );
  }
  for (const [seq, run, type, data] of entries) {
    if (["request", "answer"].includes(type) || (type === "reasoning")) db.query("insert into neutral_session_fts (session_id, entry_id, body) values (?,?,?)").run(session, `${run}:${type}:${seq}`, data.text);
  }
  db.close();
  console.log(JSON.stringify({ file, dir, long: { id: session, entries: entries.length } }));
}

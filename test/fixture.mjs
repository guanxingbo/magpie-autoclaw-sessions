// A small store in AutoClaw's shape, for the tests: its tables as AutoClaw 2.7
// makes them (schema 89) and a few sessions in them. Nothing in it is real.
//
//   P1 默认项目 (the default project)
//     A "排查数据库连接"  two turns: one answered, one a guide merged into it
//     C "删掉的会话"      deleted
//     D "A 的分叉"        forked from A, no entries of its own
//   P2 ZZTEST
//     B "写一份周报"      archived, one turn without a tool: as AutoClaw
//                        writes one, the answer repeats the assistant entry
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const T0 = "2026-11-24T08:00:00.000Z";
const at = (minutes) => new Date(Date.parse(T0) + minutes * 60_000).toISOString();
const OWNER = "77777777-7777-4777-8777-777777777777";

export const IDS = {
  P1: "66666666-6666-4666-8666-666666666666",
  P2: "2368e9b2-ac41-4a68-9bc0-c0ffee123456",
  A: "11111111-1111-4111-8111-111111111111",
  B: "22222222-2222-4222-8222-222222222222",
  C: "33333333-3333-4333-8333-333333333333",
  D: "44444444-4444-4444-8444-444444444444",
  runA1: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  runA2: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab",
  runB: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  runC: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
};

// A tool result longer than any cut: its length is what the tests look at.
export const LONG_RESULT = Array.from({ length: 40 }, (_, i) => `line ${String(i).padStart(2, "0")} of a long tool result`).join("\n");

const DDL = `
CREATE TABLE work_workspaces (
  workspace_id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  root_path TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0, 1)),
  lifecycle TEXT NOT NULL CHECK(lifecycle IN ('active', 'archived', 'deleted')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  initialization_kind TEXT,
  trust_status TEXT NOT NULL DEFAULT 'trusted' CHECK(trust_status IN ('trusted', 'untrusted'))
);
CREATE TABLE work_workspace_folders (
  workspace_id TEXT NOT NULL,
  folder_path TEXT NOT NULL,
  is_primary INTEGER NOT NULL CHECK(is_primary IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(workspace_id, folder_path)
);
CREATE TABLE work_sessions (
  session_id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  draft TEXT NOT NULL DEFAULT '',
  draft_revision TEXT,
  draft_annotations_json TEXT,
  deleted_at TEXT,
  owner_id TEXT,
  workspace_id TEXT,
  visibility TEXT,
  binding_origin TEXT,
  binding_version INTEGER,
  archived_at TEXT,
  external_provider TEXT,
  external_conversation_id TEXT,
  external_actor_id TEXT,
  external_connection_id TEXT,
  composer_permission_mode TEXT NOT NULL DEFAULT 'request_approval',
  composer_interaction_mode TEXT NOT NULL DEFAULT 'ask',
  capability_composition_json TEXT,
  external_chat_type TEXT,
  guest_form INTEGER NOT NULL DEFAULT 0 CHECK(guest_form IN (0,1)),
  external_sender_display_name TEXT
);
CREATE TABLE work_runs (
  run_id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN (
    'queued', 'running', 'waiting_approval', 'completed', 'failed', 'interrupted',
    'stopping', 'stopped', 'cancelled', 'merged'
  )),
  text TEXT NOT NULL,
  model_context TEXT,
  answer_preview TEXT CHECK(answer_preview IS NULL OR length(answer_preview) <= 240),
  accept_order INTEGER NOT NULL,
  connection_id TEXT,
  connection_provider TEXT,
  connection_model TEXT,
  connection_revision TEXT,
  credential_version TEXT,
  connection_base_url TEXT,
  connection_protocol TEXT,
  connection_route_revision TEXT,
  connection_supports_images INTEGER NOT NULL DEFAULT 0 CHECK(connection_supports_images IN (0, 1)),
  attachments_json TEXT NOT NULL DEFAULT '[]',
  message_scoped_attachments_json TEXT,
  im_sender_attribution_json TEXT,
  monitor_attribution_json TEXT,
  im_group_context_json TEXT,
  response_annotations_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  tool_snapshot_json TEXT NOT NULL DEFAULT '[]',
  retried_from_run_id TEXT,
  merged_into_run_id TEXT,
  continuation_pending INTEGER NOT NULL DEFAULT 0,
  final_answer_ready INTEGER NOT NULL DEFAULT 0,
  stop_after_answer INTEGER NOT NULL DEFAULT 0,
  tool_snapshot_version INTEGER NOT NULL DEFAULT 1,
  workspace_root TEXT,
  usage_json TEXT,
  execution_intent TEXT NOT NULL DEFAULT 'direct',
  interaction_mode TEXT NOT NULL DEFAULT 'ask',
  collaboration_mode TEXT NOT NULL DEFAULT 'standard',
  permission_snapshot_json TEXT,
  instruction_revision TEXT,
  project_domain_rules_snapshot_json TEXT NOT NULL DEFAULT '[]',
  request_entry_id TEXT,
  answer_entry_id TEXT,
  execution_driver TEXT NOT NULL DEFAULT 'agent_loop',
  thinking_level TEXT,
  session_resource_revision TEXT,
  runtime_version TEXT,
  remote_origin_json TEXT,
  legal_jurisdiction_snapshot_json TEXT,
  feishu_group_reply_anchor_json TEXT,
  workflow_selection_json TEXT
);
CREATE TABLE neutral_session_entries (
  session_id      TEXT NOT NULL REFERENCES work_sessions(session_id) ON DELETE CASCADE,
  entry_id        TEXT NOT NULL,
  parent_entry_id TEXT,
  session_seq     INTEGER NOT NULL CHECK(session_seq >= 1),
  run_id          TEXT NOT NULL,
  entry_type      TEXT NOT NULL CHECK(entry_type IN (
    'request', 'attachment', 'reasoning', 'assistant', 'resource',
    'tool_call', 'tool_result', 'compaction', 'answer'
  )),
  payload         TEXT NOT NULL CHECK(json_valid(payload)),
  committed_at    TEXT NOT NULL,
  PRIMARY KEY (session_id, entry_id),
  UNIQUE (session_id, session_seq)
);
CREATE INDEX idx_neutral_session_entries_run ON neutral_session_entries(session_id, run_id, session_seq);
CREATE TABLE neutral_session_heads (
  session_id TEXT PRIMARY KEY REFERENCES work_sessions(session_id) ON DELETE CASCADE,
  next_session_seq INTEGER NOT NULL DEFAULT 1 CHECK(next_session_seq >= 1),
  conversation_head_entry_id TEXT,
  conversation_session_seq INTEGER,
  conversation_run_id TEXT,
  settled_answer_entry_id TEXT,
  settled_session_seq INTEGER,
  settled_run_id TEXT,
  updated_at TEXT NOT NULL,
  entry_count INTEGER NOT NULL DEFAULT 0 CHECK(entry_count >= 0)
);
CREATE VIRTUAL TABLE neutral_session_fts USING fts5(session_id UNINDEXED, entry_id UNINDEXED, body, tokenize='trigram');
CREATE TABLE work_session_forks (
  child_session_id TEXT PRIMARY KEY NOT NULL,
  parent_session_id TEXT NOT NULL CHECK(parent_session_id != child_session_id),
  parent_anchor_entry_id TEXT NOT NULL,
  parent_anchor_run_id TEXT NOT NULL,
  fork_point_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  copied_run_count INTEGER NOT NULL CHECK(copied_run_count >= 0),
  inherited_title TEXT NOT NULL
);
CREATE INDEX idx_work_session_queue ON work_runs(session_id, status, accept_order);
CREATE UNIQUE INDEX uniq_work_runs_session_run ON work_runs(session_id, run_id);
PRAGMA user_version = 89;
`;

const entry = (data) => JSON.stringify({ data, producer: "test-harness", schemaVersion: "2.7.0" });

// Session A, turn 1: a question, a resource note, some reasoning, a tool call
// and its answer, and the reply. Then a guide merged into the turn, a failed
// call, an attachment and a compaction.
const ENTRIES_A = [
  [1, IDS.runA1, "request", { text: "帮我看看数据库连接", effectivePrompt: "帮我看看数据库连接", model: { model: "zai_glm-5.4" }, thinkingLevel: "max" }],
  [2, IDS.runA1, "resource", { kind: "memory.projections", noteKind: "memory", content: "…", memory: { projections: ["p1"] } }],
  [3, IDS.runA1, "reasoning", { text: "先查连接串，再试一次。", model: { model: "zai_glm-5.4" }, startedAt: at(1) }],
  [4, IDS.runA1, "assistant", { content: [{ type: "text", text: "我来查。" }], finishReason: "tool-calls", model: { model: "zai_glm-5.4" }, text: "我来查。", toolCalls: [{ id: "call_1", name: "Bash", input: { command: "sqlite3 runtime.sqlite" } }], usage: { input: 10, output: 5, totalTokens: 15 } }],
  [5, IDS.runA1, "tool_call", { toolCallId: "call_1", toolName: "Bash", input: { command: "sqlite3 runtime.sqlite" } }],
  [6, IDS.runA1, "tool_result", { toolCallId: "call_1", toolName: "Bash", content: LONG_RESULT, status: "success", details: { presentation: "text", status: "success" }, error: null }],
  [7, IDS.runA1, "assistant", { content: "", finishReason: "stop", model: { model: "zai_glm-5.4" }, text: "", toolCalls: [], usage: { input: 20, output: 7, totalTokens: 27 } }],
  [8, IDS.runA1, "answer", { finishReason: "stop", model: { model: "zai_glm-5.4" }, text: "连接正常。", usage: { inputTokens: 20, outputTokens: 7, totalTokens: 27 } }],
  [9, IDS.runA2, "request", { text: "顺便看看索引", contextItemId: "ctx_1", model: null, thinkingLevel: null }],
  [10, IDS.runA1, "tool_call", { toolCallId: "call_2", toolName: "Bash", input: { command: "sqlite3 runtime.sqlite .indexes" } }],
  [11, IDS.runA1, "tool_result", { toolCallId: "call_2", toolName: "Bash", content: [{ type: "text", text: "idx_one" }, { type: "text", text: "idx_two" }], status: "error", details: { presentation: "text", status: "error" }, error: { code: "E_SQLITE", message: "no such table", retryable: false } }],
  [12, IDS.runA1, "attachment", { attachment: { byteLength: 2048, kind: "file", mediaType: "image/png", name: "shot.png", revision: "r1", workspacePath: "projects/Default/shot.png" } }],
  [13, IDS.runA1, "compaction", { boundaryId: "b1", estimatedTokensAfter: 1000, tokensBefore: 90000, summary: "更早的内容摘要。", kind: "summary", reason: "window_full" }],
];
const ENTRIES_B = [
  [1, IDS.runB, "request", { text: "写一份周报", model: { model: "zai_auto" }, thinkingLevel: "low" }],
  [2, IDS.runB, "assistant", { finishReason: "stop", model: { model: "zai_auto" }, text: "本周完成了三件事。", toolCalls: [], usage: { inputTokens: 5, outputTokens: 9, totalTokens: 14 } }],
  [3, IDS.runB, "answer", { finishReason: "stop", model: { model: "zai_auto" }, text: "本周完成了三件事。", usage: { inputTokens: 5, outputTokens: 9, totalTokens: 14 } }],
];

// An entry's id as AutoClaw gives one: the turn, the type, the sequence.
export const entryId = (rows, i) => `${rows[i][1]}:${rows[i][2]}:${rows[i][0]}`;

export function makeStore(dir = mkdtempSync(join(tmpdir(), "autoclaw-sessions-"))) {
  const file = join(dir, "runtime.sqlite");
  const db = new Database(file);
  db.exec(DDL);
  const run = (sql, ...a) => db.query(sql).run(...a);
  const insert = (table, row) => {
    const cols = Object.keys(row);
    db.query(`insert into ${table} (${cols.join(", ")}) values (${cols.map(() => "?").join(", ")})`).run(...Object.values(row));
  };

  insert("work_workspaces", { workspace_id: IDS.P1, owner_id: OWNER, display_name: "默认项目", root_path: "C:\\data\\projects\\Default", is_default: 1, lifecycle: "active", created_at: T0, updated_at: T0, trust_status: "trusted" });
  insert("work_workspaces", { workspace_id: IDS.P2, owner_id: OWNER, display_name: "ZZTEST", root_path: "C:\\data\\projects\\ZZTEST", is_default: 0, lifecycle: "active", created_at: at(10), updated_at: at(10), trust_status: "trusted" });
  insert("work_workspace_folders", { workspace_id: IDS.P1, folder_path: "C:\\data\\projects\\Default", is_primary: 1, created_at: T0, updated_at: T0 });

  const session = (id, project, title, created, updated, extra = {}) =>
    insert("work_sessions", { session_id: id, created_at: created, updated_at: updated, title, workspace_id: project, owner_id: OWNER, visibility: "private", binding_origin: "native-create", binding_version: 1, ...extra });
  session(IDS.A, IDS.P1, "排查数据库连接", at(0), at(30));
  session(IDS.B, IDS.P2, "写一份周报", at(40), at(50), { archived_at: at(60) });
  session(IDS.C, IDS.P1, "删掉的会话", at(70), at(75), { deleted_at: at(80) });
  session(IDS.D, IDS.P1, "A 的分叉", at(90), at(95));

  // every turn carries a tool snapshot as long as a real one
  const snapshot = JSON.stringify(Array.from({ length: 50 }, (_, i) => ({ toolId: `tool_${i}`, revision: "1", name: `Tool${i}`, description: "x".repeat(400) })));
  const turn = (id, sessionId, status, text, order, created, updated, extra = {}) =>
    insert("work_runs", { run_id: id, session_id: sessionId, status, text, accept_order: order, connection_provider: "zwork-managed", connection_model: "zai_glm-5.4", created_at: created, updated_at: updated, thinking_level: "max", tool_snapshot_json: snapshot, ...extra });
  turn(IDS.runA1, IDS.A, "completed", "帮我看看数据库连接", 1, at(0), at(5), { usage_json: JSON.stringify({ input: 30, output: 12, totalTokens: 42, cacheRead: 100 }), answer_preview: "连接正常。" });
  turn(IDS.runA2, IDS.A, "merged", "顺便看看索引", 2, at(6), at(7), { merged_into_run_id: IDS.runA1 });
  turn(IDS.runB, IDS.B, "completed", "写一份周报", 3, at(40), at(45), { usage_json: JSON.stringify({ input: 5, output: 9, totalTokens: 14 }), answer_preview: "本周完成了三件事。" });
  turn(IDS.runC, IDS.C, "failed", "删掉的会话里的一轮", 4, at(70), at(72));

  // entries, the head, and what the store's own full-text index holds
  const put = (sessionId, rows) => {
    rows.forEach(([seq, runId, type, data], i) =>
      insert("neutral_session_entries", { session_id: sessionId, entry_id: entryId(rows, i), parent_entry_id: i ? entryId(rows, i - 1) : null, session_seq: seq, run_id: runId, entry_type: type, payload: entry(data), committed_at: at(seq) }));
    insert("neutral_session_heads", { session_id: sessionId, next_session_seq: rows.length + 1, entry_count: rows.length, updated_at: at(rows.length) });
    for (const [i, [seq, , type, data]] of rows.entries()) {
      if (["request", "answer", "assistant", "reasoning"].includes(type) && data.text && type !== "assistant") {
        run("insert into neutral_session_fts (session_id, entry_id, body) values (?,?,?)", sessionId, entryId(rows, i), data.text);
      }
    }
  };
  put(IDS.A, ENTRIES_A);
  put(IDS.B, ENTRIES_B);

  insert("work_session_forks", { child_session_id: IDS.D, parent_session_id: IDS.A, parent_anchor_entry_id: entryId(ENTRIES_A, 7), parent_anchor_run_id: IDS.runA1, fork_point_at: at(95), created_at: at(95), copied_run_count: 1, inherited_title: "排查数据库连接" });
  db.close();
  return { dir, file };
}

// A file that is not AutoClaw's store at all.
export function makeOtherStore(dir) {
  const file = join(dir, "other.sqlite");
  const db = new Database(file);
  db.query("create table notes (id integer primary key, body text)").run();
  db.close();
  return file;
}

// Reading AutoClaw's conversation store, read-only.
//
// AutoClaw documents none of this. The tables and columns were read off the
// runtime.sqlite of AutoClaw 2.7 (schema 89), so everything here asks the file
// what it has and does without what is missing:
//
//   work_workspaces            a project: its name and its root folder
//   work_sessions              a session: title, project, archived, deleted
//   work_runs                  a turn: status, model, usage
//   neutral_session_entries    the turn's messages, in session_seq order
//   neutral_session_heads      per session: how many entries, the next seq
//
// Every function takes what open() returned and writes nothing. The caller
// closes the file: one is opened for a request and closed with it, so nothing
// is held on AutoClaw's store between requests.

import { Database } from "bun:sqlite";

const REQUIRED = ["work_workspaces", "work_sessions", "work_runs", "neutral_session_entries"];
// work_runs keeps two snapshots in every row, each as long as the rest of the
// row many times over. A column stored after them is reached through the
// row's overflow pages: reading every turn's usage took 120 ms where the
// columns before the snapshots take 1 ms, and the plugin host serves every
// plugin from one thread. So the turn list reads the columns before the first
// snapshot only, and the rest one session at a time.
const WIDE = new Set(["tool_snapshot_json", "permission_snapshot_json"]);
const TURN_LIST = ["run_id", "session_id", "status", "connection_model", "created_at", "updated_at"];
const TURN_DETAILS = [
  "text", "answer_preview", "connection_provider", "accept_order", "usage_json", "thinking_level",
  "execution_intent", "merged_into_run_id", "retried_from_run_id", "request_entry_id", "answer_entry_id", "workspace_root",
];
const ACTIVE = new Set(["queued", "running", "waiting_approval", "stopping"]);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_LIMIT = Number.MAX_SAFE_INTEGER;

export class ReaderError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ReaderError";
    this.code = code;
  }
}

const text = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));
const parse = (v) => {
  try {
    const j = JSON.parse(v);
    return j && typeof j === "object" ? j : {};
  } catch {
    return {};
  }
};

// A text longer than max is cut, and says so.
function cut(value, max) {
  const s = text(value);
  return s.length > max ? { text: s.slice(0, max), size: s.length, more: true } : { text: s, size: s.length, more: false };
}

// tool_result content is a string, or parts of one.
function contentOf(c) {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((p) => text(p?.text)).join("\n");
  return c == null ? "" : JSON.stringify(c, null, 2);
}

export function open(file) {
  let db;
  try {
    db = new Database(file, { readonly: true });
  } catch (e) {
    throw new ReaderError("unreadable", String(e?.message ?? e));
  }
  try {
    const names = new Set(db.query("select name from sqlite_master where type = 'table'").all().map((r) => r.name));
    const missing = REQUIRED.filter((t) => !names.has(t));
    if (missing.length) throw new ReaderError("schema", `no ${missing.join(", ")}`);
    const columns = db.query("pragma table_info(work_runs)").all().map((c) => c.name);
    const firstWide = columns.findIndex((c) => WIDE.has(c));
    const list = TURN_LIST.filter((c) => columns.includes(c) && (firstWide < 0 || columns.indexOf(c) < firstWide));
    const details = [...new Set([...TURN_LIST, ...TURN_DETAILS])].filter((c) => columns.includes(c));
    const userVersion = Number(db.query("pragma user_version").get().user_version) || 0;
    return { db, file, names, list, details, userVersion };
  } catch (e) {
    db.close();
    throw e;
  }
}

const hasIndex = (co, name) => !!co.db.query("select 1 from sqlite_master where type = 'index' and name = ?").get(name);

// Every project and every session with a summary of its turns. Cheap enough
// to call on each look: the turns are read through their index.
export function readTree(co) {
  const { db, names } = co;
  const projects = db.query("select * from work_workspaces").all().map((p) => ({
    id: p.workspace_id,
    name: text(p.display_name) || p.workspace_id,
    rootPath: text(p.root_path),
    isDefault: !!p.is_default,
    lifecycle: p.lifecycle || "active",
    createdAt: p.created_at,
    folders: [],
  }));
  const byId = new Map(projects.map((p) => [p.id, p]));
  if (names.has("work_workspace_folders")) {
    for (const f of db.query("select workspace_id, folder_path, is_primary from work_workspace_folders").all()) {
      byId.get(f.workspace_id)?.folders.push({ path: f.folder_path, primary: !!f.is_primary });
    }
  }
  const turns = new Map();
  if (co.list.length) {
    for (const r of db.query(`select ${co.list.join(", ")} from work_runs`).all()) {
      const t = turns.get(r.session_id) || { turns: 0, merged: 0, active: "", lastStatus: "", lastModel: "", lastAt: "" };
      // a guide merged into a turn is not a turn of its own
      if (r.status === "merged") t.merged++;
      else t.turns++;
      if (ACTIVE.has(r.status)) t.active = r.status;
      if (r.status !== "merged" && (!t.lastAt || text(r.created_at) > t.lastAt)) {
        t.lastAt = text(r.created_at);
        t.lastStatus = r.status || "";
        t.lastModel = r.connection_model || "";
      }
      turns.set(r.session_id, t);
    }
  }
  const sessions = db.query("select * from work_sessions").all().map((s) => ({
    id: s.session_id,
    projectId: s.workspace_id || "",
    title: text(s.title),
    createdAt: s.created_at,
    updatedAt: s.updated_at,
    archived: !!s.archived_at,
    deleted: !!s.deleted_at,
    external: s.external_provider ? { provider: s.external_provider, chatType: s.external_chat_type || "", sender: s.external_sender_display_name || "" } : null,
    ...(turns.get(s.session_id) || { turns: 0, merged: 0, active: "", lastStatus: "", lastModel: "", lastAt: "" }),
  }));
  sessions.sort((a, b) => text(b.updatedAt).localeCompare(text(a.updatedAt)));
  return { userVersion: co.userVersion, projects, sessions };
}

export function readProject(co, id) {
  const p = co.db.query("select * from work_workspaces where workspace_id = ?").get(id);
  if (!p) return null;
  return { id: p.workspace_id, name: text(p.display_name) || p.workspace_id, rootPath: text(p.root_path), isDefault: !!p.is_default, lifecycle: p.lifecycle || "active" };
}

export function readSession(co, id) {
  if (!ID.test(String(id))) throw new ReaderError("notfound", "no such session");
  const { db, names } = co;
  const s = db.query("select * from work_sessions where session_id = ?").get(id);
  if (!s) throw new ReaderError("notfound", "no such session");

  const head = names.has("neutral_session_heads") ? db.query("select * from neutral_session_heads where session_id = ?").get(id) : null;
  const counts = Object.fromEntries(
    db.query("select entry_type, count(*) as n from neutral_session_entries where session_id = ? group by entry_type").all(id).map((r) => [r.entry_type, r.n]),
  );

  const turns = [];
  if (co.details.length) {
    const order = co.details.includes("accept_order") ? "accept_order" : "created_at";
    for (const r of db.query(`select ${co.details.join(", ")} from work_runs where session_id = ? order by ${order}`).all(id)) {
      turns.push({
        id: r.run_id,
        status: r.status || "",
        model: r.connection_model || "",
        text: r.text || "",
        answer: r.answer_preview || "",
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        thinking: r.thinking_level || "",
        intent: r.execution_intent || "",
        mergedInto: r.merged_into_run_id || "",
        usage: usageOf(r.usage_json),
      });
    }
  }
  const tokens = turns.reduce(
    (t, r) => ({
      total: t.total + (r.usage?.totalTokens || 0),
      input: t.input + (r.usage?.input || 0),
      output: t.output + (r.usage?.output || 0),
      cacheRead: t.cacheRead + (r.usage?.cacheRead || 0),
    }),
    { total: 0, input: 0, output: 0, cacheRead: 0 },
  );

  let fork = null;
  if (names.has("work_session_forks")) {
    try {
      const parent = db.query("select parent_session_id, fork_point_at from work_session_forks where child_session_id = ?").get(id);
      const children = db.query("select child_session_id from work_session_forks where parent_session_id = ?").all(id).map((c) => c.child_session_id);
      if (parent || children.length) fork = { parent: parent?.parent_session_id || "", at: parent?.fork_point_at || "", children };
    } catch {
      fork = null; // columns this file doesn't have
    }
  }

  return {
    id,
    projectId: s.workspace_id || "",
    title: text(s.title),
    createdAt: s.created_at,
    updatedAt: s.updated_at,
    archived: !!s.archived_at,
    deleted: !!s.deleted_at,
    external: s.external_provider ? { provider: s.external_provider, chatType: s.external_chat_type || "", sender: s.external_sender_display_name || "" } : null,
    head: head ? { nextSeq: head.next_session_seq, count: head.entry_count, updatedAt: head.updated_at } : null,
    counts,
    turns,
    tokens,
    fork,
  };
}

function usageOf(v) {
  if (!v) return null;
  const u = parse(v);
  const n = (k) => (Number.isFinite(u[k]) ? u[k] : 0);
  return {
    input: n("input"), output: n("output"), cacheRead: n("cacheRead"), cacheWrite: n("cacheWrite"),
    totalTokens: n("totalTokens"), contextTokens: n("contextTokens"), llmMs: n("llmMs"), toolMs: n("toolMs"),
  };
}

// One session's entries as the interface shows them.
//
// after and before bound session_seq; desc takes the newest first (the page
// opens a session at its end). A tool result is cut at clip characters, and
// says how long it is: the whole of one is readEntry's to give.
export function readEntries(co, id, { after = 0, before = NO_LIMIT, limit = 100, clip = 600, desc = false } = {}) {
  if (!ID.test(String(id))) throw new ReaderError("notfound", "no such session");
  const n = Math.min(Math.max(Number(limit) || 100, 1), 1000);
  const sql = `select session_seq, entry_id, run_id, entry_type, payload, committed_at from neutral_session_entries
    where session_id = ? and session_seq > ? and session_seq < ? order by session_seq ${desc ? "desc" : "asc"} limit ?`;
  const rows = [...co.db.query(sql).iterate(id, Number(after) || 0, Number(before) || NO_LIMIT, n)];
  const answers = answersOf(co, id, runs(rows));
  const out = [];
  for (const row of rows) out.push(project(row, clip, answers));
  if (desc) out.reverse();
  return out;
}

// An answer repeats, word for word, the last thing the assistant said in its
// run: every answer in a store does (237 of 237 read), so a reader is shown
// the answer alone. The assistant entry it repeats is marked, and as the
// answer is found by its run, a page holds alone still knows.
const runs = (rows) => [...new Set(rows.filter((r) => r.entry_type === "assistant" && r.run_id).map((r) => r.run_id))];

function answersOf(co, id, runs) {
  const out = new Map();
  for (let i = 0; i < runs.length; i += 500) {
    const some = runs.slice(i, i + 500);
    const sql = `select run_id, payload from neutral_session_entries
      where session_id = ? and entry_type = 'answer' and run_id in (${some.map(() => "?").join(", ")})`;
    for (const r of co.db.query(sql).iterate(id, ...some)) out.set(r.run_id, text(parse(r.payload).data?.text));
  }
  return out;
}

function project(row, clip, answers = new Map()) {
  const data = parse(row.payload).data;
  const d = data && typeof data === "object" ? data : {};
  const one = { seq: row.session_seq, id: row.entry_id, runId: row.run_id, at: row.committed_at };
  switch (row.entry_type) {
    case "request":
      // a guide: a note handed to a turn already running, merged into it
      return { ...one, type: "user", ...cut(d.text, NO_LIMIT), guide: d.model == null };
    case "assistant": {
      const said = text(d.text);
      return { ...one, type: "assistant", ...cut(said, NO_LIMIT), ...(said && answers.get(row.run_id) === said ? { repeat: true } : {}) };
    }
    case "reasoning":
      return { ...one, type: "reasoning", ...cut(d.text, NO_LIMIT) };
    case "tool_call":
      return { ...one, type: "call", name: text(d.toolName), input: d.input ?? null };
    case "tool_result":
      return {
        ...one, type: "result", name: text(d.toolName), status: text(d.status),
        error: d.error && typeof d.error === "object" ? { code: text(d.error.code), message: text(d.error.message) } : null,
        ...cut(contentOf(d.content), clip),
      };
    case "answer":
      return { ...one, type: "answer", ...cut(d.text, NO_LIMIT) };
    case "attachment": {
      const a = d.attachment && typeof d.attachment === "object" ? d.attachment : {};
      return { ...one, type: "attachment", name: text(a.name), mediaType: text(a.mediaType), bytes: a.byteLength || 0, path: text(a.workspacePath || a.sourcePath) };
    }
    case "resource":
      return { ...one, type: "resource", kind: text(d.kind), note: text(d.noteKind) };
    case "compaction":
      return { ...one, type: "compaction", reason: text(d.reason || d.kind), ...cut(d.summary, 2000) };
    default:
      return { ...one, type: "other", name: row.entry_type };
  }
}

// Every entry of a session as the interface shows them, for a Markdown
// export: no page is short enough here. A tool result is still cut at clip.
export function readAll(co, id, { clip = 600 } = {}) {
  if (!ID.test(String(id))) throw new ReaderError("notfound", "no such session");
  const sql = "select session_seq, entry_id, run_id, entry_type, payload, committed_at from neutral_session_entries where session_id = ? order by session_seq";
  const rows = [...co.db.query(sql).iterate(id)];
  const answers = answersOf(co, id, runs(rows));
  return rows.map((row) => project(row, clip, answers));
}

// One entry whole, whatever the interface cut it to.
export function readEntry(co, id, entryId) {
  if (!ID.test(String(id))) throw new ReaderError("notfound", "no such session");
  const row = co.db.query("select session_seq, entry_id, run_id, entry_type, payload, committed_at from neutral_session_entries where session_id = ? and entry_id = ?").get(id, String(entryId ?? ""));
  if (!row) throw new ReaderError("notfound", "no such entry");
  return { seq: row.session_seq, id: row.entry_id, runId: row.run_id, type: row.entry_type, at: row.committed_at, data: parse(row.payload).data ?? null };
}

// Every entry as it is stored, for an export. No cutting.
export function readRaw(co, id) {
  if (!ID.test(String(id))) throw new ReaderError("notfound", "no such session");
  const out = [];
  const sql = "select session_seq, entry_id, run_id, entry_type, payload, committed_at from neutral_session_entries where session_id = ? order by session_seq";
  for (const row of co.db.query(sql).iterate(id)) {
    const j = parse(row.payload);
    out.push({ seq: row.session_seq, id: row.entry_id, runId: row.run_id, type: row.entry_type, at: row.committed_at, data: j.data ?? null, schema: j.schemaVersion });
  }
  return out;
}

const breath = () => new Promise((r) => setImmediate(r));
const PAGE = 40; // entries read before the host gets a breath

// A session's entries a page at a time, for an export: the one read with no
// page short enough. The plugin host is one thread, shared with every plugin
// Magpie runs, so it is given back between pages rather than held for as long
// as a long session takes. before bounds it at the session's head when the
// export began, whatever is appended while it runs.
export async function* walkEntries(co, id, { clip = 600, before = NO_LIMIT, page = PAGE } = {}) {
  if (!ID.test(String(id))) throw new ReaderError("notfound", "no such session");
  for (let after = 0; ; ) {
    const rows = readEntries(co, id, { after, before, limit: page, clip });
    yield* rows;
    if (rows.length < page) return;
    after = rows[rows.length - 1].seq;
    await breath();
  }
}

export async function* walkRaw(co, id, { before = NO_LIMIT, page = PAGE } = {}) {
  if (!ID.test(String(id))) throw new ReaderError("notfound", "no such session");
  const sql = "select session_seq, entry_id, run_id, entry_type, payload, committed_at from neutral_session_entries where session_id = ? and session_seq > ? and session_seq < ? order by session_seq limit ?";
  for (let after = 0; ; ) {
    const rows = [...co.db.query(sql).iterate(id, after, Number(before) || NO_LIMIT, page)];
    for (const row of rows) {
      const j = parse(row.payload);
      yield { seq: row.session_seq, id: row.entry_id, runId: row.run_id, type: row.entry_type, at: row.committed_at, data: j.data ?? null, schema: j.schemaVersion };
    }
    if (rows.length < page) return;
    after = rows[rows.length - 1].session_seq;
    await breath();
  }
}

// How many sessions and projects a store holds.
export function readCounts(co) {
  return {
    sessions: co.db.query("select count(*) as n from work_sessions where deleted_at is null").get().n,
    projects: co.db.query("select count(*) as n from work_workspaces").get().n,
  };
}

// A short value that changes whenever anything the page shows may have: a
// session added, retitled, archived or deleted, a turn that changed status, an
// entry added. Read from the indexes alone.
export function digest(co) {
  const parts = [];
  for (const r of co.db.query("select session_id, title, updated_at, archived_at, deleted_at from work_sessions").all()) {
    parts.push(`s${r.session_id}|${r.title}|${r.updated_at}|${r.archived_at ?? ""}|${r.deleted_at ?? ""}`);
  }
  if (co.list.length) {
    const order = co.details.includes("accept_order") ? "accept_order" : "";
    const through = hasIndex(co, "idx_work_session_queue") ? " indexed by idx_work_session_queue" : "";
    try {
      for (const r of co.db.query(`select session_id, status${order ? ", accept_order" : ""} from work_runs${through}`).all()) {
        parts.push(`r${r.session_id}|${r.status}|${r.accept_order ?? ""}`);
      }
    } catch {
      for (const r of co.db.query(`select ${co.list.join(", ")} from work_runs`).all()) parts.push(`r${r.session_id}|${r.status}`);
    }
  }
  if (co.names.has("neutral_session_heads")) {
    for (const r of co.db.query("select session_id, next_session_seq, entry_count from neutral_session_heads").all()) {
      parts.push(`h${r.session_id}|${r.next_session_seq}|${r.entry_count}`);
    }
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < parts.length; i++) {
    const s = parts[i];
    for (let j = 0; j < s.length; j++) {
      h ^= s.charCodeAt(j);
      h = Math.imul(h, 0x01000193);
    }
    h ^= 0x1f;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

const escapeLike = (s) => s.replace(/[\\%_]/g, (c) => "\\" + c);

// The sessions that say query, newest first.
//
// The store has a full-text index, a trigram one: it matches what is three
// characters or more, in the prompts, the replies and the reasoning. A shorter
// query, or a store without the index, falls back to LIKE over the same text.
export function search(co, query, { limit = 50 } = {}) {
  const q = text(query).trim();
  const cap = Math.min(Math.max(Number(limit) || 50, 1), 200);
  if (!q) return { query: q, how: "", hits: [] };
  const { db, names } = co;
  const join = "left join neutral_session_entries e on e.session_id = f.session_id and e.entry_id = f.entry_id";
  let rows;
  let how;
  if (names.has("neutral_session_fts") && [...q].length >= 3) {
    rows = db.query(`select f.session_id, f.entry_id, f.body, e.session_seq, e.entry_type, e.committed_at from neutral_session_fts f ${join} where neutral_session_fts match ? limit ?`)
      .all(`"${q.replace(/"/g, '""')}"`, cap * 3);
    how = "full-text";
  } else if (names.has("neutral_session_fts")) {
    rows = db.query(`select f.session_id, f.entry_id, f.body, e.session_seq, e.entry_type, e.committed_at from neutral_session_fts f ${join} where f.body like ? escape '\\' limit ?`)
      .all(`%${escapeLike(q)}%`, cap * 3);
    how = "scan";
  } else {
    rows = db.query(`select e.session_id, e.entry_id, json_extract(e.payload, '$.data.text') as body, e.session_seq, e.entry_type, e.committed_at from neutral_session_entries e where e.entry_type in ('request', 'answer', 'assistant', 'reasoning') and json_extract(e.payload, '$.data.text') like ? escape '\\' limit ?`)
      .all(`%${escapeLike(q)}%`, cap * 3);
    how = "scan";
  }
  const hits = rows
    .filter((r) => r.body != null)
    .map((r) => ({
      sessionId: r.session_id, entryId: r.entry_id, seq: r.session_seq, type: r.entry_type, at: r.committed_at,
      snippet: snippet(text(r.body), q, 80),
    }));
  return { query: q, how, hits };
}

// The words around the first place query is in body.
function snippet(body, q, radius) {
  const at = body.toLowerCase().indexOf(q.toLowerCase());
  if (at < 0) return body.slice(0, radius * 2);
  const from = Math.max(0, at - radius);
  const to = Math.min(body.length, at + q.length + radius);
  return (from > 0 ? "…" : "") + body.slice(from, to).replace(/\s+/g, " ") + (to < body.length ? "…" : "");
}

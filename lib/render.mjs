// Exports: a session as Markdown in the shape Magpie's own read_session gives
// a session in, and as JSON with every entry as it is stored.
//
//   autoclaw:<session id> · <title>
//   <project> · <root folder> · <start> to <end>
//
//   [1] user:
//   …
//   [5] assistant called Bash: {"command":"…"}
//   [6] tool answered: …
//
// Both are written a piece at a time (head, then one entry at a time, then
// the tail), as the service reads a session: renderMarkdown and renderJson
// are those pieces put together, and what they give is the same text.

const pad = (n) => String(n).padStart(2, "0");

// A local "2026-12-06 19:42", as Magpie writes a session's times.
export function stamp(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso ?? "");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// "20261206-1942 title.md": sortable, and with nothing a folder can't hold.
export function fileNameFor(session, ext) {
  const d = new Date(session.updatedAt || session.createdAt);
  const when = Number.isNaN(d.getTime()) ? "session" : `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  const title = (session.title || "untitled").replace(/[\\/:*?"<>|\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "untitled";
  return `${when} ${title}.${ext}`;
}

// Magpie's read_session cuts a message at 8000 characters unless asked for
// the whole of it; the Markdown follows it. The JSON has everything.
export const TOOL_LIMIT = 8000;

function entryLine(e, toolLimit) {
  switch (e.type) {
    case "user":
      return `user:\n${e.text}`;
    case "reasoning":
      return `reasoning:\n${e.text}`;
    case "assistant":
      return `assistant:\n${e.text}`;
    case "call":
      return `assistant called ${e.name}: ${JSON.stringify(e.input ?? {})}`;
    case "result": {
      const body = e.more ? `${e.text}\n… (cut at ${toolLimit} of ${e.size} characters)` : e.text;
      return `tool answered: ${body}`;
    }
    case "answer":
      return `answer:\n${e.text}`;
    case "attachment":
      return `attachment: ${e.name}${e.bytes ? ` (${e.bytes} bytes)` : ""}${e.path ? ` ${e.path}` : ""}`;
    case "compaction":
      return `context compacted${e.reason ? ` (${e.reason})` : ""}`;
    default:
      return "";
  }
}

export function markdownHead({ session, project }) {
  const span = `${stamp(session.createdAt)} to ${stamp(session.updatedAt)}`;
  return `autoclaw:${session.id} · ${session.title}\n${project ? `${project.name} · ${project.rootPath} · ${span}` : span}\n`;
}

// What one entry takes in a Markdown export: nothing for what is not said —
// context the reader was given, a step that only called a tool, and the
// assistant entry an answer says again. toolLimit is where its tool results
// were cut.
export function markdownEntry(e, toolLimit = TOOL_LIMIT) {
  if (e.type === "resource" || e.type === "other") return "";
  if ((e.type === "assistant" || e.type === "answer" || e.type === "reasoning") && !e.text) return "";
  if (e.repeat) return "";
  const line = entryLine(e, toolLimit);
  return line ? `\n[${e.seq}] ${line}` : "";
}

export const MARKDOWN_TAIL = "\n";

export function renderMarkdown({ session, project, entries, toolLimit = TOOL_LIMIT }) {
  return markdownHead({ session, project }) + entries.map((e) => markdownEntry(e, toolLimit)).join("") + MARKDOWN_TAIL;
}

// entries are what the reader cut a tool result at; toolLimit says where.
const indent = (text) => text.replace(/\n/g, "\n    ");

// The JSON of an export up to its first entry: the object with its closing
// brace taken off and its entries begun instead. Whole, JSON.stringify(obj,
// null, 2) gives the same text entry for entry (JSON_TAIL closes it).
export function jsonHead({ session, project, turns, source }) {
  const { counts, ...rest } = session;
  const text = JSON.stringify(
    {
      format: "autoclaw-sessions/1",
      exportedAt: new Date().toISOString(),
      source: source ? { edition: source.edition, schema: source.schema } : undefined,
      session: rest,
      project: project || null,
      turns,
    },
    null,
    2,
  );
  return `${text.slice(0, -2)},\n  "entries": [`;
}

// One entry indented as an element of that array, without the comma between.
export function jsonEntry(e) {
  return indent(JSON.stringify(e, null, 2));
}

export const JSON_TAIL = "\n  ]\n}\n";

// Both together, as one text.
export function renderJson({ session, project, turns, entries, source }) {
  return jsonHead({ session, project, turns, source }) + entries.map((e) => `\n    ${jsonEntry(e)}`).join(",") + JSON_TAIL;
}

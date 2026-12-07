// A look at the real store on this computer, read-only: what the reader makes
// of it and how long that takes. Prints counts and shapes, never a session's
// text. Not a test: run it by hand when AutoClaw's schema may have moved.
//
//   bun run test/live-check.mjs [<runtime.sqlite>]
import { findSources } from "../lib/locate.mjs";
import * as store from "../lib/reader.mjs";

const source = process.argv[2] ? { id: "arg", file: process.argv[2] } : findSources()[0];
if (!source) {
  console.log("no AutoClaw store found under", findSources().length);
  process.exit(1);
}
console.log("store:", source.file.replace(/[0-9a-f]{64}/g, "<account>"));

const time = (label, fn) => {
  const t = performance.now();
  const out = fn();
  console.log(`${label}: ${(performance.now() - t).toFixed(2)}ms`);
  return out;
};
const shape = (v, d = 0) =>
  Array.isArray(v)
    ? `Array(${v.length})` + (v.length && d < 2 ? " of " + shape(v[0], d + 1) : "")
    : v && typeof v === "object"
      ? "{" + Object.entries(v).slice(0, 12).map(([k, x]) => `${k}:${x === null ? "null" : Array.isArray(x) ? shape(x, d + 1) : typeof x}`).join(", ") + "}"
      : typeof v;

const t0 = performance.now();
const co = time("open", () => store.open(source.file));
console.log("schema:", co.userVersion, "| turn list columns:", co.list.join(","), "| details:", co.details.length);

const tree = time("readTree", () => store.readTree(co));
console.log("tree:", shape(tree));
console.log("  projects:", tree.projects.map((p) => `${JSON.stringify(p.name)} root=${p.rootPath ? "set" : "empty"} folders=${p.folders.length}`).join(" | "));
console.log("  sessions:", tree.sessions.length, "| by state:", JSON.stringify({
  archived: tree.sessions.filter((s) => s.archived).length,
  deleted: tree.sessions.filter((s) => s.deleted).length,
  active: tree.sessions.filter((s) => s.active).length,
  external: tree.sessions.filter((s) => s.external).length,
  untitled: tree.sessions.filter((s) => !s.title).length,
}));

const big = tree.sessions.filter((s) => !s.deleted).sort((a, b) => b.turns - a.turns)[0];
const session = time("readSession", () => store.readSession(co, big.id));
console.log("session:", shape(session));
console.log("  counts:", JSON.stringify(session.counts), "| turns:", session.turns.length, "| tokens:", JSON.stringify(session.tokens), "| fork:", session.fork ? "yes" : "no");

const tail = time("readEntries (tail 80)", () => store.readEntries(co, big.id, { limit: 80, desc: true }));
console.log("entries tail:", tail.length, "| first seq:", tail[0]?.seq, "| last seq:", tail.at(-1)?.seq);
const kinds = {};
for (const e of tail) kinds[e.type] = (kinds[e.type] || 0) + 1;
console.log("  kinds:", JSON.stringify(kinds), "| shapes:", JSON.stringify([...new Set(tail.map((e) => Object.keys(e).sort().join(",")))]));
console.log("  truncated results:", tail.filter((e) => e.type === "result" && e.more).length, "| empty assistant:", tail.filter((e) => e.type === "assistant" && !e.text).length, "| guides:", tail.filter((e) => e.type === "user" && e.guide).length);

const full = time("readAll", () => store.readAll(co, big.id, { clip: 8000 }));
console.log("readAll:", full.length, "| max text:", Math.max(...full.map((e) => e.size || 0)));
const first = time("readEntry (one whole)", () => store.readEntry(co, big.id, tail.at(-1).id));
console.log("readEntry:", shape(first));
console.log("digest:", time("digest", () => store.digest(co)));

for (const q of ["数据库", "插件", "magpie", "session"]) {
  const r = time(`search ${JSON.stringify(q)}`, () => store.search(co, q, { limit: 20 }));
  console.log(`  how=${r.how} hits=${r.hits.length} sessions=${new Set(r.hits.map((h) => h.sessionId)).size} first=${JSON.stringify(shape(r.hits[0]))}`);
}

// An export is read a page at a time: how long the whole takes on the store's
// largest session, and the longest the host goes without a breath (the step
// from one entry to the next; a page's read and the breath after it).
let largest = null,
  most = 0;
for (const s of tree.sessions) {
  if (s.deleted) continue;
  const n = store.readSession(co, s.id).head?.count || 0;
  if (n > most) [most, largest] = [n, s];
}
if (largest) {
  for (const [name, walk] of [
    ["walkRaw", () => store.walkRaw(co, largest.id, { page: 40 })],
    ["walkEntries", () => store.walkEntries(co, largest.id, { clip: 8000, page: 40 })],
  ]) {
    const t = performance.now();
    let n = 0,
      bytes = 0,
      longest = 0,
      last = performance.now();
    for await (const e of walk()) {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
      n++;
      bytes += e.size ?? JSON.stringify(e.data ?? null).length;
    }
    console.log(`${name}: ${n} entries of the largest session, ${(bytes / 1048576).toFixed(1)} MiB of text, total ${(performance.now() - t).toFixed(0)}ms, longest step ${longest.toFixed(1)}ms`);
  }
}
console.log("counts:", JSON.stringify(store.readCounts(co)));
co.db.close();
console.log(`total: ${(performance.now() - t0).toFixed(0)}ms`);

// The service: who it answers, what it gives, and how it shares its port.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { request } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { IDS, LONG_RESULT, makeStore } from "./fixture.mjs";
import { startService } from "../lib/service.mjs";

const HEADER = "x-autoclaw-sessions-token";
const SOURCE = "official:test";

const { file, dir: storeDir } = makeStore();
const configDir = mkdtempSync(join(tmpdir(), "autoclaw-config-"));
const exportDir = mkdtempSync(join(tmpdir(), "autoclaw-export-"));
const others = [mkdtempSync(join(tmpdir(), "autoclaw-other-"))]; // the config folder of a stand-in host
const dataDir = join(configDir, "autoclaw-sessions");
const silent = { log: () => {} };
const find = () => [{ id: SOURCE, edition: "official", account: "test-account", file }];

// The plugin's own files, as Magpie looks at them when the plugin was added
// by its path: it starts the host again when one changes, so the service must
// leave every one as it was.
const pluginRoot = fileURLToPath(new URL("../", import.meta.url));
const pluginFiles = () => {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const at = join(dir, entry.name);
      if (entry.isDirectory()) walk(at);
      else out.push(`${at}:${statSync(at).size}`);
    }
  };
  walk(pluginRoot);
  return out.sort();
};
const filesBefore = pluginFiles();

let service;
let port;
let token;
let acked = false;

// A request as a browser or a script sends one, with what headers it likes.
function ask(method, path, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (text += c));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
      },
    );
    // 0: nobody answered (the service is gone)
    req.on("error", () => resolve({ status: 0, headers: {}, text: "" }));
    req.end(body);
  });
}
const json = (method, path, data, extra = {}) =>
  ask(method, path, { ...extra, headers: { [HEADER]: token, "Content-Type": "application/json", ...extra.headers }, body: data === undefined ? undefined : JSON.stringify(data) });
const parse = (r) => ({ ...r, body: JSON.parse(r.text) });
const withToken = (path) => ask("GET", path, { headers: { [HEADER]: token } });

beforeAll(async () => {
  service = startService({ port: 0, configDir, exportDir, find, retryMs: 40, ...silent });
  await service.ready;
  port = service.port;
  token = JSON.parse(readFileSync(join(dataDir, "service-token.json"), "utf8")).token;
});

afterAll(() => {
  service?.stop();
  for (const d of [configDir, exportDir, storeDir, ...others]) rmSync(d, { recursive: true, force: true });
});

test("listens on the loopback, and leaves the plugin's own folder as it was", () => {
  expect(service.state).toBe("listening");
  expect(readdirSync(dataDir).sort()).toEqual(["service-token.json", "service.lock"]);
  expect(pluginFiles()).toEqual(filesBefore);
});

test("gives the page to a navigation alone", async () => {
  const page = await ask("GET", "/");
  expect(page.status).toBe(200);
  expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
  expect(page.text).toContain(`content="${token}"`);
  expect(page.headers["content-security-policy"]).toContain(`connect-src 'self' http://127.0.0.1:${port} http://localhost:${port}`);
  expect(page.headers["cache-control"]).toBe("no-store");
  expect((await ask("GET", "/", { headers: { "sec-fetch-mode": "cors" } })).status).toBe(403);
  expect((await ask("GET", "/app.js")).status).toBe(200);
  expect((await ask("GET", "/nope.js")).status).toBe(404);
});

test("answers its own host and origin alone", async () => {
  const elsewhere = await ask("GET", "/api/status", { headers: { host: "evil.example:3493", [HEADER]: token } });
  expect(elsewhere.status).toBe(403);
  expect((await ask("GET", "/api/status", { headers: { origin: "http://evil.example", [HEADER]: token } })).status).toBe(403);
  const sandboxed = await ask("GET", "/api/status", { headers: { origin: "null", [HEADER]: token } });
  expect(sandboxed.status).toBe(200);
  expect(sandboxed.headers["access-control-allow-origin"]).toBe("null");
  const preflight = await ask("OPTIONS", "/api/status", { headers: { origin: "null", "access-control-request-method": "POST", "access-control-request-headers": HEADER } });
  expect(preflight.status).toBe(204);
  expect(preflight.headers["access-control-allow-headers"]).toBe(`Content-Type, ${HEADER}`);
});

test("the API wants the token", async () => {
  const none = parse(await ask("GET", "/api/status"));
  expect(none.status).toBe(403);
  expect(none.body.code).toBe("reconnect");
  const wrong = await ask("GET", "/api/status", { headers: { [HEADER]: "f".repeat(64) } });
  expect(wrong.status).toBe(403);
  const ok = parse(await withToken("/api/status"));
  expect(ok.status).toBe(200);
  expect(ok.body).toMatchObject({ ok: true, state: "listening", acked: false, exportDir });
  expect(ok.body.sources).toEqual([{ id: SOURCE, edition: "official", file, schema: 89, sessions: 3, projects: 2 }]);
});

test("reads nothing of the sessions before the reader confirms", async () => {
  const refused = parse(await withToken("/api/tree?source=" + SOURCE));
  expect(refused.status).toBe(403);
  expect(refused.body.code).toBe("confirm");
  const wrongType = await json("POST", "/api/ack", {}, { headers: { "Content-Type": "text/plain" } });
  expect(wrongType.status).toBe(415);
  expect((await json("POST", "/api/ack", {})).status).toBe(200);
  expect(existsSync(join(dataDir, "ack.json"))).toBe(true);
  acked = true;
});

test("gives the tree, a session and pages of it", async () => {
  const tree = parse(await withToken("/api/tree?source=" + SOURCE));
  expect(tree.status).toBe(200);
  expect(tree.body.source).toEqual({ id: SOURCE, edition: "official", schema: 89 });
  expect(tree.body.sessions).toHaveLength(4);

  const session = parse(await withToken(`/api/session?source=${SOURCE}&id=${IDS.A}`));
  expect(session.body.title).toBe("排查数据库连接");
  expect(session.body.counts.request).toBe(2);

  const tail = parse(await withToken(`/api/entries?source=${SOURCE}&id=${IDS.A}&limit=4&desc=1`));
  expect(tail.body.entries.map((e) => e.seq)).toEqual([10, 11, 12, 13]);
  const cut = tail.body.entries[1];
  expect(cut).toMatchObject({ type: "result", name: "Bash", status: "error", more: false, text: "idx_one\nidx_two", error: { code: "E_SQLITE", message: "no such table" } });
  const whole = parse(await withToken(`/api/entry?source=${SOURCE}&id=${IDS.A}&entry=${encodeURIComponent(cut.id)}`));
  expect(whole.body.data.content).toEqual([{ type: "text", text: "idx_one" }, { type: "text", text: "idx_two" }]);

  const found = parse(await withToken(`/api/search?source=${SOURCE}&q=${encodeURIComponent("数据库连接")}`));
  expect(found.body.hits).toHaveLength(1);
  expect(found.body.hits[0]).toMatchObject({ sessionId: IDS.A, seq: 1, session: { title: "排查数据库连接" } });
  expect((parse(await withToken(`/api/digest?source=${SOURCE}`))).body.digest).toMatch(/^[0-9a-f]+$/);

  const noSession = parse(await withToken(`/api/session?source=${SOURCE}&id=nope`));
  expect(noSession.status).toBe(400);
  expect((parse(await withToken("/api/tree?source=official:gone"))).status).toBe(404);
});

test("saves Markdown and JSON into the export folder, under the project", async () => {
  const saved = parse(await json("POST", "/api/export", { source: SOURCE, id: IDS.A, format: "md" }));
  expect(saved.status).toBe(200);
  expect(saved.body.dir).toBe(join(exportDir, "默认项目"));
  expect(saved.body.file.split(/[\\/]/).pop()).toMatch(/^\d{8}-\d{4} 排查数据库连接\.md$/);
  const md = readFileSync(saved.body.file, "utf8");
  expect(md.startsWith(`autoclaw:${IDS.A} · 排查数据库连接\n`)).toBe(true);
  expect(md).toContain("\n[8] answer:\n连接正常。");
  expect(Buffer.byteLength(md)).toBe(saved.body.bytes);
  expect(statSync(saved.body.file).size).toBe(saved.body.bytes);

  const asJson = parse(await json("POST", "/api/export", { source: SOURCE, id: IDS.A, format: "json" }));
  const text = readFileSync(asJson.body.file, "utf8");
  const back = JSON.parse(text);
  expect(back.format).toBe("autoclaw-sessions/1");
  expect(back.entries).toHaveLength(13);
  expect(back.entries[5].data.content).toBe(LONG_RESULT); // whole in the JSON
  expect(back.session.title).toBe("排查数据库连接");
  expect(text).toBe(JSON.stringify(back, null, 2) + "\n"); // written a piece at a time, and as pretty as whole
  expect(statSync(asJson.body.file).size).toBe(asJson.body.bytes);

  const again = parse(await json("POST", "/api/export", { source: SOURCE, id: IDS.A, format: "md" }));
  expect(again.body.file).not.toBe(saved.body.file);
  expect(again.body.file.split(/[\\/]/).pop()).toMatch(/ \(2\)\.md$/); // the one there before is left as it is
  expect(readdirSync(again.body.dir).sort()).toEqual([saved.body.file, asJson.body.file, again.body.file].map((f) => f.split(/[\\/]/).pop()).sort());
  expect((parse(await json("POST", "/api/export", { source: SOURCE, id: IDS.A, format: "pdf" }))).status).toBe(400);
});

test("opens the export folder and nothing else", async () => {
  expect((parse(await json("POST", "/api/reveal", { dir: tmpdir() }))).status).toBe(403);
  expect((parse(await json("POST", "/api/reveal", { dir: exportDir + "\\..\\" }))).status).toBe(403);
});

test("stops, and lets go of its lock and its port", async () => {
  expect(existsSync(join(dataDir, "service.lock"))).toBe(true);
  service.stop();
  expect(existsSync(join(dataDir, "service.lock"))).toBe(false);
  expect((await ask("GET", "/api/status")).status).toBe(0);
});

test("a later host waits for what an earlier one holds, then takes it", async () => {
  const first = startService({ port: 0, configDir, exportDir, find, retryMs: 40, ...silent });
  await first.ready;
  port = first.port;
  const second = startService({ port, configDir, exportDir, find, retryMs: 40, ...silent });
  await second.ready;
  expect(first.state).toBe("listening");
  expect(second.state).toBe("held");
  expect(readFileSync(join(dataDir, "service.lock"), "utf8")).toContain(`"pid":${process.pid}`);

  first.stop();
  for (let i = 0; i < 100 && second.state !== "listening"; i++) await new Promise((r) => setTimeout(r, 20));
  expect(second.state).toBe("listening");
  expect(second.port).toBe(port);
  expect(JSON.parse(readFileSync(join(dataDir, "service-token.json"), "utf8")).token).toBe(token); // kept: a page already open still works
  second.stop();
});

test("takes over what a host that is gone left behind", async () => {
  writeFileSync(join(dataDir, "service.lock"), JSON.stringify({ pid: 2147483646 }) + "\n");
  const late = startService({ port: 0, configDir, exportDir, find, retryMs: 40, ...silent });
  await late.ready;
  expect(late.state).toBe("listening");
  expect(readFileSync(join(dataDir, "service.lock"), "utf8")).toContain(`"pid":${process.pid}`);
  late.stop();
});

test("says so, and keeps the host's load short, where the port can't be had", async () => {
  const taker = startService({ port: 0, configDir, exportDir, find, retryMs: 40, ...silent });
  await taker.ready;
  const holder = startService({ port: taker.port, configDir: others[0], exportDir, find, retryMs: 40, ...silent });
  await holder.ready;
  expect(holder.state).toBe("blocked");
  expect(holder.problem).toMatch(/is in use by another program/);
  expect(readFileSync(join(dataDir, "service.lock"), "utf8")).toContain(`"pid":${process.pid}`); // still the first one's
  taker.stop();
  holder.stop();
});

test("nothing of a session reaches the log", async () => {
  const lines = [];
  const watched = startService({ port: 0, configDir, exportDir, find, retryMs: 40, log: (l) => lines.push(l) });
  await watched.ready;
  const saved = port;
  port = watched.port;
  await json("POST", "/api/export", { source: SOURCE, id: IDS.A, format: "md" });
  expect(lines.join("\n")).toMatch(/a session was exported \(\d+ bytes\)/); // that one happened
  expect(lines.join("\n")).not.toContain("排查数据库连接");
  expect(lines.join("\n")).not.toContain("sqlite3 runtime.sqlite");
  port = saved;
  watched.stop();
});

test("wrote nothing into the plugin's own folder the whole while", () => {
  expect(pluginFiles()).toEqual(filesBefore);
});

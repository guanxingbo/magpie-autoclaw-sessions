// The service behind the page, run by the plugin host for as long as the host
// lives.
//
// Magpie's plugin page may not make a request of its own, so the page hands
// its frame over to this service (page/boot.js), which then answers with the
// interface and the interface's API.
//
// Conversations are private, so the service is closed. It listens on
// 127.0.0.1 alone and answers its own Host alone, so a page from another site
// can't name it into answering. The interface goes to a navigation alone and
// carries a token; every /api call must show it. Nothing logged says what a
// session holds.
//
// Hosts come and go: Magpie restarts its plugin host whenever any plugin
// changes, and every `magpie` command starts one more for a moment, each
// calling server() again. So one service per install holds a lock, a later
// host waits its turn instead of failing, and the token outlives all of them
// so a page already open keeps working.
//
// Nothing is written into the plugin's own folder. Magpie looks at the files
// of a plugin added by its path, and starts the host again as soon as one
// changes, so a file written there by the service would have the host
// restart without end. What the service keeps is in Magpie's config folder.

import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { createServer } from "node:http";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { exportRoot, findSources } from "./locate.mjs";
import * as store from "./reader.mjs";
import * as render from "./render.mjs";

const ui = fileURLToPath(new URL("../ui/", import.meta.url));

const TOKEN_HEADER = "x-autoclaw-sessions-token";
const RETRY_MS = 2000; // the port or the data folder, still held by another host
const QUICK_MS = 200; // asked again this soon while a host before this one leaves
const QUICK_WAITS = 10; // this many times, before waiting RETRY_MS
const MAX_BODY = 16 * 1024;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/words.js": ["words.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
};

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
const bad = (status, code, message) => Object.assign(new Error(message), { status, code });

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM"; // there, though not ours to signal
  }
}

// The token outlives the service: a page already open must keep it across a
// host restart.
function serviceToken(dataDir) {
  const file = join(dataDir, "service-token.json");
  const kept = readJson(file);
  if (/^[a-f0-9]{64}$/.test(kept?.token ?? "")) return kept.token;
  const token = randomBytes(32).toString("hex");
  writeFileSync(file, JSON.stringify({ token }) + "\n", { mode: 0o600 });
  return token;
}

// One service per install. The file names the host that holds it; one left
// by a host that is gone is taken over.
function takeLock(file) {
  for (let i = 0; i < 4; i++) {
    try {
      const fd = openSync(file, "wx"); // fails at once when the file is there
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid }) + "\n");
      } finally {
        closeSync(fd);
      }
      return () => {
        if (readJson(file)?.pid === process.pid) {
          try {
            unlinkSync(file);
          } catch {}
        }
      };
    } catch (e) {
      if (e?.code !== "EEXIST") throw e;
      const owner = readJson(file);
      if (Number.isInteger(owner?.pid) && pidAlive(owner.pid)) return null;
      // abandoned, or half-written: renamed away first, so that of two hosts
      // finding it only one takes it
      const stale = `${file}.${process.pid}.stale`;
      try {
        renameSync(file, stale);
      } catch {
        continue;
      }
      try {
        unlinkSync(stale);
      } catch {}
    }
  }
  return null;
}

function safeName(name) {
  return (String(name || "").replace(/[\\/:*?"<>|\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "AutoClaw");
}

// "name (2).ext", "name (3).ext", … where name.ext is taken already.
function freshName(folder, name) {
  let file = join(folder, name);
  for (let n = 2; existsSync(file) && n < 1000; n++) file = join(folder, name.replace(/(\.[a-z]+)$/, ` (${n})$1`));
  return file;
}

function openFolder(dir) {
  const [cmd, args] =
    process.platform === "win32" ? ["explorer.exe", [dir]] : process.platform === "darwin" ? ["open", [dir]] : ["xdg-open", [dir]];
  try {
    spawn(cmd, args, { detached: true, stdio: "ignore" })
      .on("error", () => {})
      .unref();
  } catch {}
}

export function startService({
  port,
  configDir,
  exportDir = exportRoot(),
  find = findSources,
  retryMs = RETRY_MS,
  log = console.error,
  now = Date.now,
}) {
  const dataDir = join(configDir, "autoclaw-sessions");
  mkdirSync(dataDir, { recursive: true });
  const token = serviceToken(dataDir);
  const lockFile = join(dataDir, "service.lock");
  const ackFile = join(dataDir, "ack.json");

  let server = null;
  let release = null;
  let actualPort = port;
  let stopped = false;
  let state = "starting"; // starting | listening | held | blocked
  let problem = "";
  let sourcesAt = 0;
  let sourcesCache = null;
  let resolveReady;
  const ready = new Promise((r) => {
    resolveReady = r;
  });

  // ---- what the page asks for -------------------------------------------------

  function sources() {
    if (sourcesCache && now() - sourcesAt < 2000) return sourcesCache;
    sourcesCache = find();
    sourcesAt = now();
    return sourcesCache;
  }

  function status() {
    return {
      ok: state === "listening",
      state,
      problem,
      port: actualPort,
      acked: existsSync(ackFile),
      exportDir,
      sources: sources().map((s) => {
        const base = { id: s.id, edition: s.edition, file: s.file };
        try {
          const co = store.open(s.file);
          try {
            return { ...base, schema: co.userVersion, ...store.readCounts(co) };
          } finally {
            co.db.close();
          }
        } catch (e) {
          return { ...base, error: e.code || "error" };
        }
      }),
    };
  }

  // One file is opened for one call and closed with it: nothing is held on
  // AutoClaw's store in between, so its writer is never made to wait.
  function withSource(id, fn) {
    const source = sources().find((s) => s.id === id);
    if (!source) throw bad(404, "nosource", "This AutoClaw account is no longer on this computer. Load the page again.");
    const co = store.open(source.file);
    try {
      return fn(co, source);
    } finally {
      co.db.close();
    }
  }

  const needSource = (v) => {
    if (typeof v !== "string" || !v) throw bad(400, "source", "Which AutoClaw account?");
    return v;
  };
  const needSession = (v) => {
    if (!ID.test(String(v ?? ""))) throw bad(400, "session", "Which session?");
    return v;
  };

  // A session saved into the export folder, under its project's name. It is
  // read a page at a time and written as it comes: the plugin host is one
  // thread, shared with every plugin Magpie runs, so no read holds it for as
  // long as a long session takes, and no whole session is held in memory
  // either. Nothing already in the folder is written over.
  async function save(sourceId, sessionId, format) {
    if (format !== "md" && format !== "json") throw bad(400, "format", "An export is md or json.");
    const source = sources().find((s) => s.id === sourceId);
    if (!source) throw bad(404, "nosource", "This AutoClaw account is no longer on this computer. Load the page again.");
    const co = store.open(source.file);
    try {
      const session = store.readSession(co, sessionId);
      const project = session.projectId ? store.readProject(co, session.projectId) : null;
      const folder = join(exportDir, safeName(project?.name));
      mkdirSync(folder, { recursive: true });
      const file = freshName(folder, render.fileNameFor(session, format));
      const fd = openSync(file, "wx", 0o600);
      let bytes = 0;
      try {
        const out = (text) => {
          const buf = Buffer.from(text, "utf8");
          for (let at = 0; at < buf.length; ) at += writeSync(fd, buf, at, buf.length - at);
          bytes += buf.length;
        };
        // at the session's head as it was when the export began: what is
        // appended while it runs is the next export's
        const before = session.head?.nextSeq;
        if (format === "json") {
          out(render.jsonHead({ session, project, turns: session.turns, source: { edition: source.edition, schema: co.userVersion } }));
          let first = true;
          for await (const e of store.walkRaw(co, sessionId, { before })) {
            out(`${first ? "\n    " : ",\n    "}${render.jsonEntry(e)}`);
            first = false;
          }
          out(render.JSON_TAIL);
        } else {
          out(render.markdownHead({ session, project }));
          for await (const e of store.walkEntries(co, sessionId, { clip: render.TOOL_LIMIT, before })) out(render.markdownEntry(e));
          out(render.MARKDOWN_TAIL);
        }
      } catch (e) {
        closeSync(fd);
        try {
          unlinkSync(file);
        } catch {}
        throw e;
      }
      closeSync(fd);
      // an export is worth a line in Magpie's log: that one happened, never what it held
      log(`autoclaw-sessions: a session was exported (${bytes} bytes)`);
      return { dir: folder, file, bytes };
    } finally {
      co.db.close();
    }
  }

  async function readJsonBody(req) {
    if (String(req.headers["content-type"]).split(";")[0].trim() !== "application/json") throw bad(415, "json", "Expected JSON.");
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > MAX_BODY) throw bad(413, "large", "Too large.");
    }
    try {
      return JSON.parse(raw || "{}");
    } catch {
      throw bad(400, "json", "Not JSON.");
    }
  }

  async function api(req, res, url) {
    const path = url.pathname.slice(4); // after /api
    const q = url.searchParams;

    // said before the reader has confirmed: that the service is there
    if (req.method === "GET" && path === "/status") return send(res, 200, status());

    if (!existsSync(ackFile)) {
      if (req.method === "POST" && path === "/ack") {
        await readJsonBody(req);
        writeFileSync(ackFile, JSON.stringify({ at: new Date().toISOString() }) + "\n", { mode: 0o600 });
        return send(res, 200, { acked: true });
      }
      return send(res, 403, { error: "Confirm first.", code: "confirm" });
    }

    if (req.method === "GET") {
      if (path === "/digest") return send(res, 200, withSource(needSource(q.get("source")), (co) => ({ digest: store.digest(co) })));
      if (path === "/tree") {
        return send(
          res,
          200,
          withSource(needSource(q.get("source")), (co, s) => ({ source: { id: s.id, edition: s.edition, schema: co.userVersion }, ...store.readTree(co) })),
        );
      }
      if (path === "/session") return send(res, 200, withSource(needSource(q.get("source")), (co) => store.readSession(co, needSession(q.get("id")))));
      if (path === "/entries") {
        return send(
          res,
          200,
          withSource(needSource(q.get("source")), (co) => ({
            entries: store.readEntries(co, needSession(q.get("id")), {
              after: Number(q.get("after")) || 0,
              before: q.get("before") == null ? undefined : Number(q.get("before")),
              limit: Number(q.get("limit")) || 100,
              desc: q.get("desc") === "1",
            }),
          })),
        );
      }
      if (path === "/entry") {
        return send(res, 200, withSource(needSource(q.get("source")), (co) => store.readEntry(co, needSession(q.get("id")), String(q.get("entry") ?? ""))));
      }
      if (path === "/search") {
        return send(
          res,
          200,
          withSource(needSource(q.get("source")), (co) => {
            const found = store.search(co, q.get("q"), { limit: Number(q.get("limit")) || 50 });
            const by = new Map(store.readTree(co).sessions.map((s) => [s.id, s]));
            return { ...found, hits: found.hits.map((h) => ({ ...h, session: by.get(h.sessionId) || null })) };
          }),
        );
      }
    }

    if (req.method !== "POST") throw bad(405, "method", "Method not allowed.");
    const body = await readJsonBody(req);
    if (path === "/export") return send(res, 200, await save(needSource(body.source), needSession(body.id), body.format));
    if (path === "/reveal") {
      const dir = resolve(String(body.dir || ""));
      const back = relative(resolve(exportDir), dir);
      if (!back || back.startsWith("..") || isAbsolute(back)) throw bad(403, "outside", "Only the export folder opens.");
      openFolder(dir);
      return send(res, 200, { ok: true });
    }
    throw bad(404, "notfound", "Not found.");
  }

  // ---- the wire ----------------------------------------------------------------

  function send(res, code, body, type = "application/json") {
    if (res.headersSent) {
      res.end();
      return;
    }
    res.writeHead(code, {
      "Content-Type": type,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
    res.end(type === "application/json" ? JSON.stringify(body) : body);
  }

  // The service's own origin spelled out: in a sandboxed frame WebKit matches
  // 'self' with nothing, and this page is in one.
  const csp = () => {
    const self = `http://127.0.0.1:${actualPort} http://localhost:${actualPort}`;
    return `default-src 'none'; script-src 'self' ${self}; style-src 'self' ${self}; connect-src 'self' ${self}; img-src 'self' data:; base-uri 'none'; form-action 'none'`;
  };

  async function route(req, res) {
    const host = req.headers.host;
    if (![`127.0.0.1:${actualPort}`, `localhost:${actualPort}`].includes(host)) return send(res, 403, { error: "Invalid host." });
    const url = new URL(req.url, `http://${host}`);
    // the page's own origin: absent, or null in its sandboxed frame
    const origin = req.headers.origin;
    if (origin && origin !== "null" && origin !== `http://${host}` && origin !== `https://${host}`) {
      return send(res, 403, { error: "Invalid origin." });
    }

    if (url.pathname.startsWith("/api/")) {
      // a sandboxed page must also be able to read a refusal
      res.setHeader("Access-Control-Allow-Origin", origin || `http://${host}`);
      res.setHeader("Vary", "Origin");
      if (req.method === "OPTIONS") {
        res.setHeader("Access-Control-Allow-Headers", `Content-Type, ${TOKEN_HEADER}`);
        res.setHeader("Access-Control-Allow-Methods", "GET, POST");
        res.setHeader("Access-Control-Max-Age", "600");
        return send(res, 204, "", "text/plain");
      }
      const given = Buffer.from(String(req.headers[TOKEN_HEADER] || ""));
      const expected = Buffer.from(token);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
        return send(res, 403, { error: "Load the page again to reconnect.", code: "reconnect" });
      }
      return api(req, res, url);
    }

    if (req.method !== "GET") return send(res, 405, { error: "Method not allowed." });
    const file = STATIC[url.pathname];
    if (!file) return send(res, 404, "Not found", "text/plain");
    // The page carries the token, so only a navigation may read it: a script
    // or a fetch from elsewhere is answered with nothing.
    if (file[0] === "index.html" && req.headers["sec-fetch-mode"] && req.headers["sec-fetch-mode"] !== "navigate") {
      return send(res, 403, "Forbidden", "text/plain");
    }
    let body = readFileSync(join(ui, file[0]), "utf8");
    if (file[0] === "index.html") body = body.replace("__SERVICE_TOKEN__", token);
    res.setHeader("Content-Security-Policy", csp());
    return send(res, 200, body, file[1]);
  }

  async function onRequest(req, res) {
    res.on("error", () => {});
    try {
      await route(req, res);
    } catch (e) {
      if (res.headersSent) return res.end();
      if (Number.isInteger(e?.status)) return send(res, e.status, { error: e.message, code: e.code });
      if (e?.name === "ReaderError") return send(res, 409, { error: "AutoClaw's store could not be read.", code: e.code });
      log(`autoclaw-sessions: ${e?.message ?? e}`);
      send(res, 500, { error: "The local service hit an error; it is in Magpie's log.", code: "serviceError" });
    }
  }

  function listen() {
    return new Promise((resolvePromise, reject) => {
      server = createServer(onRequest);
      server.headersTimeout = 20_000;
      server.requestTimeout = 120_000;
      server.keepAliveTimeout = 10_000;
      // a client that hangs up mid-line is its own affair
      server.on("clientError", (_e, socket) => socket?.destroy?.());
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        server.on("error", () => {});
        resolvePromise();
      });
    });
  }

  // ---- holding the port -------------------------------------------------------

  const pause = (ms) =>
    new Promise((r) => {
      const t = setTimeout(r, ms);
      t.unref?.();
    });

  // How long to wait before asking again. Briefly at first: most often what
  // holds the port or the lock is the host Magpie had before this one, still
  // closing, and a page opening right then finds the service in a moment. A
  // host that goes on serving, or a program that holds the port for good, is
  // asked at a walk.
  const waitMs = (waits) => (waits < QUICK_WAITS ? Math.min(retryMs, QUICK_MS) : retryMs);

  async function run() {
    for (let waits = 0; !stopped; ) {
      release = takeLock(lockFile);
      if (!release) {
        // another live host serves; its time ends with its host
        if (state !== "held") {
          state = "held";
          resolveReady();
        }
        await pause(waitMs(waits++));
        continue;
      }
      try {
        await listen();
      } catch (e) {
        release();
        release = null;
        if (stopped) return;
        if (e?.code !== "EADDRINUSE") {
          // nothing a retry mends (a port that may not be bound)
          state = "blocked";
          problem = `The service can't listen on 127.0.0.1:${port}: ${e?.code ?? e}`;
          log(`autoclaw-sessions: ${problem}`);
          resolveReady();
          return;
        }
        if (waits === QUICK_WAITS) log(`autoclaw-sessions: 127.0.0.1:${port} is in use; asking again every ${retryMs / 1000}s`);
        state = "blocked";
        problem = `127.0.0.1:${port} is in use by another program`;
        resolveReady();
        await pause(waitMs(waits++));
        continue;
      }
      state = "listening";
      problem = "";
      actualPort = server.address().port;
      resolveReady();
      return;
    }
  }

  function stop() {
    stopped = true;
    if (server) {
      server.close();
      server.closeAllConnections?.();
      server = null;
    }
    release?.();
    release = null;
  }

  void run().catch((e) => {
    state = "blocked";
    problem = String(e?.message ?? e);
    log(`autoclaw-sessions: ${problem}`);
    resolveReady();
  });

  return {
    ready,
    stop,
    get port() {
      return actualPort;
    },
    get state() {
      return state;
    },
    get problem() {
      return problem;
    },
  };
}

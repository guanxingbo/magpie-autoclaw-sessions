// The service on its own, outside Magpie: to look at the page in a browser,
// or to try the API by hand.
//
//   bun run test/serve.mjs
//
// CONFIG_DIR   where it keeps its token and lock (a new folder unless set)
// PORT         3493 unless set; 0 takes any free port
// AUTOCLAW_SESSIONS_FAKE_STORE=<file>  serve a store made by the tests
//                                  instead of this computer's own
//
// What it says on stderr is its state. The token its API wants is in
// <CONFIG_DIR>/autoclaw-sessions/service-token.json; the page at / carries it.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startService } from "../lib/service.mjs";

const port = Number(process.env.PORT ?? 3493);
const configDir = process.env.CONFIG_DIR || mkdtempSync(join(tmpdir(), "autoclaw-sessions-serve-"));
const find = process.env.AUTOCLAW_SESSIONS_FAKE_STORE
  ? () => [{ id: "official:test", edition: "official", account: "test", file: process.env.AUTOCLAW_SESSIONS_FAKE_STORE }]
  : undefined;

const service = startService({ port, configDir, ...(find ? { find } : {}) });
await service.ready;
console.error(JSON.stringify({ state: service.state, port: service.port, problem: service.problem, configDir }));
if (service.state !== "listening") process.exit(1);

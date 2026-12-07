// The entry as Magpie's host calls it: imported for its `default { id, server }`
// and called once the plugin is loaded, in whatever host that is.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { createPlugin, default: entry } = await import(new URL("../index.mjs", import.meta.url).href);

const configDir = mkdtempSync(join(tmpdir(), "autoclaw-entry-config-"));

// Ports nothing holds, as these tests need: asked of the system, then given up.
const freePort = () =>
  new Promise((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
const PORT = await freePort();
const DEFAULT = await freePort();

const plugin = createPlugin({ defaultPort: DEFAULT });
const dataDir = join(configDir, "autoclaw-sessions");
const lockFile = join(dataDir, "service.lock");
const token = () => JSON.parse(readFileSync(join(dataDir, "service-token.json"), "utf8")).token;
// nobody there answers with a refused connection
const statusAt = (port) =>
  fetch(`http://127.0.0.1:${port}/api/status`, { headers: { host: `127.0.0.1:${port}`, "x-autoclaw-sessions-token": token() } }).then(
    (r) => r.json(),
    (e) => ({ code: e.code }),
  );
const until = async (look, ms = 8000) => {
  const end = Date.now() + ms;
  while (!(await look())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 100));
  }
};

afterAll(() => rmSync(configDir, { recursive: true, force: true }));

test("is the one thing the host looks for", () => {
  expect(typeof entry).toBe("object");
  expect(entry.id).toBe("autoclaw-sessions");
  expect(typeof entry.server).toBe("function");
});

test("does nothing until the host calls", () => {
  expect(existsSync(dataDir)).toBe(false);
});

test("says so, without a stack, where there is no Magpie host", async () => {
  await expect(plugin.server(undefined, {})).rejects.toMatchObject({ plain: true, message: "AutoClaw Sessions needs Magpie's plugin host." });
  expect(existsSync(dataDir)).toBe(false);
});

test("starts the service, and returns at once: the host's load is not held up", async () => {
  const t = performance.now();
  await expect(plugin.server({ directory: configDir }, { port: PORT })).resolves.toEqual({});
  expect(performance.now() - t).toBeLessThan(1000);
  expect(await statusAt(PORT)).toMatchObject({ ok: true, state: "listening", port: PORT });
});

test("called again with the same options keeps what it started", async () => {
  const lock = statSync(lockFile).mtimeMs;
  await plugin.server({ directory: configDir }, { port: String(PORT) });
  expect(statSync(lockFile).mtimeMs).toBe(lock); // the same service still holds it
  expect(await statusAt(PORT)).toMatchObject({ ok: true, state: "listening" });
});

test("a port that is none is the default one, and the old service makes way", async () => {
  await plugin.server({ directory: configDir }, { port: "not a port" });
  // the new one takes the install's lock once the old one has let it go
  await until(async () => (await statusAt(DEFAULT)).state === "listening");
  expect(await statusAt(DEFAULT)).toMatchObject({ ok: true, port: DEFAULT });
  expect(await statusAt(PORT)).toMatchObject({ code: "ECONNREFUSED" });
});

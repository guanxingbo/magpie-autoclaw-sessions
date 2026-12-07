// AutoClaw Sessions — the plugin's entry, loaded by Magpie's Bun plugin host.
//
// Magpie's plugin pages may not make a request of their own, so the page
// (page/index.html) hands its frame over to a service. That service lives in
// this host: Magpie calls server() as it loads the plugin, and what server()
// starts lives as long as the host does.
//
// - Importing this module does nothing: no port, no file.
// - server() starts the service on 127.0.0.1 (lib/service.mjs) and returns
//   once it is listening — or, where another host still holds the port, once
//   that is seen — so a service that must wait never holds up the host's load.
// - Magpie never calls a stop. It closes the host's stdin and the host exits,
//   which ends the service with it.
// - Nothing is written into this folder: Magpie watches the files of a plugin
//   added by its path, and starts the host again when one changes.

import { isAbsolute } from "node:path";
import { startService } from "./lib/service.mjs";

export const DEFAULT_PORT = 3493;

// Made to measure: the tests give it another default port, so they never
// touch an installed plugin's.
export function createPlugin({ defaultPort = DEFAULT_PORT } = {}) {
  const portOf = (v) => {
    const n = Number(v);
    return Number.isInteger(n) && n > 0 && n <= 65535 ? n : defaultPort;
  };
  // where exports go, when the reader named a folder of their own
  const exportDirOf = (v) => (typeof v === "string" && isAbsolute(v) ? v : "");

  let running = null;

  async function server(input, options) {
    if (!input?.directory) {
      throw Object.assign(new Error("AutoClaw Sessions needs Magpie's plugin host."), { plain: true });
    }
    const port = portOf(options?.port);
    const exportDir = exportDirOf(options?.exportDir);
    if (!running || running.port !== port || running.exportDir !== exportDir || running.configDir !== input.directory) {
      const previous = running;
      running = { port, exportDir, configDir: input.directory, service: startService({ port, configDir: input.directory, ...(exportDir ? { exportDir } : {}) }) };
      previous?.service.stop();
    }
    await running.service.ready;
    return {};
  }

  return { id: "autoclaw-sessions", server };
}

export default createPlugin();

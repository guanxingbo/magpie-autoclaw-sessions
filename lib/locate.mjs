// Where AutoClaw keeps its conversations.
//
// Each edition of AutoClaw has a data folder, with one folder per account
// under accounts/, and the account's conversation store at
// runtime/runtime.sqlite inside it. Nothing in the path is documented; the
// folders are looked for in every place an edition has been seen to use.

import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const EDITIONS = [
  { id: "official", dir: "AutoClaw-official" },
  { id: "oversea", dir: "AutoClaw-oversea-official" },
];

// The folders each edition's data folder sits in, nearest first.
export function dataRoots(platform = process.platform, env = process.env) {
  const out = [];
  const add = (p) => {
    if (p && !out.includes(p)) out.push(p);
  };
  if (platform === "win32") {
    // APPDATA can be unset where a shell was started oddly; the profile
    // folder still says where it is
    add(env.APPDATA);
    if (env.USERPROFILE) add(join(env.USERPROFILE, "AppData", "Roaming"));
  } else if (platform === "darwin") {
    if (env.HOME) add(join(env.HOME, "Library", "Application Support"));
  } else {
    add(env.XDG_CONFIG_HOME);
    if (env.HOME) add(join(env.HOME, ".config"));
  }
  return out;
}

// One source for every account folder that has a store, whichever edition
// and account it belongs to.
export function findSources(opts = {}) {
  const out = [];
  for (const root of opts.roots || dataRoots()) {
    for (const edition of opts.editions || EDITIONS) {
      const accounts = join(root, edition.dir, "accounts");
      let names;
      try {
        names = readdirSync(accounts, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name)
          .sort();
      } catch {
        continue; // no such edition here
      }
      for (const name of names) {
        const file = join(accounts, name, "runtime", "runtime.sqlite");
        if (!existsSync(file)) continue;
        if (out.some((s) => s.file === file)) continue;
        out.push({ id: `${edition.id}:${name.slice(0, 12)}`, edition: edition.id, account: name, file });
      }
    }
  }
  return out;
}

// The folder exports go to when the page saves them rather than downloading.
export function exportRoot(env = process.env) {
  return env.AUTOCLAW_SESSIONS_EXPORT_DIR || join(homedir(), "Documents", "AutoClaw Exports");
}

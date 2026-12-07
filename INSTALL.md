# AutoClaw Sessions · Installation

English | [中文](安装说明.md)

## The short version

Yes — having magpie load this plugin is all it takes; nothing else to prepare:

1. Copy the plugin folder to the other computer.
2. Run one command: `magpie plugin add "<folder path>"`.
3. In magpie's sidebar open "AutoClaw Sessions"; the first time, press "Start browsing".

No Node.js, no Bun, and no `npm install`: the plugin has no dependencies and runs on the runtime magpie ships.

The only prerequisite: that computer has AutoClaw installed and signed in.

## Requirements

| Item | Requirement |
| --- | --- |
| magpie | 0.1.3681 or newer. Check with `magpie --version` |
| AutoClaw | Installed and signed in (either edition works). The plugin reads the current Windows user's data: `%APPDATA%\AutoClaw-official\accounts\<account>\runtime\runtime.sqlite`; the oversea edition lives under `AutoClaw-oversea-official` |
| Operating system | Tested on Windows only; macOS / Linux are untested |

For the record: built and verified on magpie 0.1.5829; this machine ran 0.1.5838 when this was written — loading and service startup both fine.

## Install steps

**1. Place the folder.** Copy the plugin folder to a fixed location, say `D:\Tools\magpie-autoclaw-sessions`. Required contents: `index.mjs`, `package.json`, `lib\`, `page\`, `ui\`; `test\` and the two documents can be left out.

Installed by path, magpie does not copy the files into its own directory — it uses this folder where it stands. So place it first, install second, and do not move or delete it afterwards ("Moving, updating, uninstalling" below has the way to relocate it).

**2. Install.**

```
magpie plugin add "D:\Tools\magpie-autoclaw-sessions"
```

magpie answers `✓ added …` and lists every plugin. A newly added plugin is on by default, listed by its folder path.

**3. Open it.** magpie's sidebar, in the Plugins group, gains "AutoClaw Sessions". Click it.

**4. First confirmation.** The page first says "Read the AutoClaw sessions on this computer"; only after "Start browsing" does it read session content — before that it counts the sessions and nothing more. The confirmation is asked once, recorded in magpie's config directory (`%USERPROFILE%\.config\magpie\autoclaw-sessions\ack.json`); it does not travel with the plugin folder.

## Check it worked

- `magpie plugin list` has this folder path with `on` after it.
- The page shows "Connected" at the top right, and the left lists sessions by account and project.

## Options

Usually untouched.

| Option | Default | What it does |
| --- | --- | --- |
| `port` | `3493` | The local service's port; listens on 127.0.0.1 only |
| `exportDir` | empty | Absolute path of the export folder; left empty, `Documents\AutoClaw Exports` |

See the current options:

```
magpie plugin options "D:\Tools\magpie-autoclaw-sessions"
```

Set them. The quotes inside the JSON are spelled differently per terminal; all three below were tested and work.

Git Bash:

```
magpie plugin options 'D:\Tools\magpie-autoclaw-sessions' '{"port":3494,"exportDir":"C:/Users/me/Exports"}'
```

PowerShell:

```
magpie plugin options "D:\Tools\magpie-autoclaw-sessions" --% "{\"port\": 3494, \"exportDir\": \"C:/Users/me/Exports\"}"
```

Command prompt (cmd):

```
magpie plugin options "D:\Tools\magpie-autoclaw-sessions" "{\"port\":3494, \"exportDir\":\"C:/Users/me/Exports\"}"
```

- **Use forward slashes `/` in path values**, not `\\`. The backslash spelling makes magpie answer `options are a JSON object` in all three terminals; the reason was not chased down. Windows itself accepts forward-slash paths.
- Setting options restarts the plugin host once, a second or so; open the page again afterwards.
- Back to the defaults: `magpie plugin options "D:\Tools\magpie-autoclaw-sessions" off`

## Exporting

"Save Markdown" / "Save JSON" on the page: the local service writes the file straight into the export folder (one sub-folder per project), and the toast can open that folder.

An export is plain text with the whole conversation in it; mind where the folder is. Set `exportDir` to put it somewhere else.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| No "AutoClaw Sessions" in the sidebar | Not added, or turned off. Check `magpie plugin list`; `magpie plugin on "<folder path>"` turns it on |
| The page stays on "The local service did not start…" | The plugin is off, or port 3493 is held by another program. `magpie plugin on` for the first; for the second, set `port` to another number and open the page again |
| "No AutoClaw conversation store was found on this computer." | No AutoClaw data for this Windows user. Install AutoClaw, sign in, have a conversation, then open the page again |
| "Can't be read" | The AutoClaw version's schema differs from what the plugin knows (2.7). The plugin is read-only and breaks nothing; it needs an update for the new schema |
| "The local service started again; this page must load again to reach it." | Press "Reload" |
| "The local service is away." | Press "Retry"; if it keeps failing, check the plugin is on |
| Opened from another computer via `magpie web` | Untested; no promises |

## Moving, updating, uninstalling

- **Update the plugin**: overwrite the old files in the folder with the new ones. magpie watches this folder; a file change reloads the plugin.
- **Move it**: `magpie plugin rm "<old path>"` first, then move the folder, then `magpie plugin add "<new path>"`. Options have to be set again.
- **Turn it off for a while**: `magpie plugin off "<folder path>"`; the folder and the confirmation record stay.
- **Uninstall**: `magpie plugin rm "<folder path>"`; the folder can then be deleted.
- **Take back the "Start browsing" confirmation**: turn the plugin off, then delete `%USERPROFILE%\.config\magpie\autoclaw-sessions\ack.json`; the page asks again the next time.

## Not yet verified

- The whole path on a brand-new computer, from copying the folder to seeing sessions. Each step was verified separately on this machine: install by path, the on-state, options, removal.
- Whether magpie's window has an "install from folder" entry anywhere. What was verified here is the command line.
- macOS / Linux, and opening it remotely through `magpie web`.

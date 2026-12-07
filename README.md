# AutoClaw Sessions · magpie-autoclaw-sessions

English | [中文](README.zh-CN.md)

Browse, search and export the conversations AutoClaw keeps on this computer, in a page inside magpie's window. Read-only: it changes and deletes nothing of AutoClaw's.

- **On the left**, sessions are listed by AutoClaw's account (CN / oversea) and project, newest first, with marks for archived, in-progress and turn counts.
- **On the right**, a conversation is laid out the way magpie's own `read_session` lays one out: `[1] user`, `[5] called Bash`, `[6] answered`, `[7] answer`; reasoning and tool input fold away.
- **Search** what was said: three characters or more go through AutoClaw's own full-text index, shorter words are scanned entry by entry; a hit jumps to the entry it is in.
- **Sessions still running** are looked at every few seconds for new messages (an index-only question; anything is read again only when something changed).
- **Export** a session as Markdown (the same shape magpie's `read_session` gives) or as JSON (every entry exactly as it is stored).

## Install

Needs magpie 0.1.3681 or newer. **Tested on Windows only** (developed and verified on magpie 0.1.5829 / Windows; macOS and Linux are untested). For full steps on another computer see [INSTALL.md](INSTALL.md) — in one line: copy the folder over; no Node, no Bun, nothing to install.

```
magpie plugin add <the path to this folder>
```

The plugin is on by default once added, and an "AutoClaw Sessions" item appears in the Plugins group of the sidebar. The first time the page opens it asks for a confirmation — "Start browsing" — and only then reads session content (before that it counts the sessions and nothing more).

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `port` | `3493` | The port the local service listens on; 127.0.0.1 only |
| `exportDir` | empty | Absolute path of the export folder; left empty, `Documents\AutoClaw Exports` |

View and set them with `magpie plugin options <plugin path>`. The JSON's quoting differs by terminal; use forward slashes in path values — the spellings that work are in [INSTALL.md](INSTALL.md). `magpie plugin options <plugin path> off` puts the defaults back.

## How it works

magpie's plugin page runs in a `sandbox="allow-scripts"` frame that cannot make a request of its own, so the plugin is two halves:

1. **The bootstrap page** (`page/`): the page magpie shows. It does one thing — wait for magpie to bring the plugin host up, then hand its frame over to the local service. The window's theme, language and colour tokens travel in the address; when the window changes them later, this page follows.
2. **The local service** (`lib/service.mjs`): started by magpie's plugin host as it loads the plugin (`server()` in `index.mjs`), ended with the host. It serves the interface and everything the interface asks for; AutoClaw's database is opened and closed per request.

The service answers only its own Host; the interface is served for navigation requests only; every `/api/*` call must carry the token (the token lives inside the interface page — a request from outside this machine cannot have it). One service per installation: a later host waits for the earlier one to give up the port. The token survives across hosts, so a page already open reconnects by itself after the host restarts.

## Why "Save" instead of "Download"

magpie's page frame lets nothing be downloaded: in a sandboxed frame the export's request reaches the service but the browser never writes the file (tested on Edge 158, the same WebView2 magpie uses). So an export is written straight into the export folder by the service (one sub-folder per project), and the toast can open that folder.

## Privacy

- AutoClaw's database is opened read-only (`%APPDATA%\AutoClaw-official\accounts\<account>\runtime\runtime.sqlite`, likewise for the oversea edition), one open per request, closed after, never in AutoClaw's way.
- Only that database is read. Credential files ending in `.enc` and model-connection configuration are not touched.
- Session content moves over 127.0.0.1 on this machine alone and is sent to no network address; magpie's logs hold only lines like "exported once (N bytes)" — never content.
- Exported files are plain text with everything in them; mind where the folder is.

## Limitations

- AutoClaw has no published documentation for this database. The reading logic follows the structure of AutoClaw 2.7 (`user_version` 89); if a later AutoClaw changes it, the page says "Can't be read" rather than breaking. `bun run test/live-check.mjs` gives a read-only health check against a real store.
- Tool results are cut in the interface and in Markdown (600 / 8,000 characters; "Show all" reads the whole of one); the JSON is whole.
- In the database an `answer` repeats the last assistant message of its turn verbatim; it is shown once here.
- Opened from another computer through `magpie web`, the service needs a magpie version that forwards it; macOS / Linux are untested.

## Development

```
bun test                      # unit tests: a store is built in AutoClaw's shape and read
bun run test/serve.mjs        # the service alone, without magpie (PORT / CONFIG_DIR can be set)
bun run test/live-check.mjs   # read-only health check against a real store; prints counts, shapes and timings only
bun run test/make-store.mjs   # a store of made-up data to try the page on; <store> append adds a turn, start opens one and leaves it open
```

- **Installed by path, magpie watches this folder**: any file change restarts the plugin host, which every plugin shares. Before a big change, `magpie plugin off <path>`; open it again when done.
- **Never write files into the plugin folder at run time** — the host restarts for ever. The service's own things live in the `autoclaw-sessions/` folder of magpie's config directory.
- An export is read a page at a time and written as it is read: the host has one thread, and one long session must not block the other plugins.

```
index.mjs          the plugin's entry: server() starts the service
lib/locate.mjs     where AutoClaw keeps its stores
lib/reader.mjs     reads a store (read-only), opened and closed per request
lib/render.mjs     the Markdown / JSON exports
lib/service.mjs    the local service: token, checks, single-instance lock, exports
page/              the bootstrap page magpie shows
ui/                the interface the service serves
test/              a store of fake data, tests for each layer, a script to serve alone
INSTALL.md         steps for another computer, option spellings, troubleshooting
```

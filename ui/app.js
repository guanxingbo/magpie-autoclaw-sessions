// The interface, served by the plugin's own service (lib/service.mjs) rather
// than by Magpie, so that it may ask for what it shows.
//
// Left: AutoClaw's accounts, each with its projects and, under them, its
// sessions — a session belongs to a project, a project to a folder. Right: a
// session's conversation, laid out the way Magpie's own read_session lays one
// out:
//
//   [1] user: …
//   [5] assistant called Bash: {…}
//   [6] tool answered: …
//
// Everything a session says reaches the page as text and never as markup: a
// conversation is nobody's to trust as HTML.
//
// While the page is looked at, the service is asked every few seconds whether
// anything changed (an index-only question); only then is anything read again.

(() => {
  "use strict";

  const HEADER = "x-autoclaw-sessions-token";
  const PAGE = 80; // entries at a time
  const POLL_MS = 4000;
  const token = document.querySelector('meta[name="autoclaw-sessions-token"]')?.content || "";
  const params = new URLSearchParams(location.search);

  // ---- the window's look --------------------------------------------------------
  //
  // Magpie's look comes in the address the bootstrap page sent this one to,
  // and again as a message whenever it changes: Magpie's window tells its
  // frames (pluginpages.js), and a message still reaches this page, which
  // took the frame over. Only a parent's message is heeded, and in it only
  // a look.

  const W = globalThis.AutoClawWords || { zh: {}, en: {} };
  let lang = "zh";
  let look = ""; // the look as last applied, to tell a change from the same again
  const root = document.documentElement;
  const speaksZh = (v) => (v == null ? true : String(v).toLowerCase().startsWith("zh"));

  function applyTheme({ dark, lang: spoken, wall, tokens }) {
    const now = JSON.stringify([!!dark, speaksZh(spoken), !!wall, tokens]);
    if (now === look) return false;
    look = now;
    root.dataset.theme = dark ? "dark" : "light";
    // the frame's canvas matches the window's, not a white sheet in dark; a
    // light one is light only, so a browser that repaints light pages dark
    // leaves it as the window is left
    root.style.colorScheme = dark ? "dark" : "light only";
    // a picture behind the window's pages shows under this one too
    root.toggleAttribute("data-wall", !!wall);
    lang = speaksZh(spoken) ? "zh" : "en";
    root.lang = lang === "zh" ? "zh-CN" : "en";
    for (const [k, v] of Object.entries(tokens || {})) {
      // Magpie's names (bg, fg-2, accent-soft, …) and nothing but: a value is
      // a colour, a font or the like, printable and short
      if (/^[a-z][a-z0-9-]{0,23}$/.test(k) && /^[\x20-\x7e]{1,160}$/.test(String(v))) root.style.setProperty("--magpie-" + k, String(v));
    }
    return true;
  }

  let fromAddress = {};
  try {
    fromAddress = JSON.parse(atob(params.get("tokens") || "")) || {};
  } catch {}
  applyTheme({ dark: params.get("theme") === "dark", lang: params.get("lang"), wall: params.get("wall") === "1", tokens: fromAddress });

  const T = (key, ...args) =>
    String(W[lang][key] ?? W.en[key] ?? key).replace(/«(\d+)»/g, (_, n) => args[Number(n) - 1] ?? "");

  // ---- small things ------------------------------------------------------------

  // An element. A child that is a string is a text node, so nothing a session
  // says is ever parsed.
  function h(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (k === "dataset") Object.assign(n.dataset, v);
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids) if (kid != null && kid !== false) n.append(kid);
    return n;
  }
  const $ = (sel) => document.querySelector(sel);
  const side = $("#side");
  const main = $("#main");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const pad = (n) => String(n).padStart(2, "0");
  const fmt = (n) => Number(n || 0).toLocaleString(lang === "zh" ? "zh-CN" : "en-US");

  function when(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function ago(iso) {
    const t = new Date(iso).getTime();
    if (Number.isNaN(t)) return "";
    const s = (Date.now() - t) / 1000;
    if (s < 60) return T("justNow");
    if (s < 3600) return T("minutesAgo", Math.floor(s / 60));
    if (s < 86400) return T("hoursAgo", Math.floor(s / 3600));
    const d = new Date(t);
    const day = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    return d.getFullYear() === new Date().getFullYear() ? day : `${d.getFullYear()}-${day}`;
  }

  const roleName = (type) =>
    ({ request: T("roleUser"), answer: T("roleAnswer"), assistant: T("roleAssistant"), reasoning: T("reasoning") })[type] || String(type || "");

  // A tool call on one line: the first of its arguments that says what it does.
  function summarize(input) {
    if (!input || typeof input !== "object") return "";
    for (const k of ["command", "path", "query", "pattern", "url", "operation", "action", "ref", "summary"]) {
      if (typeof input[k] === "string" && input[k]) return oneLine(input[k]);
    }
    const s = JSON.stringify(input);
    return oneLine(s.length > 120 ? s.slice(0, 120) + "…" : s);
  }
  const oneLine = (s) => String(s).replace(/\s+/g, " ");
  // A folder's last steps: the whole of it is long, and in the tooltip.
  const tail = (path) => {
    const sep = String(path).includes("\\") ? "\\" : "/";
    const parts = String(path || "").split(/[\\/]/).filter(Boolean);
    return (parts.length > 2 ? "…" + sep : "") + parts.slice(-2).join(sep);
  };
  const pretty = (input) => (input && typeof input === "object" ? JSON.stringify(input, null, 2) : String(input ?? ""));

  // The query's every place in a snippet, marked.
  function marked(text, q) {
    const out = [];
    const hay = text.toLowerCase();
    const needle = q.toLowerCase();
    let i = 0;
    for (;;) {
      const at = hay.indexOf(needle, i);
      if (at < 0 || !needle) {
        out.push(text.slice(i));
        break;
      }
      out.push(text.slice(i, at), h("mark", { text: text.slice(at, at + needle.length) }));
      i = at + needle.length;
    }
    return out;
  }

  // ---- what is shown -------------------------------------------------------------

  const S = {
    status: null,
    source: null, // the AutoClaw account on the left
    tree: null,
    sessions: [],
    closed: new Set(), // projects folded away
    session: null, // the session on the right
    items: [], // its entries, in order
    done: false, // its first entry is on the page
    toEnd: true, // its latest entry is on the page
    focusSeq: 0, // an entry to go to once drawn
    loading: false,
    opened: new Set(), // folds the reader opened
    query: "",
    results: null,
    searching: false,
    offline: false,
    gaveUp: false, // the service was away for long, and asking stopped
    tokenLost: false, // the service answers, with another token than the page's
    reconnecting: false,
    polling: false,
    shown: true, // Magpie says whether the page is on show; a hidden one asks for nothing
    digests: new Map(), // what each account last looked like
  };

  // ---- the service ----------------------------------------------------------------

  async function api(path, body) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 30000);
    try {
      const res = await fetch(path, {
        method: body ? "POST" : "GET",
        headers: { [HEADER]: token, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
        signal: ctl.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const e = new Error(data.error || `HTTP ${res.status}`);
        e.status = res.status;
        e.code = data.code;
        throw e;
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  const get = (path, query) => {
    const q = new URLSearchParams(query);
    return call(`${path}?${q}`);
  };

  // api(), saying when the service itself is away (a host restarting): the
  // reader is told once and it is asked again until it is back.
  async function call(path, body) {
    try {
      const data = await api(path, body);
      return data;
    } catch (e) {
      if (e instanceof TypeError || e?.name === "AbortError") wentAway();
      else if (e?.code === "reconnect") tokenLost();
      throw e;
    }
  }

  function wentAway() {
    if (S.offline) return;
    S.offline = true;
    paintState();
    paintMain({ scroll: "keep" });
    void reconnect();
  }

  // The service is there but knows this page no more: its kept token was
  // lost (a host starting with an emptied config folder). The page as it is
  // can't reach it again; loaded again, it carries the new token.
  function tokenLost() {
    if (S.tokenLost) return;
    S.tokenLost = true;
    paintMain({ scroll: "keep" });
  }

  // Asked again until the service answers or the reader is given up on: a
  // host that is restarting is back in seconds; one gone for good leaves
  // the page a button to try again by hand.
  async function reconnect() {
    if (S.reconnecting) return;
    S.reconnecting = true;
    S.gaveUp = false;
    if (S.offline) paintMain({ scroll: "keep" });
    for (let i = 0; i < 90 && S.offline && !S.tokenLost; i++) {
      await sleep(2000);
      try {
        await api("/api/status");
        S.offline = false;
        paintState();
        await load();
        // what was asked for while it was away is asked for again
        if (S.query) await runSearch();
        else if (S.session?.pending) await openSession(S.session.id);
        else paint();
        break;
      } catch (e) {
        if (e?.code === "reconnect") tokenLost();
      }
    }
    S.reconnecting = false;
    if (S.offline && !S.tokenLost) {
      S.gaveUp = true;
      paintMain({ scroll: "keep" });
    }
  }

  // A failure while the service is away is the banner's to say: the browser's
  // own words for a connection that didn't happen tell the reader nothing.
  function fail(e) {
    if (S.offline || S.tokenLost) return;
    toast(e?.message || T("loadFailed"));
  }

  function toast(text, action) {
    const t = h("div", { class: "toast" }, h("span", { text }));
    if (action) {
      t.append(
        h("button", {
          type: "button",
          text: action.label,
          onclick: () => {
            t.remove();
            action.run();
          },
        }),
      );
    }
    $("#toasts").append(t);
    setTimeout(() => t.remove(), action ? 12000 : 5000);
  }

  // ---- loading -------------------------------------------------------------------

  async function load() {
    const status = await call("/api/status");
    S.status = status;
    if (status.sources.length && !status.sources.some((s) => s.id === S.source)) {
      S.source = (status.sources.find((s) => s.sessions > 0) || status.sources[0]).id;
      S.session = null;
      S.items = [];
    }
    S.digests.delete(S.source); // whatever changed while away is not news
    await reloadTree();
  }

  async function reloadTree() {
    S.tree = null;
    S.sessions = [];
    if (!S.source || !S.status?.acked) return;
    const tree = await get("/api/tree", { source: S.source });
    S.tree = tree;
    S.sessions = tree.sessions.filter((s) => !s.deleted);
  }

  async function selectSource(id) {
    if (id === S.source) return;
    S.source = id;
    S.session = null;
    S.items = [];
    S.query = "";
    $("#q").value = "";
    S.results = null;
    S.digests.delete(id);
    paint();
    try {
      await reloadTree();
    } catch (e) {
      fail(e);
    }
    paint();
  }

  // A session opens at its end, as a conversation is taken up; focusSeq opens
  // it around one entry instead (a search's hit).
  async function openSession(id, focusSeq = 0) {
    const source = S.source;
    S.session = { id, pending: true };
    S.items = [];
    S.done = false;
    S.toEnd = true;
    S.focusSeq = focusSeq;
    S.query = "";
    $("#q").value = "";
    S.results = null;
    paint();
    const around = focusSeq > 0;
    try {
      const [session, page] = await Promise.all([
        get("/api/session", { source, id }),
        get("/api/entries", around
          ? { source, id, after: Math.max(0, focusSeq - 30), before: focusSeq + 31, limit: 61 }
          : { source, id, limit: PAGE, desc: 1 }),
      ]);
      if (S.source !== source || S.session?.id !== id) return; // the reader moved on
      S.session = session;
      S.items = page.entries;
      const first = page.entries[0]?.seq ?? 0;
      const last = page.entries.at(-1)?.seq ?? 0;
      S.done = first <= 1;
      S.toEnd = last >= (session.head?.nextSeq ?? last + 1) - 1;
      paint({ scroll: around ? "focus" : "end" });
    } catch (e) {
      if (S.source !== source || S.session?.id !== id) return;
      // the service away is the banner's to say: this goes on loading, and
      // is asked for again once the service is back
      fail(e);
      if (S.offline || S.tokenLost) return;
      S.session = { id, failed: e };
      paint();
    }
  }

  async function loadOlder() {
    if (S.done || S.loading || !S.items.length || !S.session || S.session.pending) return;
    S.loading = true;
    paint({ scroll: "keep" });
    try {
      const first = S.items[0].seq;
      const page = await get("/api/entries", { source: S.source, id: S.session.id, before: first, limit: PAGE, desc: 1 });
      if (page.entries.length) S.items = [...page.entries, ...S.items];
      S.done = page.entries.length < PAGE;
    } catch (e) {
      fail(e);
    }
    S.loading = false;
    paint({ scroll: "keep" });
  }

  // What changed since the last look: the tree, and a session's new entries.
  async function refresh() {
    await reloadTree();
    paintSide();
    if (S.query || !S.session || S.session.pending || S.session.failed) {
      if (!S.session) paintMain({ scroll: "keep" });
      return;
    }
    const id = S.session.id;
    const last = S.items.at(-1)?.seq ?? 0;
    const [session, page] = await Promise.all([
      get("/api/session", { source: S.source, id }),
      S.toEnd && last ? get("/api/entries", { source: S.source, id, after: last, limit: 500 }) : Promise.resolve({ entries: [] }),
    ]);
    if (S.session?.id !== id || S.query) return;
    S.session = session;
    if (page.entries.length) {
      const stick = atEnd();
      S.items = [...S.items, ...page.entries];
      paint({ scroll: stick ? "end" : "keep" });
      if (!stick) toast(T("newEntries", page.entries.length));
    } else {
      paintMain({ scroll: "keep" });
    }
  }

  async function poll() {
    if (S.polling || S.offline || S.tokenLost || !S.shown || document.hidden || !S.status?.acked || !S.source) return;
    S.polling = true;
    try {
      const { digest } = await get("/api/digest", { source: S.source });
      const seen = S.digests.get(S.source);
      S.digests.set(S.source, digest);
      if (seen !== undefined && seen !== digest) await refresh();
    } catch {} finally {
      S.polling = false;
    }
  }

  async function runSearch() {
    const q = $("#q").value.trim();
    S.query = q;
    S.results = null;
    S.searching = !!q;
    paintMain({ scroll: "top" });
    if (!q) return;
    try {
      const found = await get("/api/search", { source: S.source, q, limit: 100 });
      if (S.query !== q) return;
      S.results = found;
    } catch (e) {
      if (S.query !== q) return;
      S.results = { query: q, hits: [], failed: e?.message };
    }
    S.searching = false;
    paintMain({ scroll: "keep" });
  }

  // ---- saving ----------------------------------------------------------------------

  // A page in Magpie is a sandboxed frame, which is let download nothing: a
  // file the service writes is the export there is. It goes into the export
  // folder, under the session's project, and the reader is told where.
  async function saveToFolder(format) {
    if (!S.session || S.session.pending) return;
    try {
      const r = await call("/api/export", { source: S.source, id: S.session.id, format });
      toast(T("savedTo", r.file), {
        label: T("openFolder"),
        run: () => call("/api/reveal", { dir: r.dir }).catch(fail),
      });
    } catch (e) {
      fail(e);
    }
  }

  async function expand(li, entryId) {
    try {
      const data = await get("/api/entry", { source: S.source, id: S.session.id, entry: entryId });
      const d = data.data || {};
      const c = d.content;
      const whole = typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => p?.text ?? "").join("\n") : JSON.stringify(d, null, 2);
      const pre = li.querySelector("pre");
      if (pre) pre.textContent = whole;
      li.querySelector("[data-act='expand']")?.remove();
    } catch (e) {
      fail(e);
    }
  }

  // ---- drawing -------------------------------------------------------------------------

  const atEnd = () => main.scrollHeight - main.scrollTop - main.clientHeight < 80;

  function paint(opts) {
    paintState();
    paintSide();
    paintMain(opts);
  }

  function paintState() {
    const state = $("#state");
    state.className = "state" + (S.offline ? " off" : "");
    state.replaceChildren(
      h("i"),
      h("span", { text: S.offline ? T("stateOff") : S.status?.state === "held" ? T("stateHeld") : T("stateOk") }),
    );
    $("#q").disabled = !S.status?.acked || !S.status?.sources.length;
  }

  function paintSide() {
    const out = [];
    if (S.status) {
      const byEdition = new Map();
      for (const s of S.status.sources) byEdition.set(s.edition, [...(byEdition.get(s.edition) || []), s]);
      for (const [edition, accounts] of byEdition) {
        for (const source of accounts) {
          const current = source.id === S.source;
          const projects = new Map((current ? S.tree?.projects || [] : []).map((p) => [p.id, p]));
          const groups = new Map([...projects.keys()].map((k) => [k, []]));
          for (const s of current ? S.sessions : []) {
            const key = projects.has(s.projectId) ? s.projectId : "";
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(s);
          }
          const node = h(
            "section",
            { class: "source" + (current ? " current" : "") + (source.error ? " broken" : "") },
            h(
              "button",
              { type: "button", class: "source-head", dataset: { source: source.id }, title: source.file },
              h("span", { class: "name", text: T(edition) + (accounts.length > 1 ? ` · ${source.id.split(":")[1]}` : "") }),
              h("span", { class: "count", text: source.error ? T("unreadable") : String(source.sessions ?? 0) }),
            ),
          );
          for (const [key, list] of groups) {
            const p = projects.get(key);
            const open = !S.closed.has(key);
            node.append(
              h(
                "div",
                { class: "project" + (open ? " open" : "") },
                h(
                  "button",
                  { type: "button", class: "project-head", dataset: { project: key }, title: p?.rootPath || p?.name || "" },
                  h("span", { class: "caret", "aria-hidden": "true" }),
                  h("span", { class: "name", text: p?.name || T("unfiled") }),
                  h("span", { class: "count", text: String(list.length) }),
                ),
                open ? h("div", { class: "project-body" }, ...list.map(sessionRow)) : null,
              ),
            );
          }
          out.push(node);
        }
      }
    }
    side.replaceChildren(...out);
  }

  function sessionRow(s) {
    return h(
      "button",
      {
        type: "button",
        class: "session" + (S.session?.id === s.id ? " selected" : ""),
        dataset: { session: s.id },
        title: s.title || T("untitled"),
      },
      h("span", { class: "s-title", text: s.title || T("untitled") }),
      h(
        "span",
        { class: "s-meta" },
        h("span", { text: ago(s.updatedAt) }),
        s.turns ? h("span", { text: T("turns", s.turns) }) : null,
        s.active ? h("span", { class: "pill live", text: T("active") }) : null,
        s.archived ? h("span", { class: "pill", text: T("archived") }) : null,
        s.external ? h("span", { class: "pill", text: T("fromIM", s.external.provider) }) : null,
      ),
    );
  }

  const blank = (title, hint, extra = []) =>
    h("div", { class: "blank" }, h("h2", { text: title }), hint ? h("p", { text: hint }) : null, ...extra);

  function confirmView() {
    return h(
      "div",
      { class: "blank confirm" },
      h("h2", { text: T("confirmTitle") }),
      h("p", { text: T("confirmBody") }),
      h("button", { type: "button", class: "primary", dataset: { act: "ack" }, text: T("confirmButton") }),
    );
  }

  function searchView() {
    if (!S.results) return h("div", { class: "blank small", text: S.searching ? T("loading") : T("searchFailed") });
    if (S.results.failed) return h("div", { class: "blank small", text: T("searchFailed") });
    const by = new Map();
    for (const hit of S.results.hits) by.set(hit.sessionId, [...(by.get(hit.sessionId) || []), hit]);
    const order = new Map(S.sessions.map((s, i) => [s.id, i]));
    const known = [...by.keys()].filter((id) => order.has(id)).sort((a, b) => order.get(a) - order.get(b));
    const n = S.results.hits.length;
    const box = h("section", { class: "results" });
    box.append(
      h(
        "header",
        { class: "results-head" },
        h("span", { class: "q", text: S.results.query }),
        h("span", { class: "muted", text: n === 0 ? T("noHits") : n === 1 ? T("hitsOne") : T("hits", fmt(n), known.length) }),
        S.results.how ? h("span", { class: "pill", text: S.results.how === "full-text" ? T("howFts") : T("howScan") }) : null,
      ),
    );
    for (const id of known) {
      const s = S.sessions.find((x) => x.id === id);
      const project = S.tree?.projects.find((p) => p.id === s.projectId);
      box.append(
        h(
          "div",
          { class: "hit-group" },
          h(
            "button",
            { type: "button", class: "hit-session", dataset: { open: id }, title: s.title },
            h("span", { class: "s-title", text: s.title || T("untitled") }),
            h("span", { class: "s-meta", text: [project?.name, ago(s.updatedAt)].filter(Boolean).join(" · ") }),
          ),
          ...by.get(id).map((hit) =>
            h(
              "button",
              { type: "button", class: "hit", dataset: { open: id, seq: hit.seq ?? 0 } },
              h("span", { class: "seq", text: hit.seq ? `[${hit.seq}]` : "" }),
              h("span", { class: "who", text: roleName(hit.type) }),
              h("span", { class: "snippet" }, ...marked(hit.snippet, S.results.query)),
            ),
          ),
        ),
      );
    }
    return box;
  }

  function row(e) {
    const seq = h("span", { class: "seq", text: `[${e.seq}]` });
    const at = { dataset: { seq: e.seq } };
    switch (e.type) {
      case "user":
        return h(
          "li",
          { ...at, class: "msg user" },
          seq,
          h("div", { class: "body" }, h("div", { class: "text", text: e.text }), e.guide ? h("div", { class: "note", text: T("guide") }) : null),
        );
      case "assistant":
      case "answer":
        // the calls it made are entries of their own, and what it said last
        // is the answer's, said again
        if (!e.text || e.repeat) return null;
        return h(
          "li",
          { ...at, class: "msg say " + e.type },
          seq,
          h("div", { class: "body" }, h("div", { class: "who", text: T(e.type === "answer" ? "roleAnswer" : "roleAssistant") }), h("div", { class: "text", text: e.text })),
        );
      case "reasoning":
        // shut until opened: a turn has many, and the thread of the
        // conversation is the questions and the answers
        return h(
          "li",
          { ...at, class: "msg reason" },
          seq,
          h("details", { class: "fold", dataset: { fold: e.id }, open: S.opened.has(e.id) }, h("summary", { text: T("reasoning") }), h("pre", { class: "text", text: e.text })),
        );
      case "call":
        return h(
          "li",
          { ...at, class: "msg call" },
          seq,
          h(
            "details",
            { class: "fold", dataset: { fold: e.id }, open: S.opened.has(e.id) },
            h("summary", {}, h("span", { class: "tool", text: T("called", e.name) }), h("span", { class: "hint", text: summarize(e.input) })),
            h("pre", { class: "text", text: pretty(e.input) }),
          ),
        );
      case "result": {
        return h(
          "li",
          { ...at, class: "msg result" + (e.error ? " failed" : "") },
          seq,
          h(
            "details",
            { class: "fold", dataset: { fold: e.id }, open: S.opened.has(e.id) || (!e.error && e.size <= 240) },
            h(
              "summary",
              {},
              h("span", { class: "tool", text: T("resultOf", e.name) }),
              e.error ? h("span", { class: "hint", text: T("resultFailed", `${e.error.code || ""} ${e.error.message || ""}`.trim()) }) : null,
            ),
            h("pre", { class: "text", text: e.text }),
            e.more ? h("button", { type: "button", class: "link", dataset: { act: "expand", entry: e.id }, text: T("showAll", fmt(e.size)) }) : null,
          ),
        );
      }
      case "attachment":
        return h(
          "li",
          { ...at, class: "msg attach" },
          seq,
          h(
            "div",
            { class: "body muted" },
            h("div", { text: [e.name, e.bytes ? `${Math.ceil(e.bytes / 1024)} KB` : "", e.mediaType].filter(Boolean).join(" · ") }),
            e.path ? h("div", { class: "path", text: e.path }) : null,
          ),
        );
      case "compaction":
        return h("li", { ...at, class: "msg compaction" }, seq, h("div", { class: "rule", text: e.reason || "—" }));
      default:
        return null; // context resources: not conversation
    }
  }

  function sessionView() {
    const s = S.session;
    if (s.pending) return [h("div", { class: "blank small", text: T("loading") })];
    if (s.failed) return [blank(T("loadFailed"), String(s.failed.message || ""))];
    const project = S.tree?.projects.find((p) => p.id === s.projectId);
    const place = h("span", { text: project ? [project.name, tail(project.rootPath)].filter(Boolean).join(" · ") : T("unfiled"), title: project?.rootPath || "" });
    const meta = [
      place,
      `${when(s.createdAt)} ${T("to")} ${when(s.updatedAt)}`,
      T("turns", s.turns.filter((t) => t.status !== "merged").length),
      s.tokens.total ? `${fmt(s.tokens.total)} ${T("tokens")}` : "",
      s.archived ? T("archived") : "",
      s.external ? T("fromIM", s.external.provider) : "",
      s.fork ? (s.fork.parent ? T("forkedFrom") : T("hasForks", s.fork.children.length)) : "",
    ].filter(Boolean);
    const models = [...new Set(s.turns.map((t) => t.model).filter(Boolean))].slice(0, 3).join(", ");
    const head = h(
      "header",
      { class: "conv-head" },
      h(
        "div",
        { class: "conv-top" },
        h("h2", { class: "conv-title", text: s.title || T("untitled"), title: s.title }),
        h(
          "div",
          { class: "tools" },
          h("button", { type: "button", dataset: { act: "export", format: "md" }, title: T("tooltipFolder", S.status?.exportDir || ""), text: T("exportMd") }),
          h("button", { type: "button", dataset: { act: "export", format: "json" }, title: T("tooltipFolder", S.status?.exportDir || ""), text: T("exportJson") }),
        ),
      ),
      h(
        "div",
        { class: "conv-meta" },
        place,
        ...meta.slice(1).flatMap((m) => [h("span", { class: "dot", text: "·" }), h("span", { text: m })]),
        models ? h("span", { class: "model", text: models }) : null,
      ),
    );
    return [
      h(
        "section",
        { class: "conv" },
        head,
        S.done
          ? null
          : h("div", { class: "edge" }, h("button", { type: "button", dataset: { act: "older" }, disabled: S.loading, text: S.loading ? T("loading") : T("loadOlder") })),
        h("ol", { class: "msgs" }, ...S.items.map(row).filter(Boolean)),
        S.toEnd ? null : h("div", { class: "edge" }, h("button", { type: "button", dataset: { act: "latest" }, text: T("toLatest") })),
      ),
    ];
  }

  // Why nothing is coming, and what there is to do: the service away (being
  // asked again, or given up on), or there with another token than the
  // page's (the page loads again, and carries it).
  const notice = (text, label) =>
    h("div", { class: "banner" }, h("span", { text }), h("button", { type: "button", dataset: { act: "again" }, text: label }));
  const banner = () => (S.tokenLost ? notice(T("tokenLost"), T("reload")) : S.gaveUp ? notice(T("offlineGone"), T("retry")) : h("div", { class: "banner", text: T("offline") }));

  function paintMain(opts = {}) {
    document.title = T("title");
    $("#brand").textContent = T("title");
    $("#q").placeholder = T("searchPlaceholder");
    const view = [];
    if (S.offline || S.tokenLost) view.push(banner());
    if (!S.status) view.push(h("div", { class: "blank small", text: T("loading") }));
    else if (!S.status.acked) view.push(confirmView());
    else if (!S.status.sources.length) view.push(blank(T("noSource"), T("noSourceHint")));
    else if (S.query) view.push(searchView());
    else if (S.session) view.push(...sessionView());
    else view.push(blank(T("pick"), T("pickHint")));

    const before = main.scrollHeight;
    const top = main.scrollTop;
    main.replaceChildren(...view);
    if (opts.scroll === "end") main.scrollTop = main.scrollHeight;
    else if (opts.scroll === "keep") main.scrollTop = top + (main.scrollHeight - before);
    else if (opts.scroll !== "focus") main.scrollTop = 0;
    if (S.focusSeq) {
      const seq = S.focusSeq;
      S.focusSeq = 0;
      const li = main.querySelector(`li[data-seq="${seq}"]`);
      if (li) {
        li.classList.add("focus");
        li.scrollIntoView({ block: "center" });
      } else main.scrollTop = main.scrollHeight;
    }
  }

  // ---- events -------------------------------------------------------------------------

  let searchTimer = 0;
  $("#q").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void runSearch(), 250);
  });
  $("#q").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      clearTimeout(searchTimer);
      void runSearch();
    } else if (e.key === "Escape") {
      $("#q").value = "";
      void runSearch();
    }
  });

  side.addEventListener("click", (e) => {
    const b = e.target.closest("[data-source], [data-project], [data-session]");
    if (!b) return;
    if (b.dataset.source) return void selectSource(b.dataset.source);
    if (b.dataset.project) {
      const key = b.dataset.project;
      if (S.closed.has(key)) S.closed.delete(key);
      else S.closed.add(key);
      paintSide();
      return;
    }
    if (b.dataset.session) return void openSession(b.dataset.session);
  });

  main.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act], [data-open]");
    if (!b || b.disabled) return;
    if (b.dataset.open) return void openSession(b.dataset.open, Number(b.dataset.seq) || 0);
    switch (b.dataset.act) {
      case "ack":
        return void call("/api/ack", {})
          .then(() => {
            S.status.acked = true;
            return load();
          })
          .then(() => paint())
          .catch(fail);
      case "older":
        return void loadOlder();
      case "latest":
        return void openSession(S.session.id);
      case "expand":
        return void expand(b.closest("li"), b.dataset.entry);
      case "export":
        return void saveToFolder(b.dataset.format);
      case "again":
        if (S.tokenLost) return void location.reload();
        S.gaveUp = false;
        paintMain({ scroll: "keep" });
        return void reconnect();
    }
  });

  // Scrolled up to the top of a session that goes further back: what came
  // before is asked for, and the reader stays where they are.
  let atTop = false;
  main.addEventListener(
    "scroll",
    () => {
      const near = main.scrollTop < 160;
      if (near && !atTop) void loadOlder();
      atTop = near;
    },
    { passive: true },
  );

  // toggle doesn't bubble: taken on the way down, so a fold the reader opened
  // is still open after the list is drawn again.
  main.addEventListener(
    "toggle",
    (e) => {
      const id = e.target?.dataset?.fold;
      if (!id) return;
      if (e.target.open) S.opened.add(id);
      else S.opened.delete(id);
    },
    true,
  );

  // Magpie's window tells its frames when its look changes and whether they
  // are on show (pluginpages.js). The messages reach this page too, which
  // took the frame over from the page Magpie loaded: only a parent's are
  // heeded, and in them only that.
  addEventListener("message", (e) => {
    if (e.source !== parent || !e.data || e.data.magpie !== 1) return;
    const d = e.data.data;
    if (e.data.event === "theme" && d && typeof d === "object") {
      if (applyTheme({ dark: d.dark, lang: d.lang, wall: d.wall, tokens: d.tokens })) paint({ scroll: "keep" });
    } else if (e.data.event === "visibility" && d && typeof d === "object") {
      S.shown = d.visible !== false;
      if (S.shown) void poll();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void poll();
  });
  setInterval(() => void poll(), POLL_MS);

  paint();
  load()
    .then(() => paint())
    .catch(fail);
})();

// The page Magpie shows for the plugin, and all it does: it hands its frame
// over to the plugin's local service.
//
// This page runs in a frame that may make no request of its own (its policy
// is connect-src 'none'), so it can't ask the service whether it is there.
// What it may do is go elsewhere. It goes at once: Magpie has the plugin's
// host up before it serves this page, and the service listens from the
// moment the host loads it. Should the service not be there — its port held
// by another program — WebKit leaves this page where it is, and after a few
// seconds it says so; Chromium puts its own connection error in the frame.
//
// The service gets the window's look in the address it is sent to: its theme,
// its language and its colour tokens, so its page wears them.
(async () => {
  const zh = (lang) => String(lang || navigator.language || "").toLowerCase().startsWith("zh");
  const DEFAULT_PORT = 3493;
  const GIVE_UP_MS = 6000;

  const words = (isZh) =>
    isZh
      ? {
          title: "AutoClaw 会话",
          connecting: "正在连接本地服务…",
          stopped: "本地服务没有启动。请在 Magpie 的插件页确认它是开着的，并查看端口是否被别的程序占用。",
          port: "插件选项里的服务端口无效。",
          remote: "请更新 Magpie，才能从远程浏览器打开这个服务。",
          retry: "重新连接",
        }
      : {
          title: "AutoClaw Sessions",
          connecting: "Connecting to the local service…",
          stopped:
            "The local service did not start. Check that the plugin is on in Magpie's Plugins page, and that its port is free.",
          port: "Invalid service port in the plugin's options.",
          remote: "Update Magpie to open this service from a remote browser.",
          retry: "Reconnect",
        };

  const message = document.getElementById("message");
  const retry = document.getElementById("retry");
  retry.addEventListener("click", () => location.reload());
  let text = words(zh());
  const say = (key) => {
    document.title = text.title;
    document.getElementById("title").textContent = text.title;
    retry.textContent = text.retry;
    message.textContent = text[key];
  };
  say("connecting");

  try {
    const theme = await magpie.ready;
    text = words(zh(theme.lang));
    say("connecting");
    const options = await magpie.options.get();
    const port = Number(options?.port ?? DEFAULT_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("port");
    // This computer's window: wails://localhost on macOS and Linux,
    // http://wails.localhost on Windows (Wails v3, WebView2).
    const host = location.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    const local =
      host === "" || host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127\./.test(host);
    // a browser opened through magpie web reaches the service through Magpie
    const service = magpie.service || (local ? `http://127.0.0.1:${port}/` : "");
    if (!service) throw new Error("remote");
    const url = new URL(service);
    url.searchParams.set("theme", theme.dark ? "dark" : "light");
    url.searchParams.set("lang", zh(theme.lang) ? "zh" : "en");
    if (theme.wall) url.searchParams.set("wall", "1"); // a picture behind the window's pages
    const tokens = {};
    for (const [k, v] of Object.entries(theme.tokens || {})) {
      if (/^[\x20-\x7e]{1,160}$/.test(String(v))) tokens[k] = String(v);
    }
    if (Object.keys(tokens).length) url.searchParams.set("tokens", btoa(JSON.stringify(tokens)));
    // still this page after that long: the frame was not let go, and the
    // service is away
    setTimeout(() => {
      say("stopped");
      retry.hidden = false;
    }, GIVE_UP_MS);
    location.replace(url.href);
  } catch (e) {
    say(text[e?.message] ? e.message : "stopped");
    retry.hidden = false;
  }
})();

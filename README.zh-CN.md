# AutoClaw 会话 · magpie-autoclaw-sessions

[English](README.md) | 中文

在 magpie 窗口里查看、搜索和导出这台电脑上 AutoClaw 的会话记录。只读：不改、不删 AutoClaw 的任何东西。

- **左侧**按 AutoClaw 的账号（国内版 / 海外版）和项目列出会话，按最近更新排序，带归档、进行中、轮数等标记。
- **右侧**按 magpie 读取会话的格式显示对话：`[n] 用户`、`[n] 调用了什么工具`、`[n] 工具返回`、`[n] 回答`；思考过程和工具入参可折叠。
- **搜索**会话内容：三个字以上走 AutoClaw 自己的全文索引，更短的逐条扫描；点结果跳到对应那一条。
- **进行中的会话**每几秒看一眼有没有新消息（只比一个摘要值，有变化才重读）。
- **导出**：保存为 Markdown（与 magpie `read_session` 同一格式）或 JSON（每个条目原样保留）。

## 安装

需要 magpie 0.1.3681 或更新。**目前只在 Windows 上测试过**（在 magpie 0.1.5829 / Windows 上开发并验证；macOS / Linux 未测试）。装到别的电脑上的完整步骤见 [安装说明.md](安装说明.md)，一句话：把文件夹拷过去，不用装 Node、Bun 或任何依赖。

```
magpie plugin add <这个文件夹的路径>
```

装好后默认是开着的，侧边栏“插件”组里多一项“AutoClaw 会话”。第一次打开要先点“开始浏览”确认，之后才会读会话内容（确认之前只数一数有几个会话）。

## 选项

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `port` | `3493` | 本地服务监听的端口，只听 127.0.0.1 |
| `exportDir` | 空 | 导出文件夹的绝对路径；留空是 `Documents\AutoClaw Exports` |

查看与设置：`magpie plugin options <插件路径>`。设置时 JSON 的写法随终端不同，路径值用正斜杠，可用的写法见[安装说明.md](安装说明.md)；`magpie plugin options <插件路径> off` 恢复默认。

## 它怎么工作

magpie 的插件页跑在一个 `sandbox="allow-scripts"` 的框架里，自己发不了请求，所以分成两半：

1. **带路页**（`page/`）：magpie 显示的那一页。它只做一件事——等 magpie 把插件宿主拉起来，就把框架交给本地服务。窗口的主题、语言和配色随地址带过去，之后窗口改了主题或语言，这一页也跟着变。
2. **本地服务**（`lib/service.mjs`）：由 magpie 的插件宿主在加载插件时启动（`index.mjs` 的 `server()`），随宿主一起结束。界面和界面要的数据都由它提供；每次请求现开现关 AutoClaw 的数据库。

服务只应答自己的 Host，界面只给导航请求，`/api/*` 都要带令牌（令牌在界面页里，离开这台机器的请求拿不到）。同一个安装只跑一个服务：后来的宿主等前一个让出端口；令牌跨宿主保留，所以已经打开的页面在宿主重启后自己重连。

## 为什么是“保存”而不是“下载”

magpie 的页面框架不允许下载：实测在沙箱框架里点下载，请求到了服务，浏览器却不落盘（Edge 158，与 magpie 用的 WebView2 同一版本）。所以导出由服务直接写进导出文件夹（按项目名分目录），提示里可以“打开文件夹”。

## 隐私

- AutoClaw 的数据库以只读方式打开（`%APPDATA%\AutoClaw-official\accounts\<账号>\runtime\runtime.sqlite`，海外版同理），一个请求一次，读完即关，不妨碍 AutoClaw 写入。
- 只读这张库。`.enc` 结尾的凭据文件、模型连接配置一概不碰。
- 会话内容只在本机的 127.0.0.1 上流动，不发往任何网络地址；magpie 的日志里只有“导出过一次（多少字节）”这样的记录，不含内容。
- 导出出来的文件是明文，留意它放在哪里。

## 局限

- AutoClaw 没有公开这份库的文档。读取逻辑是照 AutoClaw 2.7（`user_version` 89）的结构写的，AutoClaw 升级后若表结构变了，页面会提示“无法读取”而不是出错。可以用 `bun run test/live-check.mjs` 对真实库做一次只读体检。
- 界面和 Markdown 里工具返回会截断（600 / 8000 字符，可点“展开全部”）；JSON 是全的。
- 回答（`answer`）在库里会把同一轮最后一条助手消息原样重复一遍，这里只显示一次。
- 从别的电脑通过 `magpie web` 打开，需要支持转发插件服务的 magpie 版本；macOS / Linux 没有测过。

## 开发

```
bun test                      # 单元测试：造一个 AutoClaw 结构的库来读
bun run test/serve.mjs        # 不经 magpie，单独起服务看页面（PORT / CONFIG_DIR 可设）
bun run test/live-check.mjs   # 对真实库做只读体检；只打印数量、结构与耗时，不含会话正文（账号 hash 打码）
bun run test/make-store.mjs   # 造一个只有假数据的库来试页面；<库文件> append 加一轮，start 开一轮不结束
```

- **按路径安装时，magpie 会盯着这个文件夹**：任何文件一变就重启插件宿主，而宿主是所有插件共用的。大改之前先 `magpie plugin off <路径>`，改完再打开。
- **运行时不要往插件目录里写文件**，否则宿主会无限重启（服务的东西都放在 magpie 配置目录的 `autoclaw-sessions/` 下）。
- 导出是一页一页读、边读边写的：宿主只有一个线程，不能让一个长会话把别的插件堵住。

```
index.mjs          插件入口：server() 起服务
lib/locate.mjs     找 AutoClaw 的库
lib/reader.mjs     读库（只读），每次请求开一次关一次
lib/render.mjs     Markdown / JSON 导出
lib/service.mjs    本地服务：令牌、校验、单实例锁、导出
page/              magpie 显示的带路页
ui/                服务提供的界面
test/              测试用的假库、各层测试、独立起服务的脚本
安装说明.md       给别的电脑装的步骤、选项写法、常见问题
```

# Agent Bridge

Agent Bridge lets a coding agent on your computer use your own browser: Dia, Chrome, or another browser built
on Chromium. The agent works in tabs of its own, signed in where you are, and you can pause it from the toolbar
at any moment.

It has three parts: an MCP server for the agent (any MCP client), a native messaging host the browser starts,
and a browser extension. They talk to each other on this computer only. There is no account, no server and no
telemetry.

Status: early, version 0.1.0, for macOS and Linux. It was made for Dia. The automated end-to-end tests run in
Chrome for Testing.

## How it works

```
agent ──stdio──> agent-bridge mcp ──socket──> agent-bridge host ──native messaging──> extension ──DevTools protocol──> tab
```

- The browser starts `agent-bridge host` when the extension connects to it, through native messaging.
- Each agent starts its own `agent-bridge mcp`, which finds the host through a socket in `~/.agent-bridge/run`,
  a folder only you can open.
- The extension carries out each call with `chrome.debugger`, in tabs that belong to the agent's session. A
  session's tabs are kept together in a tab group named after the agent.

[docs/architecture.md](docs/architecture.md) has the details.

## Install

Agent Bridge is not published yet: build it from this repository. You need Node 22.18 or later.

```sh
git clone <this repository> agent-bridge
cd agent-bridge
npm ci
npm run build
node packages/bridge/dist/agent-bridge.mjs install
```

`install` copies the program and the extension into `~/.agent-bridge`, and writes a native messaging host file
for each supported browser it finds. Name one with `--browser dia`. Dia reads host files from Chrome's folder, so
that is where its file goes. Then:

1. **Load the extension.** Open `dia://extensions` (`chrome://extensions` in Chrome), turn on Developer mode,
   choose Load unpacked and pick `~/.agent-bridge/extension`. In the macOS file dialog, Cmd+Shift+G lets you
   type the path.
2. **Give your agent the MCP server.** For example:

   ```sh
   claude mcp add --scope user agent-bridge -- ~/.agent-bridge/bin/agent-bridge mcp
   codex mcp add agent-bridge -- ~/.agent-bridge/bin/agent-bridge mcp
   ```

   Any other MCP client can run `~/.agent-bridge/bin/agent-bridge mcp` as a stdio server.

3. **Check the whole chain** with `~/.agent-bridge/bin/agent-bridge doctor`. It checks each link from the
   agent to the browser and says what to do about any that is missing.

The extension has a fixed ID, `idinaedajjfceejpaoilhekhgidemhlf`, wherever it is loaded from, and the host
files allow that extension only.

To update, pull, build and run `install` again, then reload the extension on the extensions page.

## Using it

Ask your agent to do something in the browser. It lists its tabs first, opens one of its own, and works there
with screenshots, clicks and typing, or by reading the page and setting fields by reference.

- **Its own tabs.** An agent uses only the tabs in its group. Drag a tab into the group to hand it over, and
  out again to take it back. In a browser without tab groups, the agent keeps its tabs by their IDs.
- **Behind your tab.** An agent's tabs open in the background, and it never brings them to the front, so you
  can go on with your own tab while it works.
- **The debugging bar.** While an agent works in a tab, the browser shows that Agent Bridge started debugging
  it. That is the browser's own notice for extensions that use `chrome.debugger`.
- **The popup.** The toolbar button shows whether the program is connected and which agents are using the
  browser.
  - **Pause agents** refuses every agent's calls and lets go of their tabs at once. Agents are told to wait.
    It stays paused, across restarts, until you resume. Cancelling the browser's debugging bar pauses too.
  - **Stop** refuses one agent's calls and lets go of its tabs. **Allow** undoes it.
  - An agent's name brings its tab to the front.
- **The badge** shows how many agents are connected, `OFF` while agents are paused, and `!` when the program
  is missing.

When more than one browser is connected, an agent uses the one that connected last, unless
`AGENT_BRIDGE_BROWSER` (or `agent-bridge mcp --browser <name>`) names another.

## Tools

| Tool              | What it does                                                                 |
| ----------------- | ---------------------------------------------------------------------------- |
| `tabs_context`    | Lists the session's tabs and the connected browser; can open the first tab   |
| `tabs_create`     | Opens a tab in the session's group                                           |
| `tabs_close`      | Closes one of the session's tabs                                             |
| `navigate`        | Goes to an address, back, forward or reload, and waits for the page          |
| `computer`        | Screenshots, zoom, clicks, drags, hover, scrolling, typing, keys and waiting |
| `read_page`       | The page's accessibility tree, with references to its elements               |
| `find`            | Elements that match a description, with references and positions             |
| `form_input`      | Sets a text field, checkbox, radio button or select by reference             |
| `get_page_text`   | The page's readable text                                                     |
| `javascript`      | Runs JavaScript in the page and returns the result                           |
| `read_console`    | Console messages and uncaught errors                                         |
| `read_network`    | Network requests, with status and failures                                   |
| `handle_dialog`   | Accepts or dismisses an alert, confirm or prompt                             |
| `upload_file`     | Puts files into a file input                                                 |
| `resize_viewport` | Lays the page out at another size, without touching the window               |
| `batch`           | Runs several of these in order in one call, and stops at the first failure   |

[docs/tools.md](docs/tools.md) describes each tool and its parameters.

## Safety

- **The agent acts as you.** It uses your browser profile, signed in where you are. Its instructions tell it
  to ask before buying, sending, posting, deleting or changing settings, and never to type passwords or codes.
  Those are instructions, not locks: watch what it does, and pause it when in doubt.
- **Pages can try to mislead agents.** Text on a page can be written to look like instructions. The agent is
  told that page text is data, but no rule makes that certain. Give agents tasks on sites you trust.
- **Uploads are limited.** `upload_file` refuses files that look like credentials or keys (`.env`, `id_rsa`,
  `*.pem`, anything under `~/.ssh` and the like), files with more than one name on disk, and more than 10 MB in
  total (`AGENT_BRIDGE_UPLOAD_LIMIT_MB` changes that).
- **What leaves your computer** is what the agent's own client sends to its model: the screenshots and page
  text it reads. Agent Bridge itself sends nothing anywhere.

[SECURITY.md](SECURITY.md) has the threat model and how to report a problem.

## Commands

```
agent-bridge install [--browser <id>]... [--manifest-dir <dir>]... [--dry-run]
agent-bridge uninstall [--manifest-dir <dir>]...
agent-bridge doctor             checks each link from agent to browser
agent-bridge status [--json]    connected browsers and their agent sessions
agent-bridge mcp [--browser <name>]
agent-bridge host               the native host, for the browser to start
```

Browsers: `dia`, `chrome`, `chrome-beta`, `chrome-canary`, `chromium`, `arc`, `brave`, `edge`, `vivaldi`,
`opera`.

Settings, in the environment:

| Variable                       | Meaning                                              |
| ------------------------------ | ---------------------------------------------------- |
| `AGENT_BRIDGE_HOME`            | Where everything is kept. Default `~/.agent-bridge`  |
| `AGENT_BRIDGE_BROWSER`         | The browser an agent uses when several are connected |
| `AGENT_BRIDGE_UPLOAD_LIMIT_MB` | The most `upload_file` sends in one call. Default 10 |

## Troubleshooting

- Start with `~/.agent-bridge/bin/agent-bridge doctor`.
- The popup says the program is not installed: run `install` again, then choose Try again in the popup.
- The agent says no browser is connected: open the browser, and check that the extension is on.
- The host writes its log to `~/.agent-bridge/logs/host.log`.

## Uninstall

`~/.agent-bridge/bin/agent-bridge uninstall` removes the host files and the installed program, and keeps the
logs. Then remove the extension on the extensions page, and the MCP server from your agent (for example
`claude mcp remove agent-bridge`).

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to build, test and send changes.

## Licence

Apache License 2.0. See [LICENSE](LICENSE).

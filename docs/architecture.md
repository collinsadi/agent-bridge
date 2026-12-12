# Architecture

Agent Bridge connects an agent's MCP client to a browser the person already uses. One program plays two roles,
and an extension does the work in the browser.

```
 agent ──stdio──> agent-bridge mcp ──┐                  each agent starts its own
                                     │ Unix socket
 agent ──stdio──> agent-bridge mcp ──┤
                                     ▼
                             agent-bridge host          the browser starts it
                                     │
                                     │ native messaging
                                     ▼
                        extension (service worker)      in the browser
                                     │
                                     │ chrome.debugger: the DevTools protocol
                                     ▼
                            the session's tabs
```

## The parts

### Protocol (`packages/protocol`)

Message types and framing shared by the rest, with no runtime dependencies.

- Between the host and the extension, native messaging: each message is JSON with a 4-byte length in front.
  Chrome takes at most 1 MB from a host and sends up to 64 MiB to one.
- Between the MCP servers and the host, the socket carries one JSON message per line.
- Both ends check `PROTOCOL_VERSION` when they say hello, and refuse a peer that speaks another.

### The host (`agent-bridge host`)

The browser starts the host when the extension calls `chrome.runtime.connectNative('agent_bridge.browser')`.
The browser finds it through a host file, `agent_bridge.browser.json`, in its `NativeMessagingHosts` folder,
which names the launcher and allows only the extension's fixed ID.

When the extension says hello, the host:

1. learns which browser started it, from its parent process (`Dia`, `Google Chrome`),
2. listens on `~/.agent-bridge/run/<pid>.sock`, readable only by the person (the folder is `0700`, the socket
   `0600`),
3. writes `~/.agent-bridge/run/<pid>.json`, a record of the browser, the versions and the socket, for agents to
   find.

From then on it relays. Each MCP server that connects gets a session: the host tells the extension
(`session.open`), passes calls on with an ID of its own, and passes the results back. When an MCP server goes,
the host closes its session. A client can also connect only to watch, as `agent-bridge status` does, without
opening a session. When the browser closes the connection, the host removes its socket and record and exits.

Every `connectNative` starts a new host, so each browser has its own. The host logs to
`~/.agent-bridge/logs/host.log`.

### The MCP server (`agent-bridge mcp`)

Each agent starts its own, as a stdio MCP server. It registers the tools with their schemas and instructions
for the agent, and on the first call it looks for a host: the newest record in `~/.agent-bridge/run`, or the
browser `AGENT_BRIDGE_BROWSER` names. If its host goes away, it finds the next one on the following call.

Before a call leaves, the server checks what only this computer can check: the files of `upload_file`, against
the credential rules and the size limit, and every step of a `batch` against its tool's schema. Each tool has
a time limit, after which the agent gets an error rather than waiting forever.

### The extension (`packages/extension`)

A Manifest V3 extension whose service worker holds the parts below. It asks for `debugger`, `nativeMessaging`,
`tabs`, `tabGroups`, `storage` and `alarms`, and has no content scripts and no host permissions.

- **Link.** The connection to the host. It says hello with the extension's version and whether agents are
  paused, waits for the welcome, and retries after 1, 2, 5, 10 and then every 30 seconds when the host is
  missing or gone. An alarm every 30 seconds wakes the worker to try again, should the browser have stopped it.
  While the port is open, it keeps the worker alive.
- **Sessions.** One per agent. A session owns the tabs it opened and the tabs in its group, which is named
  after the agent's MCP client. Ownership is kept in `chrome.storage.session` by client name and process, so an
  agent that reconnects finds its tabs again.
- **Debugger.** The extension attaches `chrome.debugger` (DevTools protocol 1.3) to a tab when `tabs_create`
  opens it at an address, or the first time a call needs the page. It lets go when the session ends, the person
  pauses agents or stops the session, or the tab closes. On attaching it turns on page events, network events
  with small buffers, and focus emulation. A page then behaves as if its window had focus, and the browser
  draws the tab though it is behind the person's.
- **Pages.** What the extension keeps about each attached tab: how the latest screenshot maps to the page, an
  open dialog, its isolated world, element references, and the console and network entries it has collected.
- **Tools.** One handler per tool. Calls in one tab run one at a time, so two calls never mix their input.
- **Popup.** The person's view and controls: the connection, the agents, pause and resume, stop and allow.

## A call, step by step

1. The agent calls `computer` with `left_click` at `[512,388]` in tab 1234.
2. The MCP server checks the arguments against the schema and sends the call to the host.
3. The host passes it to the extension with the session's ID.
4. The extension refuses it if agents are paused or the session is stopped. It checks that tab 1234 exists,
   belongs to the session, and shows a page an extension may use.
5. It waits for the tab's earlier calls and attaches the debugger if it has not yet. It leaves the tab where it
   is, behind the person's own.
6. It maps the point from screenshot pixels to CSS pixels, moves the mouse there, and presses and releases the
   button with `Input.dispatchMouseEvent`. A dialog opening at any point ends the wait.
7. It notes the element under the point, waits briefly for a navigation to settle if the click started one,
   and returns a result such as `Clicked at [512,388] on button "Continue".`
8. The result goes back through the host to the MCP server, and to the agent.

## Seeing and pointing

`Page.captureScreenshot` takes a JPEG of what the tab shows. The extension scales it to at most 1568 pixels on
the long edge and about 1.15 million pixels in all, with an `OffscreenCanvas`, and keeps the geometry: the
image's size, and the page's size in CSS pixels, read from the extension's isolated world. Coordinates the agent
sends are in the image's pixels, and the extension maps them to CSS pixels with that geometry. If the page has
changed size since, because the window was resized or the page zoomed, the extension refuses the coordinates
and asks for a new screenshot instead of guessing.

## Reading and referring

`read_page` and `find` read `Accessibility.getFullAXTree` for the main frame. The extension turns the tree
into an outline, skipping nodes that only hold structure, and gives each element a reference such as `e12`,
from a table of the page's DOM node IDs. Clicking or setting a field by reference finds the node again with
`DOM.scrollIntoViewIfNeeded` and `DOM.getContentQuads`, or calls a function on it in the isolated world.

The table is cleared when the main frame navigates. The numbering carries on, so a reference from the page
before never names an element of the page after.

## Running code

The extension's own reads, such as the viewport's size and the page text, run in an isolated world of its own,
which page scripts cannot see or change. The `javascript` tool runs in the page's own world, as the page's code
does, with `Runtime.evaluate` in REPL mode, so `await` works at the top level and declarations can be repeated.

## Dialogs

An alert, confirm or prompt stops the page until it is answered. The extension hears of it through
`Page.javascriptDialogOpening`, and races every input event and evaluation against it, so a call that opens a
dialog returns and says so instead of hanging. Other calls in that tab are refused until `handle_dialog`
answers it; `handle_dialog` does not wait behind them.

## Pausing and stopping

Pausing is stored in `chrome.storage.local`, so it lasts until the person resumes. The extension tells the host,
which tells every MCP server, and lets go of every tab. Each call checks before it starts, and a batch checks
again between steps. When the person cancels the browser's debugging bar, the browser detaches the extension
from every tab, and the extension takes that as a pause.

Stopping a session refuses its calls and lets go of its tabs; allowing it again undoes that. A stopped session
ends when its agent goes.

## Files on disk

```
~/.agent-bridge/
  bin/agent-bridge        launcher for the command line
  bin/agent-bridge-host   launcher named in the host files
  lib/agent-bridge.mjs    the program, one bundled file
  extension/              the extension, for Load unpacked
  run/<pid>.sock, .json   one socket and one record per running host
  logs/host.log
```

The host files go in each browser's `NativeMessagingHosts` folder: on macOS under
`~/Library/Application Support/<browser>/`, such as `Google/Chrome/` or `BraveSoftware/Brave-Browser/`, and on Linux
under `~/.config/<browser>/`. Dia is the exception: it keeps its profiles in `Dia/User Data/` but reads host files
only from Chrome's folders, so its file goes in `Google/Chrome/NativeMessagingHosts/`.

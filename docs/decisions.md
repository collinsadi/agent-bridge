# Decisions

The choices that shape Agent Bridge, and why each was made. Each one says what was chosen, what else was
possible, and what follows from it.

## An extension and native messaging, not a debugging port

A browser started with `--remote-debugging-port` lets any program on the computer drive every tab, with no
sign in the browser that it is happening, and Dia's switch for remote debugging is off. An extension with the
`debugger` permission reaches the same DevTools protocol through `chrome.debugger`, one tab at a time, and the
browser shows its own bar while it does. Native messaging lets only the browser start the program, and only for
the extension the host file names.

So the person installs an extension and a program, once. In return there is no port to open and no flag to
start the browser with, and the browser stays the person's own.

## One program in two roles, meeting on a socket

The browser starts the native host, and each agent starts its MCP server; neither can start the other. The host
listens on a Unix socket in a folder only the person can open, and every MCP server connects to it. Several
agents can then share one browser, each in a session of its own, and the browser keeps a single connection.

Both roles live in one bundled file, so an install has one program to copy and one version to match.

## A session is a tab group

Each agent works only in its own tabs, which the browser shows together in a group named after the agent. The
person can see what each agent has open, and can hand a tab over, or take one back, by dragging it into or out
of the group. An agent never sees the person's other tabs, so it can neither read them nor act in them.

Ownership is remembered for the browser's lifetime by client name and process, so an agent that reconnects
finds its tabs again. In a browser without tab groups, a session keeps its tabs by ID alone.

## Navigation through the DevTools protocol, not the tabs API

A page loaded with `chrome.tabs.update` counts as a navigation the page started itself, without a person's
gesture. Chrome marks the entry before it as one that Back skips, and going back then fails with "Cannot find a
next page in history". `Page.navigate` with the `typed` transition makes entries the way the address bar does,
and `back` and `forward` move through `Page.getNavigationHistory` entries. The tabs API is used only for a tab
showing one of the browser's own pages, such as its new tab page, which the debugger cannot attach to.

## Agents work behind the person's tab

An agent's tabs open in the background, and no tool brings them to the front, so the person can go on with
their own tab while an agent works. Bringing the agent's tab to the front before each action, as Agent Bridge
did at first, took the window from the person at every click.

The DevTools protocol does not need the tab in front: a screenshot of a tab behind others comes out current,
and mouse and keyboard events reach its page. But the browser does not draw a tab it is not showing. Such a page
gets no animation frames, and its first input can take seconds. Focus emulation, which the extension turns on
when it attaches to a tab, also has the browser draw the tab as if it were shown, without showing it.
`tabs_create` attaches as soon as the tab opens, so its page loads drawn. A DevTools screencast, the other
candidate, left a tab behind others undrawn in Chrome 153.

The popup's list of agents takes the person to an agent's tab when they want to watch.

## Screenshots small enough to think about

Screenshots are JPEG, at most 1568 pixels on the long edge and about 1.15 million pixels, sizes models read
well. Coordinates are in the screenshot's own pixels, so an agent never has to know the display's scale, and
the image stays well under the 1 MB that a host may send the browser in one message. Coordinates from a
screenshot of another size are refused rather than guessed at.

## References from the accessibility tree

Elements are named by references the extension keeps, mapped to the DevTools protocol's node IDs for the
current document. Nothing is written into the page to mark them, so the page cannot see them or change them.
The tree gives roles and names the way assistive technology reads them, which is short and says what each
element is for. References end when the page navigates, and their numbering carries on, so an old one is
refused instead of naming something else.

## Reading from an isolated world

The extension's own reads run in a JavaScript world of its own. A page that changes built-in functions, or
watches for scripts that read it, does not affect them or see them. The `javascript` tool alone runs in the
page's world, because that is where the page's own state lives.

## Quiet until asked

Turning on the console domain (`Runtime.enable`) can be noticed by some sites that check for automation, so the
console is collected only from the first `read_console` call on a tab. Network events are on from the first
call that needs the page, with small buffers and no bodies, so `read_network` can say what loaded. Focus is
emulated, so pages behave as if their window had focus while the person uses another app.

## A dialog never hangs a call

Every input event and evaluation is raced against the page opening an alert, confirm or prompt. The call
returns and says what opened, and the page waits for `handle_dialog`. Without this, a click that opens
`confirm()` would wait until it timed out.

## The person can always stop it

Pausing is the person's, from the popup or by cancelling the browser's debugging bar. It is stored, so it
survives restarts; it is checked before every call and between the steps of a batch; and it lets go of every tab
at once. Each refused call tells the agent why, and to wait. Stopping a session does the same for one agent,
until the person allows it again or the agent goes.

## Files are checked before they leave

`upload_file` gives the page files from the disk, so the MCP server checks every path before the browser sees
it: it refuses files that look like credentials or keys, files under folders that hold them, hard links, and
more than a set total size. The check happens on the agent's side, where the files are, rather than in the
browser.

## A fixed extension ID

The manifest carries a public key, so the extension has the same ID however and wherever it is loaded. The host
files can then allow exactly that extension, and no other extension can start the program.

## Dia's host file goes in Chrome's folder

Dia 1.61 keeps its profiles in `~/Library/Application Support/Dia/User Data`, but it reads native messaging host
files only from Chrome's folders, not from its own. The hosts it starts for other extensions have their files only
there. A host file in Chrome's user folder was found at Dia's next try, while copies in `Dia/User Data/`, `Dia/` and
Chromium's folder were never opened. So `install --browser dia` writes to
`~/Library/Application Support/Google/Chrome/NativeMessagingHosts/`. Chrome sees the file too, but it allows only
this extension, so it changes nothing in Chrome unless the extension is loaded there as well.

## Few dependencies

The extension has no runtime dependencies. The program depends on the MCP SDK and zod, and bundles them, with
what they use, into one file, with their licences in `THIRD-PARTY-NOTICES.txt` beside it.

## macOS and Linux first

Native messaging hosts are found through files on macOS and Linux, and through the registry on Windows.
Windows can come later, with registry entries in `install`.

## Written from public documentation

The code is written from the Chrome extension API reference, the DevTools protocol and the MCP specification.
Tool names and shapes follow conventions agents already know from browser tools, so an agent needs no new
habits, but no code or text is taken from other browser extensions for agents.

## Apache License 2.0

A permissive licence with an explicit patent grant, so anyone can use, change and ship Agent Bridge.

# Contributing

Thank you for helping. This page explains how the repository is laid out, how to build and test it, and what a
change should look like.

## Setting up

You need Node 22.18 or later; the repository pins 24 in `.node-version`.

```sh
npm ci
npm run check
```

`npm run check` runs everything a change must pass: types, lint, formatting, unit tests and the build.

## Layout

```
packages/protocol/   message types, native framing, line framing. No runtime dependencies.
packages/bridge/     the command line: host, mcp, install, uninstall, doctor, status
packages/extension/  the MV3 extension: service worker, tools, popup, icons
scripts/             the build, type check and icon drawing
tests/e2e/           end-to-end tests in Chrome for Testing
docs/                architecture, tools reference and decisions
```

## Commands

| Command          | What it does                                                                          |
| ---------------- | ------------------------------------------------------------------------------------- |
| `npm run check`  | Types, lint, formatting, unit tests, build                                            |
| `npm run build`  | The extension into `packages/extension/dist`, the program into `packages/bridge/dist` |
| `npm test`       | Unit tests                                                                            |
| `npm run e2e`    | Builds, then runs the end-to-end tests in Chrome for Testing                          |
| `npm run format` | Formats everything with Prettier                                                      |
| `npm run icons`  | Redraws the extension's icons                                                         |

## Trying a change in a browser

`npm run build`, then `node packages/bridge/dist/agent-bridge.mjs install`, replaces the installed copy in
`~/.agent-bridge` with your build; reload the extension on the extensions page to pick it up.

To keep your everyday setup apart, give the build a home and a browser profile of its own, as the end-to-end
tests do:

```sh
npm run build
AGENT_BRIDGE_HOME=/tmp/ab-dev node packages/bridge/dist/agent-bridge.mjs install --manifest-dir /tmp/ab-dev-profile/NativeMessagingHosts
"$AGENT_BRIDGE_CHROME" --user-data-dir=/tmp/ab-dev-profile --load-extension=/tmp/ab-dev/extension
```

Here `AGENT_BRIDGE_CHROME` is Chrome for Testing or Chromium: branded Chrome no longer loads extensions from the
command line. A browser started with `--user-data-dir` looks for host files in that folder, so this install
touches nothing else. Give your MCP client `/tmp/ab-dev/bin/agent-bridge mcp`, which knows its home.

## End-to-end tests

`npm run e2e` starts Chrome for Testing with the built extension, installs the program into a temporary home
and the browser's temporary profile, and drives the browser over MCP the way an agent does. It never touches
your own browsers or your own `~/.agent-bridge`.

It needs Chrome for Testing: set `AGENT_BRIDGE_CHROME` to its executable, or install one into the Playwright
cache with `npx playwright install chromium`. Without one, the end-to-end tests are skipped. Set
`AGENT_BRIDGE_E2E_HEADFUL=1` to watch them run.

## What a change looks like

- **One piece at a time.** A commit holds one change that stands on its own and passes `npm run check`.
  Generated files, such as the icons, go in a commit apart from the code that makes them.
- **One line for its message.** Say what changed, often as `Area: what it does now`, such as
  `Extension: refuse coordinates once the page changes size`. No type prefix, no full stop, no body, and no
  more than 72 characters.
- **Tests with the change.** Unit tests for logic that stands alone, and an end-to-end test for anything an
  agent would notice in a browser.
- **Results an agent can act on.** A tool's result says what happened, in a plain sentence. An error says what
  went wrong and what to do instead, such as "Take a new screenshot."
- **Nothing private in logs.** Logs record connections and sessions, never tool arguments or page content.
- **Docs that match.** A change to a tool changes `docs/tools.md` too; a unit test checks that every tool and
  parameter is described there.

## Clean-room

Write from public documentation: the Chrome extension API reference, the DevTools protocol, and the MCP
specification. Do not copy code or text from other browser extensions for agents, or from projects derived from
them.

## Licence

By contributing, you agree that your contribution is licensed under the Apache License 2.0, like the rest of the
project.

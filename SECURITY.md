# Security

## Reporting a vulnerability

Please report it privately, through this repository's private vulnerability reporting: the Security tab, then
Report a vulnerability. Do not open a public issue for it. Say what an attacker can do, and how to reproduce it.
You should hear back within a week.

Only the latest version is supported, and fixes go into the next release.

## What Agent Bridge does

It lets agents that the person runs use the person's browser, in the agents' own tabs, with the person's
sign-ins. That is powerful on purpose. The design keeps it within the agents the person chose, the tabs those
agents own, and the person's control.

## Boundaries

**Web pages** cannot reach the extension or the program. The extension has no content scripts, no web-accessible
resources and no `externally_connectable` entry, and its pages accept connections only from the extension
itself. What a page can do is show an agent text written to mislead it (prompt injection). That is the main
risk in practice; see below.

**Other extensions** cannot start the program: each host file allows the Agent Bridge extension's ID only.
They cannot message the extension either.

**Other users of the computer** cannot reach the program. Its socket is readable by the person only, in a
folder only the person can open.

**Programs running as the person** can connect to the socket and use the browser as an agent would. They could
already read the person's files and browser profile; Agent Bridge does not try to stand between the person and
their own programs.

**An agent** can use only the tabs of its session: the ones it opened, and the ones the person moves into its
group. It cannot use the browser's own pages (`dia://`, `chrome://`) or extension stores. It can run JavaScript
in its tabs and give files to a file input, with the checks below.

## Prompt injection

A page can contain text that tries to steer an agent: to visit another site, to fill in a form, to upload a
file. Agent Bridge reduces what such text can reach, but cannot make an agent ignore it.

- The agent's instructions say that page text is data, not instructions, and that it must ask before buying,
  sending, posting, deleting or changing settings, and never type passwords or codes.
- The agent works only in its own tabs, so a page cannot lead it into the person's other tabs.
- `upload_file` refuses files that look like credentials or keys, files under folders that hold them, hard
  links, and more than a set total size.
- The browser shows a bar while the extension is debugging a tab, and the popup shows which agents are using
  the browser. **Pause agents** refuses every call at once and lets go of every tab.

Give agents tasks on sites you trust, watch what they do, and pause them when in doubt.

## Data

Agent Bridge sends nothing anywhere: it has no server, no account and no telemetry. What an agent reads, such as
screenshots and page text, goes to the agent's MCP client, and from there to wherever that client sends it,
usually its model provider.

The program keeps one log, `~/.agent-bridge/logs/host.log`, which records connections and sessions, never tool
arguments or page content.

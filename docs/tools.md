# Tools

The MCP server offers these tools to an agent. Each call goes to the extension, which carries it out in a tab
of the agent's session. A tool that fails returns an error result whose text says what went wrong and, where
it can, what to do instead.

Every tool that works in a tab takes `tab_id`, a tab of the agent's session as `tabs_context` lists it. A tab
showing one of the browser's own pages (`dia://`, `chrome://`, extension stores) cannot be used; navigate it to
a website first.

Coordinates are `[x, y]` in the pixels of the latest screenshot of that tab. Screenshots are scaled to at most
1568 pixels on the long edge and about 1.15 million pixels in all, so the coordinates an agent reads off an
image are the ones it sends back. If the page changes size after a screenshot, because the window was resized or
the page zoomed, coordinates are refused until the next screenshot.

References such as `e12` name elements of a page. `read_page` and `find` hand them out, and `computer`,
`form_input`, `upload_file` and `scroll_to` take them. The same element keeps its reference until the page
navigates; after that, old references are refused and never name something else.

## tabs_context

Lists the tabs of this session, with their IDs, titles and addresses, and says which browser is connected and
on which system. Call it first.

| Parameter         | Type    | Meaning                                      |
| ----------------- | ------- | -------------------------------------------- |
| `create_if_empty` | boolean | Open a blank tab if the session has none yet |

```
Browser: Dia on macOS. Keyboard shortcuts use cmd, such as cmd+a.
This session is "my-agent".
Its tabs:
- tab 1234: "Example Domain" https://example.com/ (active)
```

When the browser reports the engine it is built on, the first line names that too. The session is named after
the agent's MCP client.

A tab the person drags into the session's group becomes the session's.

## tabs_create

Opens a tab in the session's group, behind the person's own tab, optionally at an address, and returns its ID.

| Parameter | Type   | Meaning                                              |
| --------- | ------ | ---------------------------------------------------- |
| `url`     | string | Where to go. Without a scheme, `https://` is assumed |

## tabs_close

Closes one of the session's tabs.

| Parameter | Type    | Meaning          |
| --------- | ------- | ---------------- |
| `tab_id`  | integer | The tab to close |

## navigate

Loads an address and waits for the page to load (up to 30 seconds), then returns the final address and title.

| Parameter | Type    | Meaning                                                             |
| --------- | ------- | ------------------------------------------------------------------- |
| `tab_id`  | integer | The tab                                                             |
| `url`     | string  | An address, or `back`, `forward` or `reload`. `https://` is assumed |

`back` and `forward` move through the tab's own history, and say so when there is nowhere to go.

## computer

Uses the page with a mouse and keyboard, and takes screenshots. The tab stays where it is, behind the person's
own: nothing here brings it to the front.

| Parameter          | Type             | Meaning                                                  |
| ------------------ | ---------------- | -------------------------------------------------------- |
| `tab_id`           | integer          | The tab                                                  |
| `action`           | string           | One of the actions below                                 |
| `coordinate`       | [x, y]           | Where to click, hover or scroll, in screenshot pixels    |
| `ref`              | string           | An element to act on, in place of `coordinate`           |
| `start_coordinate` | [x, y]           | Where a drag starts                                      |
| `text`             | string           | The text for `type`; the keys for `key`                  |
| `modifiers`        | string           | Keys held during a click, such as `shift` or `cmd+shift` |
| `scroll_direction` | string           | `up`, `down`, `left` or `right`                          |
| `scroll_amount`    | integer, 1 to 30 | Steps of about a hundred pixels. Default 3               |
| `region`           | [x0, y0, x1, y1] | The part of the screenshot to `zoom` into                |
| `duration`         | number, 0 to 30  | Seconds, for `wait`                                      |

Actions:

- `screenshot`: a JPEG of what the tab shows.
- `zoom`: a closer look at `region`, for reading small print. Its image is not for coordinates.
- `left_click`, `right_click`, `middle_click`, `double_click`, `triple_click`, `hover`: at `coordinate`, or at
  the middle of `ref` after scrolling it into view. The result names the element that was under the pointer.
- `left_click_drag`: from `start_coordinate` to `coordinate`.
- `scroll`: by `scroll_amount` in `scroll_direction`, at `coordinate` or the middle of the page.
- `scroll_to`: brings `ref` into view, and says where its middle now is on a screenshot.
- `type`: types `text` into whatever has focus.
- `key`: one key or chord, or several separated by spaces, such as `Enter`, `cmd+a`, `ctrl+shift+t` or
  `Tab Tab Enter`. On macOS, editing shortcuts such as `cmd+a`, `cmd+c` and `cmd+z` do what they do for a
  person.
- `wait`: waits `duration` seconds.

When an action opens a JavaScript dialog, the result says so, and the page waits until `handle_dialog`
answers it. When an action starts a navigation, the result says where the tab went.

## read_page

Returns the page's accessibility tree as an outline: each element's role and name, its state, and a reference
for the ones that can be used.

| Parameter   | Type                  | Meaning                                                    |
| ----------- | --------------------- | ---------------------------------------------------------- |
| `tab_id`    | integer               | The tab                                                    |
| `filter`    | `all` / `interactive` | `interactive` lists only what can be clicked or typed into |
| `ref`       | string                | Read only the part of the page under this element          |
| `max_depth` | integer, 1 to 100     | How deep to go. Default 100                                |
| `max_chars` | integer               | Where to stop. Default 40000                               |

```
Tab 1234: "Sign in" https://example.com/login
- heading "Sign in" [level=1] [ref=e1]
- textbox "Email" [ref=e2]
- checkbox "Remember me" [checked=false] [ref=e3]
- button "Continue" [ref=e4]
```

Frames are listed but not read; screenshots show them, and clicks at coordinates reach them.

## find

Finds elements by what they say or what they are, such as "search box", "Sign in button" or "price", and
returns the best matches with references and where they are on a screenshot.

| Parameter | Type             | Meaning                      |
| --------- | ---------------- | ---------------------------- |
| `tab_id`  | integer          | The tab                      |
| `query`   | string           | A description                |
| `limit`   | integer, 1 to 50 | The most matches. Default 10 |

```
2 matches in tab 1234, best first:
- button "Continue" [ref=e4] at [512,388]
- link "Continue as guest" [ref=e9] (out of view: scroll_to it)
```

## form_input

Sets a field by reference, using the element's own value setter and then firing the input and change events,
so pages built on frameworks see the change.

| Parameter | Type                                | Meaning                                                                                                       |
| --------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `tab_id`  | integer                             | The tab                                                                                                       |
| `ref`     | string                              | The field                                                                                                     |
| `value`   | string, number, boolean or an array | Text; `true` or `false` for a checkbox or radio; an option's value or label, or several for a multiple select |

Disabled and read-only fields are refused, and a file input points to `upload_file`.

## get_page_text

Returns the readable text of the page, with its title and address. Where the page marks its main content
(`main`, `article` or the main role) and that holds at least 30 percent of the text, only the main content is
returned, and the result says so.

| Parameter   | Type    | Meaning                      |
| ----------- | ------- | ---------------------------- |
| `tab_id`    | integer | The tab                      |
| `max_chars` | integer | Where to stop. Default 50000 |

## javascript

Runs JavaScript in the page, as the page's own code does, and returns the value of its last expression.
`await` works at the top level, and `let` and `const` can be declared again in a later call. Objects come back
as JSON, elements as their HTML, and an exception as an error with its message.

| Parameter | Type    | Meaning  |
| --------- | ------- | -------- |
| `tab_id`  | integer | The tab  |
| `code`    | string  | The code |

The code runs with the page's rights, signed in as the person is. A call that opens a dialog returns at once
and says so.

## read_console

Returns console messages and uncaught errors, oldest first, with where each was logged. A tab's console is
collected from the first `read_console` call on it, which also returns what the browser had kept from before.
The extension leaves the console alone until then, because some sites notice it.

| Parameter | Type                                                | Meaning                                  |
| --------- | --------------------------------------------------- | ---------------------------------------- |
| `tab_id`  | integer                                             | The tab                                  |
| `level`   | `all`, `error`, `warning`, `info`, `log` or `debug` | Default `all`                            |
| `pattern` | string                                              | A regular expression the message matches |
| `limit`   | integer, 1 to 1000                                  | The most recent this many. Default 100   |
| `clear`   | boolean                                             | Forget what has been read                |

At most the last 1000 messages of a tab are kept.

## read_network

Returns the tab's requests since the extension began watching it (its first call that needed the page):
method, status, type, address, MIME type and failures. Bodies are not kept.

| Parameter     | Type               | Meaning                                  |
| ------------- | ------------------ | ---------------------------------------- |
| `tab_id`      | integer            | The tab                                  |
| `url_pattern` | string             | A regular expression the address matches |
| `failed_only` | boolean            | Only failures and statuses of 400 and up |
| `limit`       | integer, 1 to 1000 | The most recent this many. Default 100   |
| `clear`       | boolean            | Forget what has been read                |

```
GET 200 OK document https://example.com/ (text/html)
GET 404 Not Found fetch https://example.com/missing.json (application/json)
```

At most the last 500 requests of a tab are kept.

## handle_dialog

Accepts or dismisses the JavaScript alert, confirm or prompt that is blocking a page. Other tools refuse to
work in a tab while one is open, and say so.

| Parameter     | Type    | Meaning                         |
| ------------- | ------- | ------------------------------- |
| `tab_id`      | integer | The tab                         |
| `accept`      | boolean | Accept (OK) or dismiss (Cancel) |
| `prompt_text` | string  | The answer to a prompt          |

## upload_file

Puts files from this computer into a file input, by reference, as if the person had chosen them.

| Parameter | Type                     | Meaning        |
| --------- | ------------------------ | -------------- |
| `tab_id`  | integer                  | The tab        |
| `ref`     | string                   | The file input |
| `paths`   | array of 1 to 20 strings | Absolute paths |

The MCP server checks the files before the browser sees them. It refuses files that look like credentials or
keys (`.env` files, SSH keys, `*.pem` and similar, anything under `~/.ssh`, `~/.aws`, `~/.gnupg` and other
credential folders), files with more than one name on disk, and more than 10 MB in all
(`AGENT_BRIDGE_UPLOAD_LIMIT_MB`).

## resize_viewport

Makes the page lay out as if the window were another size, for checking a layout at a width. The window
itself does not move or change size.

| Parameter | Type                 | Meaning                      |
| --------- | -------------------- | ---------------------------- |
| `tab_id`  | integer              | The tab                      |
| `width`   | integer, 200 to 4000 | CSS pixels                   |
| `height`  | integer, 200 to 4000 | CSS pixels                   |
| `reset`   | boolean              | Go back to the window's size |

The size lasts until `reset`, or until the extension lets go of the tab.

## batch

Runs up to 20 calls of the tools above in order, in one round trip, and returns all their results. It stops at
the first step that fails, and between steps when the person pauses agents.

| Parameter | Type                      | Meaning   |
| --------- | ------------------------- | --------- |
| `steps`   | array of `{ tool, args }` | The calls |

```json
{
  "steps": [
    { "tool": "form_input", "args": { "tab_id": 1234, "ref": "e2", "value": "ada@example.com" } },
    { "tool": "computer", "args": { "tab_id": 1234, "action": "left_click", "ref": "e4" } },
    { "tool": "computer", "args": { "tab_id": 1234, "action": "screenshot" } }
  ]
}
```

Every step is checked against its tool's parameters before the first one runs. A step cannot be a batch.

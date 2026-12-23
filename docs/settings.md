# Settings

Mini keeps its settings in OpenCode's `cli.json`, in OpenCode's settings folder (`~/.config/opencode` unless you moved
it). Themes and key bindings in that file apply to both programs. When Mini saves a setting it changes only that value
and keeps your comments.

If the file has a value Mini doesn't know, from a newer OpenCode or a typo, Mini uses the default for that setting and
names it in the chat. If the file isn't valid JSON, Mini doesn't start, and says which row to look at.

## How much the chat shows

`/settings` offers three presets.

| Preset     | Thinking | Tool calls | Command output | Turn summary | Status line |
| ---------- | -------- | ---------- | -------------- | ------------ | ----------- |
| Quiet      | hidden   | hidden     | hidden         | hidden       | hidden      |
| Default    | shown    | shown      | hidden         | shown        | shown       |
| Everything | shown    | shown      | shown          | shown        | shown       |

Quiet still shows the names of changed files, and failures.

Default keeps things short: a long diff is cut, commands share a line, and a thought is one line once it is over. ctrl+o
opens the last of them in full. Everything cuts nothing.

A reply that arrives all at once is written out at reading speed. `"animations": false` in `cli.json` turns that off.

## Where the chat goes

By default Mini has a screen of its own. The chat starts at the top with the prompt right below it, and the prompt moves
down until the screen is full. Mini scrolls the chat, copies what you drag over, and finds text with ctrl+x f. Sending a
prompt goes to the end of the chat; OpenCode's `"session": { "submit_scroll": "keep" }` in `cli.json` stays where you
are. `/new` clears the screen. When you quit, the chat you are in is printed into your terminal.

Turn off Full screen in `/settings`, or start with `mini --no-fullscreen`, and the chat prints into your terminal as it
goes. It is your terminal's from then on: you scroll, select and search it the way you do any other output. A change in
`/settings` applies the next time you start Mini.

The two differ most when you resize the window:

- **Full screen** follows the window as you drag it.
- **Printed into the terminal**, the last screen of the chat is printed again at the new width once you stop dragging.
  What is further up stays as your terminal wraps it, and a chat shorter than the screen can be there twice.

## What is the terminal's

These are OpenCode's settings in `cli.json`, and Mini follows them:

- **Copying:** selecting text copies it. On Linux a middle click pastes it too. `"terminal": { "copy": "manual" }`
  copies only with ctrl+c or a right click, `"select"` and `"primary"` to just one of the two.
- **Title:** `"terminal": { "title": false }` leaves the window's title alone.
- **Cursor:** it has your terminal's shape and colour. `"cursor": { "style": "line", "blinking": true }` changes it in
  Mini.
- **Links** open in the browser that `$BROWSER` names, or else in the system's.

## The `mini` block

OpenCode named these settings for its mini mode, and Mini reads the same block.

```json
{
  "mini": {
    "thinking": "show",
    "tools": "show",
    "shell_output": "hide",
    "turn_summary": "show",
    "footer": "show",
    "splash": "show",
    "mono": false,
    "fullscreen": true,
    "replay": true,
    "replay_limit": 200
  }
}
```

| Setting        | Values           | What it does                                                         |
| -------------- | ---------------- | -------------------------------------------------------------------- |
| `thinking`     | `show`, `hide`   | The model's reasoning                                                |
| `tools`        | `show`, `hide`   | Tool calls and the text before them                                  |
| `shell_output` | `show`, `hide`   | The raw output of commands the model runs                            |
| `turn_summary` | `show`, `hide`   | The line under a finished turn: agent, model and how long it took, with what it left in the background |
| `footer`       | `show`, `hide`   | Activity, model and context details in the status line. Updates show either way |
| `splash`       | `show`, `hide`   | The banners when a chat starts and when Mini closes                  |
| `work_spinner` | a spinner's name | The animation while the model works                                  |
| `mono`         | `true`, `false`  | Plain ASCII with no colour                                           |
| `fullscreen`   | `true`, `false`  | Draw the chat on a screen of Mini's own, or print it into the terminal. OpenCode's own Mini skips it |
| `replay`       | `true`, `false`  | Restore the chat's history on resume                                 |
| `replay_limit` | a number         | How many of the newest messages to restore                           |

`splash`, `work_spinner`, `mono`, `replay` and `replay_limit` are not in `/settings`. Set them in the file; they apply
the next time you start Mini.

## Themes and keys

Mini uses the theme named in `cli.json`, and themes you've written in the `themes` folder beside it. With no theme
set, it takes your terminal's own colours. Key bindings are under `keybinds` in the same file; the names are
OpenCode's.

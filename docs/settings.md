# Settings

Mini keeps its settings in OpenCode's `cli.json`, in OpenCode's settings folder (`~/.config/opencode` unless you moved
it). Themes and key bindings in that file apply to both programs. When Mini saves a setting it changes only that value
and keeps your comments.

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

By default the chat prints into your terminal, above the prompt. It is your terminal's from then on: you scroll, select
and search it the way you do any other output, and it is still there after you quit.

Full screen gives Mini a screen of its own. Mini then scrolls the chat, copies what you drag over, and finds text with
ctrl+x f. Turn it on with Full screen in `/settings`, or for one run with `mini --fullscreen`. A change in `/settings`
applies the next time you start Mini.

The two differ most when you resize the window:

- **Full screen** follows the window as you drag it.
- **Printed into the terminal**, the chat is printed again at the new width once you stop dragging. That clears the
  terminal's history, including what was there before Mini started.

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
    "fullscreen": false,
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
| `turn_summary` | `show`, `hide`   | The line under a finished turn: agent, model and how long it took    |
| `footer`       | `show`, `hide`   | Activity, model and context details in the status line. Updates show either way |
| `splash`       | `show`, `hide`   | The banners when a chat starts and when Mini closes                  |
| `work_spinner` | a spinner's name | The animation while the model works                                  |
| `mono`         | `true`, `false`  | Plain ASCII with no colour                                           |
| `fullscreen`   | `true`, `false`  | Draw the chat on a screen of Mini's own. OpenCode's own Mini skips it |
| `replay`       | `true`, `false`  | Restore the chat's history on resume                                 |
| `replay_limit` | a number         | How many of the newest messages to restore                           |

`splash`, `work_spinner`, `mono`, `replay` and `replay_limit` are not in `/settings`. Set them in the file; they apply
the next time you start Mini.

## Images

A pasted image shows above the prompt until you send it, in terminals that draw real pictures, such as Rex, Ghostty and
kitty. Elsewhere only its `[Image 1]` shows. These settings are OpenCode's:

```json
{
  "prompt": { "image_preview": true },
  "session": { "image_preview": false }
}
```

- `prompt.image_preview`: `false` never shows the image above the prompt, and `true` draws it in blocks of colour where
  the terminal has no pictures.
- `session.image_preview`: `true` also shows images in the chat, those you send and those from tools.

## Themes and keys

Mini uses the theme named in `cli.json`, and themes you've written in the `themes` folder beside it. With no theme
set, it takes your terminal's own colours. Key bindings are under `keybinds` in the same file; the names are
OpenCode's.

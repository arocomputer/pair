# Settings

Pair keeps its settings in OpenCode's `cli.json`, in OpenCode's settings folder (`~/.config/opencode` unless you moved
it). Themes and key bindings in that file apply to both programs. When Pair saves a setting it changes only that value
and keeps your comments.

## How much the chat shows

`/settings` offers three presets.

| Preset     | Thinking | Tool calls | Command output | Turn summary | Status line |
| ---------- | -------- | ---------- | -------------- | ------------ | ----------- |
| Quiet      | hidden   | hidden     | hidden         | hidden       | hidden      |
| Default    | shown    | shown      | hidden         | shown        | shown       |
| Everything | shown    | shown      | shown          | shown        | shown       |

Quiet still shows changed files and failures.

## The `mini` block

OpenCode named these settings for its mini mode, and Pair reads the same block.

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
| `footer`       | `show`, `hide`   | Activity, model and context details in the status line               |
| `splash`       | `show`, `hide`   | The banners when a chat starts and when Pair closes                  |
| `work_spinner` | a spinner's name | The animation while the model works                                  |
| `mono`         | `true`, `false`  | Plain ASCII with no colour                                           |
| `replay`       | `true`, `false`  | Restore the chat's history on resume and resize                      |
| `replay_limit` | a number         | How many of the newest messages to restore                           |

## Themes and keys

Pair uses the theme named in `cli.json`, and themes you've written in the `themes` folder beside it. With no theme
set, it takes your terminal's own colours. Key bindings are under `keybinds` in the same file; the names are
OpenCode's.

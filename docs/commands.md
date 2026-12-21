# Commands and keys

## The `pair` command

```text
pair [options]

  -c, --continue            continue the last session
  -s, --session ID          continue a session, or create it with this ID
      --fork                fork the session when continuing
  -m, --model MODEL         model to use, as provider/model
      --agent NAME          agent to use
  -p, --prompt TEXT         first prompt
      --fullscreen          draw the chat on a screen of Pair's own; --no-fullscreen prints it into the terminal
      --no-replay           do not restore history on resume
      --replay-limit N      restore only the newest N messages (default: 200)
      --server URL          connect to this server; its password is read from OPENCODE_PASSWORD
      --standalone          use a private server that ends with Pair
  -v, --version             print the version
  -h, --help                print this help
```

Text piped to `pair` becomes part of the first prompt.

Without `--server` or `--standalone`, Pair uses the background service your `opencode` shares, and starts it if
needed. Pair never stops or replaces a service that is already running.

## Slash commands

| Command                 | What it does                                             |
| ----------------------- | -------------------------------------------------------- |
| `/new`                  | Start a new session                                      |
| `/compact`              | Compact older session context to free space              |
| `/copy`                 | Copy the last reply, as it was written                   |
| `/editor`               | Write the prompt in your `$VISUAL` or `$EDITOR`          |
| `/settings`             | Choose how much the chat shows                           |
| `/update`               | Check for OpenCode updates, and install one              |
| `/exit`, `/quit`, `/q`  | Close Pair                                               |

Commands you've added to OpenCode show in the same list.

## Keys

These are the defaults. They come from OpenCode's `cli.json`, so a key you changed there is changed here.

| Key                     | What it does                                                        |
| ----------------------- | ------------------------------------------------------------------- |
| enter                   | Send the prompt                                                     |
| esc                     | Stop the model                                                      |
| ctrl+p                  | Open the menu of commands                                           |
| ctrl+o                  | Open the last command's output or the last change in full           |
| tab, with that open     | Go to an older one                                                  |
| ctrl+x e                | Write the prompt in your editor                                     |
| ctrl+l                  | Clear the screen                                                    |
| ctrl+c, ctrl+d          | Close Pair                                                          |

In [full screen](settings.md#where-the-chat-goes) Pair scrolls the chat itself, so it has these too:

| Key                     | What it does                                                        |
| ----------------------- | ------------------------------------------------------------------- |
| wheel, PageUp, PageDown | Scroll the chat                                                     |
| ctrl+home, ctrl+end     | Go to the chat's start or end                                       |
| ctrl+x f                | Find text in the chat. enter steps to older matches                 |

Dragging over the chat copies what you select. Set `"mouse": false` in `cli.json` to leave the mouse to your terminal.

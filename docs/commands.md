# Commands and keys

## The `mini` command

```text
mini [options]
mini doctor                 look for problems, and change nothing

  -c, --continue            continue the last session
  -s, --session ID          continue a session, or create it with this ID
      --fork                fork the session when continuing
  -m, --model MODEL         model to use, as provider/model
      --agent NAME          agent to use
  -p, --prompt TEXT         first prompt
      --no-fullscreen       print the chat into the terminal, instead of drawing it on a screen of Mini's own
      --no-replay           do not restore history on resume
      --replay-limit N      restore only the newest N messages (default: 200)
      --server URL          connect to this server; its password is read from OPENCODE_PASSWORD
      --standalone          use a private server that ends with Mini
  -v, --version             print the version
  -h, --help                print this help
```

Text piped to `mini` becomes part of the first prompt.

Without `--server` or `--standalone`, Mini uses the background service your `opencode` shares, and starts it if
needed. Mini never stops or replaces a service that is already running.

### `mini doctor`

Shows what Mini uses on your computer, and marks what is wrong with it. It works when Mini itself doesn't start.

```text
┌  mini 0.1.0
│
│  OpenCode   2.6.7 · ~/.opencode/bin/opencode
▲  Server     2.6.6 is running, and 2.6.7 is installed
│             Restart it with: opencode service restart
■  Settings   cli.json isn't valid JSON: comma expected
│             ~/.config/opencode/cli.json:3:3
│  Terminal   ghostty 1.2.3 · 120×40
│
└  1 problem, 1 warning
```

`■` keeps Mini from starting, and `▲` doesn't. With a `■` the command fails, so a script can check for it.

It only looks: it doesn't start the server, change a file or go online. It leaves out passwords and the server's address,
so you can paste it into a bug report.

## Slash commands

| Command                 | What it does                                             |
| ----------------------- | -------------------------------------------------------- |
| `/new`                  | Start a new session                                      |
| `/models`               | Switch model, with your favorites at the top             |
| `/agents`               | Switch agent                                             |
| `/thinking`             | Switch the model's variant: how much it thinks           |
| `/status`               | Show the agent, model and context usage                  |
| `/compact`              | Compact older session context to free space              |
| `/copy`                 | Copy the last reply, as it was written                   |
| `/editor`               | Write the prompt in your `$VISUAL` or `$EDITOR`          |
| `/settings`             | Choose how much the chat shows                           |
| `/update`               | Update Mini and OpenCode, then restart in the same chat  |
| `/exit`                 | Close Mini. `/quit` and `/q` do too                      |

Commands you've added to OpenCode show in the same list.

## Keys

These are the defaults. They come from OpenCode's `cli.json`, so a key you changed there is changed here.

| Key                     | What it does                                                        |
| ----------------------- | ------------------------------------------------------------------- |
| enter                   | Send the prompt                                                     |
| esc                     | Stop the model                                                      |
| ctrl+p                  | Open the menu of commands                                           |
| ctrl+o                  | Open the last commands, thought or cut diff in full                 |
| tab, with that open     | Go to an older one                                                  |
| ctrl+x m                | Switch model                                                        |
| ctrl+x a                | Switch agent                                                        |
| ctrl+t                  | Go to the model's next variant                                      |
| ctrl+x n                | Start a new session, keeping what you were typing                   |
| ctrl+x s                | Show the agent, model and context usage                             |
| ctrl+x e                | Write the prompt in your editor                                     |
| ctrl+f, in the model menu | Make a model a favorite, or no longer one                         |
| ctrl+l                  | Clear the screen                                                    |
| ctrl+c, ctrl+d          | Close Mini                                                          |
| ctrl+z                  | Go back to the shell. `fg` returns to Mini                          |

In [full screen](settings.md#where-the-chat-goes), the default, Mini scrolls the chat itself, so it has these too:

| Key                     | What it does                                                        |
| ----------------------- | ------------------------------------------------------------------- |
| wheel, PageUp, PageDown | Scroll the chat                                                     |
| ctrl+home, ctrl+end     | Go to the chat's start or end                                       |
| ctrl+x f                | Find text in the chat. enter steps to older matches                 |

Dragging over the chat copies what you select. While text is selected, esc and ctrl+c only drop the selection. A click
opens a link, and a click on `↓ more below` goes to the end. It turns into
`↓ new messages below` when something arrives while you read further up. Set `"mouse": false` in
`cli.json` to leave the mouse to your terminal.

Click in the prompt to move the cursor there. Outside full screen this works in Ghostty and kitty, whose wheel and text
selection stay as they are. In kitty, click on the cursor's row or below it.

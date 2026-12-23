# Source map

Mini is a terminal interface for OpenCode, in TypeScript on Bun. It draws with OpenTUI and SolidJS and talks to
OpenCode's server through `@opencode/client`. Models, tools and sessions are the server's; nothing here runs a model.

The table lists the layers in `src/`, lowest first. A file imports from its own layer and the ones above it in the
table. `test/` has the same folders, and [`test/rules.test.ts`](../test/rules.test.ts) checks the rules at the end.

| Layer         | Holds                                                                                                                                                                                              |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `base/`       | Nothing particular to the interface: widths and wrapping (`locale`, `width`), paths, diffs, file types, errors, the external editor, the saved model (`preference`), opening a link (`open`) and the mark (`logo`)          |
| `config/`     | `cli.json`, which OpenCode shares: the settings and their defaults (`settings`), every key binding (`keybind`), where a new session starts (`location`)                                            |
| `theme/`      | The themes Mini comes with (`assets/`, `v1`), the ones people write (`discovery`, `themes`) and one made from the terminal's own colours (`system`, `color`), and the languages code is coloured in (`parsers`)                                       |
| `prompt/`     | Editing a prompt's text: mentions, attachments, pasted files, and reading a stored prompt back                                                                                                     |
| `context/`    | What the screen's parts share: the keymap, the clipboard, which part takes keys (`interactivity`), and the terminal's status reports                                                               |
| `ui/`         | Small drawing helpers: a border that takes no space, list selection, spinner motions, sub-cell blocks                                                                                              |
| `component/`  | Pieces any screen can use: a diff (`patch`), the spinner (`spinner`, `dots`), moving light on text (`shimmer`), the update animation (`progress`)                                                  |
| `chat/`       | What a chat is, with no drawing: the shared types, tool calls and how they read (`tool`, `step`), commands and thoughts in a few rows (`activity`, `shell`), what went wrong and what to do about it (`failure`), sessions and what the server offers (`session`, `catalog`), and the state behind each question   |
| `transcript/` | Drawing the chat: how an entry prints (`body`, `activity`), its colours (`style`) and look (`entry`), the scrolling view (`transcript`), printing into the terminal instead (`printer`) in updates it shows at once (`sync`), and the banners (`splash`)                                            |
| `stream/`     | Following a session on the server: prompts out, events in as transcript entries (`transport`), subagents, images, the commands and thoughts that wait to print together (`held`), what the agent waits for (`waiting`), the speed text appears at (`pace`), and joining streamed text with stored text (`fragment`)                          |
| `footer/`     | The screen Mini owns (`footer`, `view`): the prompt, clicks on it (`click`), selected text and links (`selection`), its menus (`command`, `menu`), and what replaces the prompt: permissions, forms, output, a subagent, find, the update box                     |
| `runtime/`    | One run from start to exit (`runtime`): what the first frame needs (`boot`), the terminal's start and stop (`lifecycle`), and prompts one at a time (`queue`)                                      |
| `cli/`        | The `mini` command: finding or starting OpenCode's server (`server`, `startup`), choosing the session (`target`, `open`), `cli.json` on disk (`config`), looking for problems (`doctor`), and updating both programs (`update`, `release`, `restart`) |
| `cli.ts`      | The entry point: reads the flags and runs the rest                                                                                                                                                 |

## How a prompt goes

```text
mini                                      cli.ts reads the flags
  │  cli/server     the background service, a private server, or --server URL
  │  cli/target     the session to open, or a new one
  ▼
runtime/runtime                           one run, start to exit
  ├─ runtime/boot        settings, keys, models and the session's history
  ├─ footer/footer       what Mini draws: the prompt and status line, and in full screen the transcript above
  │    footer/prompt        typing, history, @ mentions and / commands
  │    runtime/queue        prompts wait their turn; /new and the like run here
  ├─ stream/transport    sends the prompt, follows the server's events
  │    chat/step            what each tool call reads as
  │    chat/activity        commands and thoughts as rows
  │    stream/held          commands and thoughts, until they print together
  │    stream/waiting       what still runs in the background
  │    stream/pace          text at reading speed
  │    stream/fragment      streamed text joined with what the server stored
  │    footer/permission    a question from the server, in place of the prompt
  └─ transcript/         each entry printed into the terminal, or drawn on Mini's own screen
```

One function, `createConnection` in `cli/open.ts`, makes the client. Everything above `cli/` receives it, so nothing
else knows how the server was reached.

## Rules the layout keeps

- **Imports follow the layer order.** You can read and test a layer without the ones after it.
- **One lowercase word per file and folder**, and `.test` is the only suffix. A folder's main file has the folder's
  name. Theme files in `theme/assets/` are named for the themes people set.
- **Every module opens with a comment on what it is for.**
- **Tests sit in the folder of the layer they cover.** Shared set-up is in `test/fixture/`.
- **Names that are OpenCode's stay theirs:** `cli.json` settings such as `mini`, key binding ids and API fields.
  [UPSTREAM.md](../UPSTREAM.md) says where each file came from.

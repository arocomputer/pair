# Mini releases

<!--
Each release is a `## vX.Y.Z · YYYY-MM-DD` section, newest first; changes land under
`## Unreleased` until the release's pull request names the version. Inside a section:

- the first line is the release's title, a few words;
- an optional paragraph after it says what the release is about;
- `### New`, `### Improved` and `### Fixed` list its changes, one bullet each, in that order,
  leaving out any heading with nothing under it.
-->

## Unreleased

Mini runs on its own

### New

- Run `mini` on its own. It uses your installed OpenCode for models, logins and tools, and shares its chats and settings.
- `mini doctor` shows what Mini uses on your computer and marks what is wrong, such as a typo in `cli.json`, a theme that
  can't be used or a server that is behind. It changes nothing, and works when Mini doesn't start.
- No OpenCode yet? Mini offers to install it. It works with OpenCode 2.0 and newer.
- `/update` updates Mini and OpenCode together. The right end of the status line says which has a new version. You choose
  when to restart, and Mini comes back in the same chat with what you were typing.
- `/models`, `/agents`, `/thinking` and `/status` work from the prompt. So do OpenCode's keys: ctrl+x m for models, a for
  agents, n for a new session and s for status.
- Your favorite models from OpenCode are at the top of the model menu. ctrl+f there adds or removes one.
- `/copy` copies the last reply as it was written, without borders or broken lines. The ctrl+p menu also copies the last
  code block and your last message.
- Commands in a row share one line that names what they run. One that takes longer than five seconds, or fails, gets a
  line of its own with the end of its output, which follows along while it runs.
- When the agent waits for something in the background, the chat says what and for how long, such as
  `Waiting for gh pr checks 17 --watch · 4m 7s`. The line under the turn comes once that is over too.
- Every changed file shows its diff as soon as the edit lands, also when a script made it, and a total comes last.
  When a script changes one file again and again, its later changes show as one diff at the end.
- ctrl+o opens the last commands, thought or cut diff in full. It opens above the prompt, where tab goes to older ones,
  and in full screen right where it is. There, clicking a group of commands or a thought opens it too.
- Mini draws the chat on a screen of its own. The prompt starts right below the chat and moves down until the screen is
  full. Turn off Full screen in `/settings`, or start with `--no-fullscreen`, and the chat prints into your terminal,
  which scrolls, selects and searches it as it does everything else.
- In full screen, `/new` starts with an empty screen.
- In full screen, the wheel, PageUp and PageDown scroll the chat, ctrl+home and ctrl+end go to its start and end, and
  new replies leave you where you are while you read further up. When you quit, the chat stays in the terminal.
- In full screen, dragging over the chat copies what you selected, and ctrl+x f finds text in it. OpenCode's
  `mouse: false` setting leaves the mouse to the terminal.
- Click in the prompt to move the cursor there. When the chat prints into the terminal, that takes one that passes on
  clicks, such as Ghostty or kitty.

### Improved

- A reply that arrives all at once is written out at reading speed. Esc shows the rest, and `"animations": false` in
  `cli.json` turns it off.
- While the model thinks, the last three lines show. After that one line says how long it took and what was read.
- Shorter menus. `/quit` and `/q` still work, but only `/exit` is listed. Splash, Work spinner and Monochrome UI moved out
  of `/settings` and are set in `cli.json`.
- The name, mark and terminal title are the ones OpenCode's own Mini has.
- Tools are easier to follow. What is running shows above the prompt, with the end of a command's output, and leaves a
  short result in the chat: files read as one line, commands with how they ended, edits with their changes. A failed
  command keeps the end of its output.
- The Quiet setting shows changed files and failures. It used to hide those too.
- A tool call is one row, written once: it says what it did from the start, its square fades slowly while it runs, and
  it stays where it ran when it ends. Its mark is green when a command passed, red when something failed, and muted when
  there is nothing to tell. Reads and searches in a row share one quiet row with no mark. Code the model runs shows the
  calls it made, instead of "Running code".
- A new file shows its first 10 lines in green, like any other change. ctrl+o opens the rest.
- Diffs in the chat tint the rows that changed, green and red, and leave the rest clear. Only the signs were coloured.
- A new theme or terminal colours redraw the chat in them. Rows printed before kept the old colours.
- The messages you send have a line beside them, like the prompt, in the colour of the agent they went to.
- Resizing rewraps the chat, and the prompt never breaks. Full screen follows the window as you drag it. Printed into
  the terminal, the chat is printed again in one go at the new width once you stop, which clears the terminal's history.
- Replies show word by word as they are written. Long paragraphs, lists and code used to appear only when they were done,
  and with tools hidden the whole reply did.
- When the model's provider turns a request away, Mini says why and counts down to the next try.
- Prompts that wait for a command to finish are listed above the prompt, and can be taken back.
- Changing the tools or thinking setting works on the chat that is open.

### Fixed

- A diff no longer ends in a blank row when the file has Windows line endings. Characters that can't be seen, such as a
  carriage return, are drawn as signs.
- A code block added in a diff no longer colours the removed rows beside it as code.
- A pasted image shows as a bold `[Image 1]`, in the prompt and in your message, without its file name on a row below.
- The `@` and `/` menus close when the cursor leaves the word they complete. Enter could replace the text in between.
- A command that fails inside a script says so. OpenCode reports those as completed.
- Mini starts when `cli.json` has a value it doesn't know, such as OpenCode's new Copy settings, and names the setting it
  left out.
- When `cli.json` isn't valid JSON, Mini says what is wrong and at which row. An empty file counts as no settings.
- `@file#12` typed quickly mentions line 12. It could stop at line 1.
- The prompt no longer drops a row just after Mini starts.
- ctrl+c closes the agent menu, as it does the others.
- A `!` command that fails prints its output in full rows. They could run together.
- Closing the terminal window closes Mini. It could keep running and use half a CPU core.
- The first line of a reply uses the full width.
- Turn summaries stay after a resize.
- A quick reply no longer prints twice.
- Typing as a permission request or question opens no longer answers it.
- Stopping a `!` command ends it. It could keep running unseen.
- Mini keeps going when `/compact` fails or a `--standalone` server dies.
- The summary of a slash command comes after its reply, with the right time.
- "Reconnecting" shows on wide terminals too.
- Resizing no longer repeats `!` commands or old messages, drops words from a reply that is being written, or leaves a
  second prompt after `/new`.
- Changing a setting keeps `cli.json` a link if it was one.

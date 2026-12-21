# Your first session

Open a terminal in a project you're comfortable sharing with your model's provider, and run:

```sh
pair
```

Pair connects to OpenCode's background service, starting it if it isn't running, and opens a new chat.

## Ask something

Type a prompt and press enter. Start with a question that needs no changes:

```text
Where does this project start, and how do I run its tests?
```

While the model works, the line above the prompt says what it's doing. Each finished step leaves a short line in the
chat. Press ctrl+o to open the last command's output or the last change in full.

## Point at files, and run commands

- Type `@` to mention a file or an agent. Pair completes the name as you type.
- Type `/` for commands, such as `/new` for a new chat. [Commands and keys](commands.md) lists them.
- Start a line with `!` to run a shell command yourself. Its output goes into the chat, where the model can see it.

## When the model asks

Before the model does something your OpenCode permissions say to ask about, a question replaces the prompt. Allow it
once, allow it always, or reject it and say what to do instead.

## Stop, leave and come back

- Press esc to stop the model.
- `/exit` or ctrl+d closes Pair. The chat stays in your terminal, with the command that continues it.
- `pair -c` continues the last chat. `pair -s ID` continues a particular one.

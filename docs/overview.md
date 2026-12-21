# What is Pair?

Pair is a terminal interface for [OpenCode](https://opencode.ai). You type a prompt, the model works in your project,
and the chat shows what it did. OpenCode runs the model and its tools; Pair is the screen.

[Install Pair](install.md) to try it in a project.

## What you get

- **Tools you can follow.** What's running shows above the prompt, with the end of a command's output. When it's done
  it leaves one short line in the chat: files read, how a command ended, what an edit changed.
- **Replies as they're written.** Text, lists and code arrive word by word.
- **A full-screen chat.** The wheel, PageUp and PageDown scroll it, and new replies leave you where you are while you
  read further up. Resizing rewraps it at once.
- **Nothing to set up twice.** Pair reads OpenCode's models, logins, chats, theme and keys.

## What Pair leaves to OpenCode

Pair has no model settings of its own. You sign in to providers, add tools and write agents in OpenCode, and Pair uses
them. A chat you start in Pair is an OpenCode session, so `opencode` can open it too.

Pair is not built by the OpenCode team and is not affiliated with them. Its interface began as OpenCode's mini mode.

[Run your first session](first.md).

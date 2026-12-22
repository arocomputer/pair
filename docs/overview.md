# What is Mini?

Mini is a terminal interface for [OpenCode](https://opencode.ai). You type a prompt, the model works in your project,
and the chat shows what it did. OpenCode runs the model and its tools; Mini is the screen.

[Install Mini](install.md) to try it in a project.

## What you get

- **Tools you can follow.** What's running shows above the prompt, with the end of a command's output. When it's done
  it leaves one short line in the chat: files read, how a command ended, what an edit changed.
- **Replies as they're written.** Text, lists and code arrive word by word.
- **The chat where you want it.** Mini draws it on a screen of its own, which follows your window as you resize it. Or
  [print it into your terminal](settings.md#where-the-chat-goes), which then scrolls and searches it.
- **Nothing to set up twice.** Mini reads OpenCode's models, logins, chats, theme and keys.

## What Mini leaves to OpenCode

Mini has no model settings of its own. You sign in to providers, add tools and write agents in OpenCode, and Mini uses
them. A chat you start in Mini is an OpenCode session, so `opencode` can open it too.

Mini is not built by the OpenCode team and is not affiliated with them. Its interface began as OpenCode's mini mode.

[Run your first session](first.md).

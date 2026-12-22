# Security

Report vulnerabilities privately through
[GitHub's private reporting](https://github.com/fschrhunt/mini/security/advisories/new), not in a public issue. Include
the output of `mini --version` and `opencode --version`, the steps, and what an attacker gains. Remove secrets and
private code first.

Mini is unreleased; only the newest commit on `dev` is supported.

## What Mini handles

- It talks to one OpenCode server: the background service on this machine, a private one it starts, or the one given
  with `--server`. With a plain `http://` URL, the password and the chat travel unencrypted.
- The server's password comes from OpenCode's own files or from `OPENCODE_PASSWORD`. Mini does not store it, and does not
  pass it on to the commands a session runs.
- Models, provider keys, tools and permissions belong to OpenCode. Report problems with those to
  [OpenCode](https://github.com/anomalyco/opencode/security).

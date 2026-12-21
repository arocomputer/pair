# Contributing

You need Git, [OpenCode](https://opencode.ai), ShellCheck and the Bun version in `.bun-version`.

```sh
git clone https://github.com/arocomputer/pair.git
cd pair
git switch -c fix/short-description
./x setup
./x check
./x run
```

`./x help` lists every command; CI runs the same ones on Linux and macOS.

- Keep a pull request to one change. Discuss a large one in an issue first.
- Add one focused test for each behavior you change. Tests never call a network or a real model.
- Give the pull request a title like `fix: keep the prompt after a resize`. It becomes the commit on `dev`.
- A change people will notice gets a line in `CHANGELOG.md` under `## Unreleased`.
- Follow the names and wording in [AGENTS.md](AGENTS.md#naming).

Contributions are licensed under the [Apache License 2.0](LICENSE). Report vulnerabilities as [SECURITY.md](SECURITY.md) says.

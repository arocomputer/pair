# Install Pair

Pair has no release yet, so you build it. It runs on macOS and Linux.

## What you need

- [OpenCode](https://opencode.ai) 2.0 or newer. If it's missing, Pair offers to install it the first time you run it.
- [Bun](https://bun.sh), in the version named in `.bun-version`, to build.

## Build it

```sh
git clone https://github.com/arocomputer/pair.git
cd pair
./x setup
./x build
```

That makes `dist/pair`, one file with everything in it except OpenCode. Copy it to a folder on your `PATH`:

```sh
cp dist/pair ~/.local/bin/
```

## Sign in

Pair uses the providers you've connected in OpenCode. If you haven't connected one, do it there first:

```sh
opencode
```

Then [run your first session](first.md).

## Once there are releases

[`install.sh`](../install.sh) installs a release: it downloads the archive for your computer, checks it against the
release's `checksums.txt`, and puts `pair` in `~/.local/bin`. It has nothing to download until the first release.

From then on, `/update` installs new versions of Pair and OpenCode. It uses Homebrew if that is how you installed Pair,
and `install.sh` otherwise. Pair looks for updates when it starts, unless OpenCode's `update` setting is `"disable"`. A
Pair you built yourself is never replaced.

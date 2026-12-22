#!/bin/sh
# Packs Mini for this machine as the release publishes it: mini_TAG_OS_ARCH.tar.gz, holding the
# program and the license. Run it on each system, since OpenTUI installs only its own system's library.
# CI runs it on every pull request, so a broken package shows up long before a release.
# usage: scripts/release/package.sh vX.Y.Z OUTPUT_DIRECTORY
set -eu

fail() { printf 'package: %s\n' "$*" >&2; exit 1; }
[ "$#" -eq 2 ] || fail 'usage: scripts/release/package.sh vX.Y.Z OUTPUT_DIRECTORY'
tag=$1
mkdir -p "$2"
out=$(cd "$2" && pwd)
cd "$(dirname "$0")/../.."

case $(uname -s) in Linux) os=linux ;; Darwin) os=darwin ;; *) fail "no release for $(uname -s)" ;; esac
case $(uname -m) in x86_64 | amd64) arch=amd64 ;; aarch64 | arm64) arch=arm64 ;; *) fail "no release for $(uname -m)" ;; esac

bun scripts/build.ts
version=$(./dist/mini --version)
[ "v$version" = "$tag" ] || fail "this is mini $version, not $tag"

work=$(mktemp -d "${TMPDIR:-/tmp}/mini-package.XXXXXX")
trap 'rm -rf "$work"' EXIT
archive="$out/mini_${tag}_${os}_$arch.tar.gz"
cp dist/mini LICENSE "$work/"
tar -C "$work" -czf "$archive" mini LICENSE

# Runs what people will unpack, not what was built.
mkdir "$work/unpacked"
tar -C "$work/unpacked" -xzf "$archive"
[ "$("$work/unpacked/mini" --version)" = "$version" ] || fail "$archive does not start"
printf '%s\n' "$archive"

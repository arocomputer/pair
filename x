#!/bin/sh
# Every command for working on Pair, here and in CI. ./x help lists them.
set -eu
cd "$(dirname "$0")"

usage() {
    cat <<'USAGE'
Usage: ./x <command>

  setup          install the pinned dependencies and the Git hooks
  run [args]     run this checkout, such as ./x run -c
  demo [args]    play a made-up session in this checkout, with no account or model
  check          everything below down to shell; run it before a pull request
  fmt [--check]  format the TypeScript, or check it without writing
  types          the typecheck
  lint           lint the TypeScript; its rules are in bunfig.toml
  test [file]    the tests
  shell          ShellCheck on every script
  workflows      actionlint on the GitHub workflows
  audit          known vulnerabilities in the dependencies (network)
  build          build dist/pair for this machine, and start it once
  release vX.Y.Z open the pull request that releases a version (GitHub)
  help           show this list

With no command, ./x runs check.
USAGE
}

command=${1:-check}
if [ "$#" -gt 0 ]; then shift; fi
case "$command" in
    help | -h | --help) usage ;;
    setup) bun install --frozen-lockfile ;;
    run) bun src/cli.ts "$@" ;;
    demo) bun scripts/demo.ts "$@" ;;
    check)
        ./x fmt --check
        ./x types
        ./x lint
        ./x shell
        ./x test
        ;;
    # Only Pair's own files: code copied from OpenCode keeps its layout, so their changes still apply.
    fmt) bun fmt "$@" 'src/**/*.ts' 'src/**/*.tsx' 'scripts/*.ts' 'test/**/*.ts' 'test/**/*.tsx' ;;
    types) bun check ;;
    lint) bun lint --max-warnings=0 src scripts test ;;
    test) bun test --timeout 30000 "$@" ;;
    shell) shellcheck x .github/rulesets/*.sh .husky/pre-commit .husky/pre-push scripts/release/*.sh ;;
    workflows) actionlint ;;
    audit) bun audit ;;
    build)
        bun scripts/build.ts
        ./dist/pair --version
        ;;
    # Publishes nothing; .github/operations.md has the steps that follow.
    release) gh workflow run release.yml --ref dev -f tag="${1:?usage: ./x release vX.Y.Z}" ;;
    *) usage >&2; exit 2 ;;
esac

import { expect, test } from "bun:test"
import { answersNo, headline, programs } from "../../src/chat/shell"

test("a script is named after what it does, before what it only looks at", () => {
  expect(programs(["set -e; cd app && git status | head -5; echo ok; ./x check > out.txt"])).toEqual([
    "./x check",
    "git status",
  ])
  expect(programs(['CI=1 gh pr create --title "a; rm b" --body "$(cat <<EOF\nmake it\nEOF\n)"'])).toEqual([
    "gh pr create",
  ])
  expect(programs(["cat <<'END' > a.sh\nbun test\nEND\nls -la"])).toEqual(["cat", "ls"])
  expect(programs(["bun run lint --quiet", "bun run lint"])).toEqual(["bun run lint"])
  // Setup is all there is.
  expect(programs(["echo hi"])).toEqual(["echo"])
})

test("a long command is shown without its setup, pipes and redirects", () => {
  expect(headline("set -e; echo building; bun run build 2>&1 | tail -20")).toBe("bun run build")
  expect(headline("sleep 9")).toBe("sleep 9")
})

test("a search that finds nothing did not fail", () => {
  expect(answersNo("cd src && grep -rn TODO .")).toBe(true)
  expect(answersNo("grep x a; bun test")).toBe(false)
})

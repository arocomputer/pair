// Read a shell script well enough to say what it runs: the programs by name, and the commands on one line without what
// only sets them up or shortens what they print.

const words = (list: string) => list.split(" ")

/** Set up a script or say something, and never show by name. */
const SETUP = new Set(
  words(
    "set cd echo printf export true false sleep test [ [[ : read local unset exit return break continue wait pwd source . shopt trap",
  ),
)
const KEYWORDS = new Set(
  words("if then elif else fi do done while until esac in { } ! time sudo env nohup command exec"),
)
/** Their first argument says what they do. */
const TWO_WORDS = new Set(words("git gh bun npm pnpm yarn cargo go docker kubectl brew rex npx bunx make systemctl"))
/** Only look at something, so they are named after the commands that do something. */
const LOOKS = new Set([
  ...words("cat head tail ls grep rg find sed awk jq which ps diff wc stat tree file sort uniq du df cmp"),
  ...words("status log diff show grep remote worktree branch ls-files stash rev-parse fetch blame").map(
    (name) => `git ${name}`,
  ),
])
/** One word of a command, with its quotes and `$(…)` whole. */
const WORD = /(?:'[^']*'|"(?:\\.|[^"\\])*"|\$\((?:[^()]|\([^()]*\))*\)|\S)+/g
/** Answer "no" by ending with 1, which is not a failure. */
const ASKS = new Set(["grep", "rg", "diff", "cmp", "test", "[", "[[", "which", "git grep", "git diff"])

type Command = {
  /** As written, without redirects. */
  text: string
  /** Reads what the command before it prints. */
  piped: boolean
}

/** The commands of a script, in order. Quotes and `$(…)` are kept whole; comments and here-documents are left out. */
function commands(script: string): Command[] {
  const out: Command[] = []
  const tags: string[] = []
  let text = ""
  let piped = false
  let at = 0
  const end = (next: boolean) => {
    if (text.trim()) out.push({ text: text.trim(), piped })
    text = ""
    piped = next
  }
  // Where the quoted text or `(…)` that starts at `from` ends.
  const skip = (from: number): number => {
    const open = script[from]!
    let index = from + 1
    for (; index < script.length; index++) {
      const char = script[index]!
      if (char === "\\" && open !== "'") index++
      else if (char === (open === "(" ? ")" : open)) return index + 1
      else if (open === "(" && /['"(`]/.test(char)) index = skip(index) - 1
      else if (open === '"' && char === "$" && script[index + 1] === "(") index = skip(index + 1) - 1
    }
    return index
  }
  while (at < script.length) {
    const rest = script.slice(at, at + 3)
    const char = rest[0]!
    if (char === "\\") {
      text += rest[1] === "\n" ? " " : rest.slice(0, 2)
      at += 2
    } else if (/['"`]/.test(char) || /^[$<>]\(/.test(rest)) {
      const until = skip(/['"`]/.test(char) ? at : at + 1)
      text += script.slice(at, until)
      at = until
    } else if (char === "#" && /(^|\s)$/.test(text)) {
      const line = script.indexOf("\n", at)
      at = line === -1 ? script.length : line
    } else if (rest.startsWith("<<") && rest !== "<<<") {
      const tag = /^<<-?\s*(['"]?)([\w.-]+)\1/.exec(script.slice(at, at + 200))
      if (tag) tags.push(tag[2]!)
      at += tag?.[0].length ?? 2
    } else if (char === ">" || char === "<" || rest.startsWith("&>")) {
      text = text.replace(/(^|\s)\d$/, "$1")
      at += /^(?:<<<|&?>>?|<)&?[ \t]*/.exec(script.slice(at, at + 40))![0].length
      while (at < script.length && !/[\s;|&<>()]/.test(script[at]!)) at = /['"`]/.test(script[at]!) ? skip(at) : at + 1
    } else if (rest.startsWith("&&") || rest.startsWith("||")) {
      end(false)
      at += 2
    } else if (char === "|") {
      end(true)
      at += rest[1] === "&" ? 2 : 1
    } else if (char === "\n") {
      end(false)
      at++
      for (const tag of tags.splice(0)) {
        const close = new RegExp(`^\\s*${RegExp.escape(tag)}[ \\t]*$`, "m").exec(script.slice(at))
        at = close ? at + close.index + close[0].length : script.length
      }
    } else if (/[;&()]/.test(char)) {
      end(false)
      at++
    } else {
      text += char
      at++
    }
  }
  end(false)
  return out
}

/** What a command is called: `git push`, `bun test`, `./x check`. Nothing for a loop's own words or a variable. */
function called(command: string): string | undefined {
  const parts: string[] = command.match(WORD) ?? []
  while (parts.length > 0 && (KEYWORDS.has(parts[0]!) || /^\w+\+?=/.test(parts[0]!))) parts.shift()
  if (/^(for|case|function)$/.test(parts[0] ?? "")) return
  if (parts[0] === "timeout") parts.splice(0, parts.findIndex((part) => /^\d/.test(part)) + 1 || 1)
  const program = parts.shift()?.replace(/^(['"])(.*)\1$/, "$2")
  if (!program || !/^[\w./~+@[\]:][\w./~+@[\]:-]*$/.test(program)) return
  const local = /^\.\.?\//.test(program)
  const base = local ? program : program.split("/").at(-1)!
  if (!local && !TWO_WORDS.has(base)) return base
  // The value of a flag such as `git -C dir` is not what it does.
  const args = parts.filter((part, index) => !part.startsWith("-") && !/^-[CR]$/.test(parts[index - 1] ?? ""))
  const plain = args.slice(0, base === "gh" || args[0] === "run" ? 2 : 1)
  const until = plain.findIndex((part) => !/^[a-z][\w:-]*$/.test(part))
  return [base, ...plain.slice(0, until === -1 ? undefined : until)].join(" ")
}

/** The programs that scripts run, each once, with the ones that only look at something last. */
export function programs(scripts: string[]): string[] {
  const found = new Set(
    scripts.flatMap((script) =>
      commands(script).flatMap((command) => (command.piped ? [] : (called(command.text) ?? []))),
    ),
  )
  const shown = [...found].filter((name) => !SETUP.has(name))
  if (shown.length === 0) return [...found].slice(0, 1)
  return [...shown.filter((name) => !LOOKS.has(name)), ...shown.filter((name) => LOOKS.has(name))]
}

/** What a script does on one line: its own commands, without setup, looking around, pipes and redirects. */
export function headline(script: string): string {
  const own = commands(script).filter((command) => {
    const name = called(command.text)
    return !command.piped && name && !SETUP.has(name) && !LOOKS.has(name)
  })
  const text =
    own.length > 0
      ? own.map((command) => command.text.replace(/^(?:(?:do|then|else|if|while|until|!|\{)\s+)+/, "")).join("; ")
      : script.trim()
  return text.replace(/\s*\n\s*/g, " ")
}

/** Whether ending with 1 is an answer of the script's last command, such as a grep that found nothing. */
export function answersNo(script: string): boolean {
  return ASKS.has(called(commands(script).at(-1)?.text ?? "") ?? "")
}

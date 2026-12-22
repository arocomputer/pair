// Builds `dist/mini`, one executable for this machine with everything in it except OpenCode.
import { createSolidTransformPlugin } from "@opentui/solid/bun-plugin"

const result = await Bun.build({
  entrypoints: ["src/cli.ts"],
  plugins: [createSolidTransformPlugin()],
  conditions: ["bun"],
  minify: true,
  // Both are for a fast start: the code is compiled ahead, and only what a start needs is loaded.
  format: "esm",
  bytecode: true,
  splitting: true,
  // OpenTUI names its library for both Linux C libraries, and only this machine's is installed.
  define: { "process.env.OPENTUI_LIBC": JSON.stringify(process.env.OPENTUI_LIBC ?? "glibc") },
  compile: { outfile: "dist/mini", autoloadBunfig: false, autoloadDotenv: false },
})
if (!result.success) throw new AggregateError(result.logs, "Build failed")

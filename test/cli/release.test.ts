// Pair's own updates, installed by the real `install.sh` from releases served here.
import { afterEach, expect, test } from "bun:test"
import { chmod, mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { createReleases } from "../../src/cli/release"
import { tmpdir } from "../fixture/folder"

const before = process.env.PAIR_RELEASES
afterEach(() => {
  if (before === undefined) delete process.env.PAIR_RELEASES
  else process.env.PAIR_RELEASES = before
})

async function fakePair(folder: string, version: string) {
  await mkdir(folder, { recursive: true })
  const file = path.join(folder, "pair")
  await writeFile(file, `#!/bin/sh\necho ${version}\n`)
  await chmod(file, 0o755)
  return file
}

/** Serves `latest` as the only release, for this machine. */
async function serve(folder: string, latest: string) {
  const arch = process.arch === "x64" ? "amd64" : process.arch
  const archive = `pair_v${latest}_${process.platform}_${arch}.tar.gz`
  await fakePair(path.join(folder, "release"), latest)
  Bun.spawnSync(["tar", "-czf", path.join(folder, archive), "-C", path.join(folder, "release"), "pair"])
  const sum = new Bun.CryptoHasher("sha256").update(await Bun.file(path.join(folder, archive)).bytes()).digest("hex")
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const name = path.basename(new URL(request.url).pathname)
      if (name === "latest") return Response.redirect(`/tag/v${latest}`)
      if (name === "checksums.txt") return new Response(`${sum}  ${archive}\n`)
      if (name === archive) return new Response(Bun.file(path.join(folder, archive)))
      return new Response("")
    },
  })
  process.env.PAIR_RELEASES = `http://127.0.0.1:${server.port}`
  return server
}

test("a newer release installs over the running one, which then only needs a restart", async () => {
  await using folder = await tmpdir()
  await using _server = await serve(folder.path, "0.2.0")
  const program = await fakePair(path.join(folder.path, "bin"), "0.1.0")
  const releases = createReleases({ version: "0.1.0", program })
  expect(await releases.check()).toEqual({ program: "Pair", from: "0.1.0", to: "0.2.0", installed: false })
  expect(await releases.install("0.2.0")).toBe("0.2.0")
  expect(await releases.check()).toEqual({ program: "Pair", from: "0.1.0", to: "0.2.0", installed: true })
})

test("an older release and a checkout's build offer nothing", async () => {
  await using folder = await tmpdir()
  await using _server = await serve(folder.path, "0.2.0")
  const program = await fakePair(path.join(folder.path, "bin"), "0.3.0")
  expect(await createReleases({ version: "0.3.0", program }).check()).toBeUndefined()
  expect(await createReleases({ version: "0.1.0-dev", program }).check()).toBeUndefined()
})

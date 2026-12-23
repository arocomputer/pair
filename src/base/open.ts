// Open a link in the browser: the one `$BROWSER` names, which over SSH may be the one on your own computer, or the system's.
import { openUrl } from "@opencode/util/open"

export async function openLink(url: string, browser = process.env.BROWSER): Promise<void> {
  // A list, or a command with arguments, is for `xdg-open` to read.
  if (!browser || /[\s:%]/.test(browser) || !/^https?:\/\//.test(url)) {
    await openUrl(url)
    return
  }
  const program = Bun.spawn([browser, new URL(url).href], { stdio: ["ignore", "ignore", "ignore"] })
  program.unref()
  // A browser may run for as long as it is open. One that can't open the link says so at once.
  const code = await Promise.race([program.exited, Bun.sleep(1000).then(() => 0)])
  if (code !== 0) throw new Error(`${browser} could not open ${url}`)
}

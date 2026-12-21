import { afterEach, describe, expect, mock, spyOn, test } from "bun:test"
import { OpenCode } from "@opencode/client/promise"
import { resolveSettings, resolveModelInfo, resolveConfig } from "../../src/runtime/boot"
import { catalogModel, catalogProvider } from "../fixture/catalog"
import { testConfig } from "../fixture/config"

describe("run runtime boot", () => {
  afterEach(() => {
    mock.restore()
  })

  test("falls back to default keys when config load fails", async () => {
    const result = await resolveConfig(Promise.reject(new Error("boom")))

    expect(result.keybinds.get("leader")?.[0]?.key).toBe("ctrl+x")
    expect(result.leader.timeout).toBe(2000)
    expect(result.keybinds.get("command.palette.show")?.[0]?.key).toBe("ctrl+p,ctrl+shift+p,super+k")
    expect(result.keybinds.get("variant.cycle")?.[0]?.key).toBe("ctrl+t")
    expect(result.keybinds.get("session.interrupt")?.[0]?.key).toBe("escape")
    expect(result.keybinds.get("prompt.history.previous")?.[0]?.key).toBe("up")
    expect(result.keybinds.get("prompt.history.next")?.[0]?.key).toBe("down")
    expect(result.keybinds.get("prompt.clear")?.[0]?.key).toBe("ctrl+c")
    expect(result.keybinds.get("app.clear")?.[0]?.key).toBe("ctrl+l")
    expect(result.keybinds.get("input.submit")?.[0]?.key).toBe("return")
    expect(result.keybinds.get("input.newline")?.[0]?.key).toBe("shift+return,ctrl+return,alt+return,ctrl+j")
    expect(result.keybinds.get("prompt.queue")?.[0]?.key).toBe("<leader>return")
  })

  test("preserves shared config while resolving independent Pair defaults", async () => {
    const result = await resolveConfig(
      testConfig({
        theme: { mode: "light" },
        leader: { timeout: 450 },
        cursor: { style: "underline", blinking: false },
      }),
    )

    expect(result.theme).toEqual({ mode: "light", name: "opencode-classic" })
    expect(result.leader.timeout).toBe(450)
    expect(result.cursor).toEqual({ style: "underline", blinking: false })
    expect(resolveSettings(result)).toEqual({
      thinking: "show",
      tools: "show",
      shell_output: "hide",
      turn_summary: "show",
      footer: "show",
      splash: "show",
      work_spinner: "block-soft-slide",
      mono: false,
      fullscreen: false,
    })
    expect(
      resolveSettings({
        mini: {
          thinking: "show",
          tools: "hide",
          shell_output: "show",
          turn_summary: "hide",
          footer: "hide",
          splash: "hide",
          work_spinner: "block-low-comet",
          mono: true,
          fullscreen: false,
        },
      }),
    ).toEqual({
      thinking: "show",
      tools: "hide",
      shell_output: "show",
      turn_summary: "hide",
      footer: "hide",
      splash: "hide",
      work_spinner: "block-low-comet",
      mono: true,
      fullscreen: false,
    })
  })

  test("loads v2 providers and models for model selector data", async () => {
    const sdk = OpenCode.make({ baseUrl: "https://opencode.test" })
    const location = { directory: "/workspace", project: { id: "proj_1", directory: "/workspace" } }
    const providerList = spyOn(sdk.provider, "list").mockResolvedValue({
      location,
      data: [catalogProvider("openai", "OpenAI")],
    } as never)
    spyOn(sdk.model, "list").mockResolvedValue({
      location,
      data: [catalogModel({ id: "gpt-5", providerID: "openai", variants: ["high", "minimal"] })],
    } as never)

    await expect(resolveModelInfo(sdk, { directory: "/workspace" })).resolves.toEqual({
      providers: [
        {
          id: "openai",
          name: "OpenAI",
          models: {
            "gpt-5": {
              name: "gpt-5",
              cost: {
                input: 0,
              },
              limit: {
                context: 128_000,
              },
              status: "active",
              variants: {
                high: {},
                minimal: {},
              },
            },
          },
        },
      ],
    })
    expect(providerList).toHaveBeenCalledWith({
      location: {
        directory: "/workspace",
      },
    })
  })
})

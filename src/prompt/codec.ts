// Turn a stored prompt back into one that can be edited.
import { type PromptAttachment } from "@opencode/client"
import type { Prompt, PromptInput } from "@opencode/schema"
import { Skill } from "@opencode/schema/skill"
import type { Types } from "effect"

export type EditablePromptInput = Types.DeepMutable<PromptInput.Prompt>

export type ProjectedPrompt = Pick<Prompt, "text" | "agents"> & {
  readonly files?: ReadonlyArray<PromptAttachment>
  readonly skills?: ReadonlyArray<{ readonly id: string; readonly mention?: PromptInput.SkillAttachment["mention"] }>
}

/** A projected prompt as composer input. Files the server kept as `media:<hash>` refs stay refs. */
export function projectedPromptInput(input: ProjectedPrompt): EditablePromptInput {
  return {
    text: input.text,
    files: input.files?.map((file) => ({
      uri:
        file.source.type === "uri"
          ? file.source.uri
          : "uri" in file
            ? file.uri
            : `data:${file.mime};base64,${file.data}`,
      name: file.name,
      description: file.description,
      mention: file.mention ? { ...file.mention } : undefined,
    })),
    agents: input.agents?.map((agent) => ({
      name: agent.name,
      mention: agent.mention ? { ...agent.mention } : undefined,
    })),
    skills: input.skills?.map((skill) => ({
      id: Skill.ID.make(skill.id),
      mention: skill.mention ? { ...skill.mention } : undefined,
    })),
  }
}

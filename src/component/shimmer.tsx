/** @jsxImportSource @opentui/solid */
// Text with a light moving across it, for work in progress. From OpenCode's `shimmer-text.tsx` and `masked-text.ts`.
import {
  OptimizedBuffer,
  RGBA,
  TargetChannel,
  TextRenderable,
  type RenderContext,
  type TextOptions,
} from "@opentui/core"
import { extend, type JSX } from "@opentui/solid"
import { splitProps } from "solid-js"

const DURATION = 1200
const TRANSPARENT = RGBA.fromValues(0, 0, 0, 0)
const CONTINUATION = 0xc0000000 | 0

const clamp = (value: number) => Math.max(0, Math.min(1, value))
const smootherstep = (value: number) => value * value * value * (value * (value * 6 - 15) + 10)
const intensityAt = (index: number, front: number, head: number, tail: number) =>
  front < index ? smootherstep(clamp(1 + (front - index) / head)) : smootherstep(clamp(1 - (front - index) / tail))
const coast = (value: number) => {
  const ramp = 0.2
  if (value < ramp) return (value * value) / (2 * ramp * (1 - ramp))
  if (value > 1 - ramp) return 1 - ((1 - value) * (1 - value)) / (2 * ramp * (1 - ramp))
  return (value - ramp / 2) / (1 - ramp)
}

class ShimmerTextRenderable extends TextRenderable {
  private matrix = new Float32Array(16)
  private mask = new Float32Array(0)
  private scratch: OptimizedBuffer | undefined
  private elapsed = 0

  constructor(ctx: RenderContext, options: TextOptions & { shimmer: RGBA }) {
    super(ctx, options)
    this.matrix[15] = 1
    if (options.shimmer) this.shimmer = options.shimmer
    // Ticks on the renderer's shared clock, and only while drawn.
    this.animationFps = 60
  }

  set shimmer(value: RGBA) {
    this.matrix[3] = value.r
    this.matrix[7] = value.g
    this.matrix[11] = value.b
    this.requestRender()
  }

  protected override onAnimationTick(deltaTime: number) {
    this.elapsed = (this.elapsed + deltaTime) % DURATION
    this.requestRender()
  }

  protected override renderSelf(buffer: OptimizedBuffer) {
    if (!this.visible || this.isDestroyed || !(this.width > 0) || !(this.height > 0)) return
    this.scratch ??= OptimizedBuffer.create(this.width, this.height, this._ctx.widthMethod, {
      owner: this._ctx.nativeScene,
      respectAlpha: true,
    })
    if (this.scratch.width !== this.width || this.scratch.height !== this.height)
      this.scratch.resize(this.width, this.height)
    this.scratch.clear(TRANSPARENT)
    this.drawToBuffer(this.scratch, 0, 0)
    this.scratch.withBuffers((cells) => {
      const size = this.width * this.height
      if (this.mask.length !== size * 3) this.mask = new Float32Array(size * 3)
      const last = cells.char.reduce(
        (end, char, cell) => (char === 32 || char === 0 ? end : Math.max(end, cell % this.width)),
        0,
      )
      const front = -4 + coast(this.elapsed / DURATION) * (last + 23)
      let strength = 0
      for (let cell = 0; cell < size; cell++) {
        const column = cell % this.width
        // The second half of a wide character keeps the first half's light.
        if ((cells.char[cell]! & CONTINUATION) !== CONTINUATION) strength = intensityAt(column, front, 4, 18)
        this.mask[cell * 3] = column
        this.mask[cell * 3 + 1] = Math.floor(cell / this.width)
        this.mask[cell * 3 + 2] = strength
      }
    })
    this.scratch.colorMatrix(this.matrix, this.mask, 1, TargetChannel.FG)
    buffer.drawFrameBuffer(this.screenX, this.screenY, this.scratch)
  }

  protected override destroySelf() {
    this.scratch?.destroy()
    this.scratch = undefined
    super.destroySelf()
  }
}

extend({ shimmer_text: ShimmerTextRenderable })

declare module "@opentui/solid" {
  interface OpenTUIComponents {
    shimmer_text: typeof ShimmerTextRenderable
  }
}

/** `fg` is the resting colour and `shimmer` the light. */
export function ShimmerText(props: Omit<JSX.IntrinsicElements["text"], "ref"> & { shimmer: RGBA }) {
  const [local, text] = splitProps(props, ["shimmer"])
  return <shimmer_text {...text} shimmer={local.shimmer} />
}

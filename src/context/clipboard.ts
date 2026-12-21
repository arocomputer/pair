// What a clipboard can do.
export type ClipboardContent = Readonly<{ data: string; mime: string }>
export type ClipboardService = Readonly<{
  read(): Promise<ClipboardContent | undefined>
  write(text: string): Promise<void>
}>

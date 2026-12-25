/** Browser file I/O: fetch/Blob → download, and an `<input type="file">` picker. */

export interface SaveOptions {
  defaultName: string
}

function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}

/** Fetch a backend GET and download it. Resolves true (kept for call-site parity). */
export async function saveUrlAs(url: string, options: SaveOptions): Promise<boolean> {
  const resp = await fetch(url)
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
  downloadBlob(await resp.blob(), options.defaultName)
  return true
}

/** Download data as a file. Resolves true (kept for call-site parity). */
export async function saveFile(options: {
  data: Blob | string
  defaultName: string
}): Promise<boolean> {
  const { data, defaultName } = options
  downloadBlob(typeof data === 'string' ? new Blob([data]) : data, defaultName)
  return true
}

/** Ask for a file through a hidden `<input type="file">`. */
export function pickFile(options?: {
  accept?: string
  multiple?: boolean
}): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    if (options?.accept) input.accept = options.accept
    if (options?.multiple) input.multiple = true
    input.onchange = () => resolve(input.files?.[0] ?? null)
    input.click()
  })
}

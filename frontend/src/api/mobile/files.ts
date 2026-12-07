// FormData ↔ bytes adaptation for the mobile transport.
//
// Desktop uploads go through HTTP multipart; on mobile the body crosses the
// IPC boundary as structured JSON (Tauri v2 passes ArrayBuffer payloads as
// raw bytes when a Rust command takes Vec<u8>).

export interface UploadFile {
  filename: string
  mime: string
  bytes: Uint8Array
}

/** Extract uploaded file(s) from a FormData body (P2: media/recording
 *  uploads). Non-file entries come back as fields. */
export async function formDataToUpload(
  formData: FormData,
): Promise<{ files: UploadFile[]; fields: Record<string, string> }> {
  const files: UploadFile[] = []
  const fields: Record<string, string> = {}
  for (const [key, value] of formData.entries()) {
    if (value instanceof File) {
      files.push({
        filename: value.name,
        mime: value.type,
        bytes: new Uint8Array(await value.arrayBuffer()),
      })
    } else {
      fields[key] = String(value)
    }
  }
  return { files, fields }
}

/** Base64 for the IPC boundary: a JSON number array would be ~4× the
 *  bytes for a phone photo. Chunked so String.fromCharCode never gets
 *  more arguments than the engine allows. */
export function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, i + step))
  }
  return btoa(bin)
}

/** Rehydrate a binary command response as a Blob (P2: media/file reads). */
export function bytesToBlob(bytes: Uint8Array, mime: string): Blob {
  return new Blob([bytes.slice().buffer as ArrayBuffer], { type: mime })
}

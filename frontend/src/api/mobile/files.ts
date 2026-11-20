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

/** Rehydrate a binary command response as a Blob (P2: media/file reads). */
export function bytesToBlob(bytes: Uint8Array, mime: string): Blob {
  return new Blob([bytes.slice().buffer as ArrayBuffer], { type: mime })
}

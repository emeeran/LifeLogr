/** `media_type` is a category ("video") from the API, or a MIME type for media
 *  embedded in a body. Images: `isImageType` in composables/useFormat. */
export const isVideo = (t: string) => t === 'video' || t.startsWith('video/')
export const isAudio = (t: string) => t === 'audio' || t.startsWith('audio/')

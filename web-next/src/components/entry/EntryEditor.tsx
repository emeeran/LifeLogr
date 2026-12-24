import { useImperativeHandle } from 'react'
import Placeholder from '../Placeholder'
import type { EntryEditorProps } from './entryEditorHandle'

/** PLACEHOLDER — replaced by the port of entry/EntryEditor.vue. Props and handle
 *  are the real contract AppShell uses. */
export default function EntryEditor({ ref }: EntryEditorProps) {
  useImperativeHandle(ref, () => ({
    save: async () => true,
    appendTextWithOcr: () => false,
    removeAttachment: () => {},
    loadAttachments: () => {},
    triggerFileInput: () => {},
    openViewer: () => {},
    getSelection: () => '',
    applyToSelection: () => {},
  }))
  return <Placeholder name="EntryEditor" />
}

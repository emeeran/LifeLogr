/**
 * WhatsNewDialog — first-run "what changed" modal, shown once per version
 * upgrade. The full, browsable changelog now lives in the About settings tab;
 * this dialog is a lightweight welcome that marks the version seen.
 *
 * The shell mounts it only while it is open (so the chunk embedding the
 * changelog is not fetched at every startup) — hence `appear` on the fade,
 * which has to run on this component's first render.
 */
import { useMemo } from 'react'
import { Sparkles, X } from 'lucide-react'
import { useUpdateChecker } from '../../../composables/useUpdateChecker'
import { latestReleasedSection } from '../../../utils/changelog'
import changelogRaw from '../../../utils/changelogRaw'
import { onSelf } from '../../../utils/events'
import { renderMarkdown } from '../../../utils/markdown'
import { APP_VERSION } from '../../../version'
import Transition from '../../common/Transition'
import './WhatsNewDialog.css'

export interface WhatsNewDialogProps {
  modelValue: boolean
  onUpdateModelValue?: (value: boolean) => void
}

export default function WhatsNewDialog({ modelValue, onUpdateModelValue }: WhatsNewDialogProps) {
  const { markCurrentVersionSeen } = useUpdateChecker()

  /** Latest *released* version's section — never the [Unreleased] bucket.
   *  Falls back to a one-liner rather than dumping the raw changelog. */
  const latestNotes = useMemo(
    () => renderMarkdown(latestReleasedSection(changelogRaw) ?? 'Bug fixes and polish.'),
    [],
  )

  function close() {
    markCurrentVersionSeen()
    onUpdateModelValue?.(false)
  }

  return (
    <Transition name="whats-new-fade" appear show={modelValue}>
      <div
        className="whats-new-dialog fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        onClick={onSelf(close)}
      >
        <div className="bg-surface rounded-lg shadow-xl w-full max-w-lg border border-border">
          <div className="flex items-center gap-2 px-4 py-3 border-b border-border">
            <Sparkles size={16} className="text-accent" />
            <h3 className="text-sm font-semibold text-text-primary">
              Welcome to LifeSuvadi v{APP_VERSION}
            </h3>
            <button
              className="ml-auto p-1 rounded hover:bg-surface-hover text-text-muted cursor-pointer"
              aria-label="Close"
              onClick={close}
            >
              <X size={14} />
            </button>
          </div>
          <div
            className="changelog markdown-body px-4 py-3 max-h-[60vh] overflow-y-auto text-[12px] text-text-secondary"
            dangerouslySetInnerHTML={{ __html: latestNotes }}
          />
          <div className="flex justify-end px-4 py-3 border-t border-border">
            <button
              className="px-3 py-1.5 rounded-md bg-accent text-white text-xs font-medium cursor-pointer hover:bg-accent-hover transition-colors"
              onClick={close}
            >
              Got it
            </button>
          </div>
        </div>
      </div>
    </Transition>
  )
}

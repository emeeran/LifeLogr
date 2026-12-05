/**
 * Masked dd-mm-yyyy date input mirrored to an ISO date ref — the journal's
 * date display standard. The ISO ref stays the API contract; `dateDisplay` is
 * what the user edits.
 */
import { nextTick, ref, type Ref } from 'vue'
import { isoToDDMMYYYYInput, maskDDMMYYYY, parseDDMMYYYY } from './useFormat'

/**
 * Caret mapping for the masked input.
 *
 * Returns the offset in `masked` that sits right after its `digitsBefore`-th
 * digit: the caret keeps the same count of digits before it, so editing a
 * middle digit (the month) no longer jumps to the end. Clamped to the string:
 * more digits before the caret than the mask kept (overlong input is dropped
 * by maskDDMMYYYY) parks at the end.
 */
export function maskedDateCaret(masked: string, digitsBefore: number): number {
  if (digitsBefore <= 0) return 0
  let seen = 0
  for (let i = 0; i < masked.length; i++) {
    if (/\d/.test(masked[i])) {
      seen++
      if (seen === digitsBefore) return i + 1
    }
  }
  return masked.length
}

export function useMaskedDateInput(isoDate: Ref<string>) {
  const dateDisplay = ref('')
  const dateInvalid = ref(false)

  /** Keep the dd-mm-yyyy mask while typing (maskDDMMYYYY) and mirror to ISO. */
  function onDateInput(e: Event) {
    const el = e.target as HTMLInputElement
    const masked = maskDDMMYYYY(el.value)
    // Digits before the caret in the raw value (read BEFORE the mask rewrites
    // el.value): the caret is then placed after the same digit count in the
    // masked text, so editing a middle digit — the month — stays where the
    // edit happened instead of jumping to the end.
    const digitsBefore = el.value
      .slice(0, el.selectionStart ?? el.value.length)
      .replace(/\D/g, '').length
    dateDisplay.value = masked
    nextTick(() => {
      el.selectionStart = el.selectionEnd = maskedDateCaret(masked, digitsBefore)
    })
    const iso = parseDDMMYYYY(masked)
    if (iso) {
      isoDate.value = iso
      dateInvalid.value = false
    } else if (masked.replace(/\D/g, '').length === 8) {
      dateInvalid.value = true // complete but not a real calendar date
    }
  }

  function onDateBlur() {
    const iso = parseDDMMYYYY(dateDisplay.value)
    if (iso) {
      isoDate.value = iso
      dateInvalid.value = false
      dateDisplay.value = isoToDDMMYYYYInput(iso)
    } else if (dateDisplay.value.trim()) {
      dateInvalid.value = true
    } else {
      dateInvalid.value = false
    }
  }

  /** Programmatic setter (load paths): keep the mask in sync. */
  function setDate(iso: string) {
    isoDate.value = iso
    dateDisplay.value = isoToDDMMYYYYInput(iso)
    dateInvalid.value = false
  }

  return { dateDisplay, dateInvalid, onDateInput, onDateBlur, setDate }
}

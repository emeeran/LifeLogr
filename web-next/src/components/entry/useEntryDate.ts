import { useState, type ChangeEvent } from 'react'
import {
  isoToDDMMYYYYInput,
  maskDDMMYYYY,
  parseDDMMYYYY,
} from '../../composables/useFormat'
import { useStableCallback } from '../../composables/useStableCallback'
import { useStateRef } from '../../composables/useStateRef'
import { maskedDateCaret } from './maskedDateCaret'

/**
 * The entry's date: ISO (the API contract) plus the masked dd-mm-yyyy text the
 * user edits — the journal's date display standard. `onEdit` runs when the user
 * moved the date (typed or picked), not on a programmatic `loadDate`.
 */
export function useEntryDate(onEdit: () => void, nextTick: (fn: () => void) => void) {
  const [entryDate, setEntryDate, entryDateRef] = useStateRef('')
  const [dateDisplay, setDateDisplay] = useState('')
  const [dateInvalid, setDateInvalid, dateInvalidRef] = useStateRef(false)

  /** Take over a parsed typed date. It is an edit like any other: autosave it. */
  function commit(iso: string) {
    const changed = iso !== entryDateRef.current
    setEntryDate(iso)
    setDateInvalid(false)
    if (changed) onEdit()
  }

  /** Keep the dd-mm-yyyy mask while typing (maskDDMMYYYY) and mirror to ISO. */
  function onDateInput(e: ChangeEvent<HTMLInputElement>) {
    const el = e.target
    const masked = maskDDMMYYYY(el.value)
    // Digits before the caret in the raw value (read BEFORE the mask rewrites
    // el.value): the caret is then placed after the same digit count in the
    // masked text, so editing a middle digit — the month — stays where the
    // edit happened instead of jumping to the end.
    const digitsBefore = el.value
      .slice(0, el.selectionStart ?? el.value.length)
      .replace(/\D/g, '').length
    setDateDisplay(masked)
    nextTick(() => {
      el.selectionStart = el.selectionEnd = maskedDateCaret(masked, digitsBefore)
    })
    const iso = parseDDMMYYYY(masked)
    if (iso) commit(iso)
    else if (masked.replace(/\D/g, '').length === 8) {
      setDateInvalid(true) // complete but not a real calendar date
    }
  }

  function onDateBlur() {
    const iso = parseDDMMYYYY(dateDisplay)
    if (iso) {
      commit(iso)
      setDateDisplay(isoToDDMMYYYYInput(iso))
    } else {
      setDateInvalid(dateDisplay.trim() !== '')
    }
  }

  /** Programmatic setter (load paths): keeps the mask in sync. */
  const loadDate = useStableCallback((iso: string) => {
    setEntryDate(iso)
    setDateDisplay(isoToDDMMYYYYInput(iso))
    setDateInvalid(false)
  })

  /** From the date popover. */
  function pickDate(iso: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || iso === entryDateRef.current) return
    loadDate(iso)
    onEdit()
  }

  return {
    entryDate,
    entryDateRef,
    dateDisplay,
    dateInvalid,
    dateInvalidRef,
    setDateInvalid,
    onDateInput,
    onDateBlur,
    loadDate,
    pickDate,
  }
}

export type EntryDate = ReturnType<typeof useEntryDate>

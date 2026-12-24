/**
 * Caret mapping for the masked dd-mm-yyyy date input (see useEntryDate).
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

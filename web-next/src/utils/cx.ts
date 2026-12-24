/**
 * `cx(...)` — join class names (the `:class` array/object syntax of the Vue
 * source). Plain clsx on purpose: the kit's `cn` runs tailwind-merge, which
 * drops "conflicting" utilities and so would change class lists that must stay
 * identical to the original markup.
 */
export { clsx as cx, type ClassValue } from 'clsx'

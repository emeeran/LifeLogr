import { createContext } from 'react'

/** The setting key a settings-search jump is currently highlighting; provided
 *  by SettingsView, read by every SettingsSection. */
export const SettingsHighlightContext = createContext<string | null>(null)

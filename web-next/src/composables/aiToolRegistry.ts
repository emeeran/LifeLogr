/**
 * PLACEHOLDER (editor core) — only the types the shared layer needs. The editor
 * agent replaces this file with the full registry from the Vue source.
 */
export interface AiToolDef {
  id: string
  endpoint: string
  resultField: string
  kind?: 'grammar'
  param?: { name: string; bodyKey: string; options: readonly string[]; default: string }
}

export interface AiEntryContext {
  date: string | null
  title: string | null
  mood: string | null
  tags: string[]
}

export interface AiTruncation {
  sent: number
  total: number
}

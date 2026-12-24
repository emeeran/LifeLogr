/**
 * The settings-search index: a list of {tab, label, keywords}. It drives the
 * tab filter and "jump to + highlight" in SettingsView; `label` matches the
 * `settingKey` of the section to pulse, where there is one.
 */
export interface SearchEntry {
  tab: string
  label: string
  keywords: string[]
}

export const SEARCH_INDEX: SearchEntry[] = [
  // ── Appearance ──
  {
    tab: 'appearance',
    label: 'Appearance',
    keywords: [
      'appearance',
      'dark mode',
      'theme',
      'font',
      'font family',
      'font size',
      'look',
      'night',
    ],
  },
  {
    tab: 'appearance',
    label: 'Dark mode',
    keywords: ['dark mode', 'dark', 'light', 'theme'],
  },
  {
    tab: 'appearance',
    label: 'Font family',
    keywords: ['font', 'font family', 'typeface'],
  },
  {
    tab: 'appearance',
    label: 'Font size',
    keywords: ['font size', 'text size'],
  },
  {
    tab: 'appearance',
    label: 'Auto-save',
    keywords: ['autosave', 'auto-save', 'save', 'interval'],
  },
  {
    tab: 'appearance',
    label: 'OCR language',
    keywords: ['ocr', 'image text', 'language'],
  },
  {
    tab: 'appearance',
    label: 'Default title',
    keywords: ['default title', 'title'],
  },
  {
    tab: 'appearance',
    label: 'Search mode',
    keywords: ['search mode', 'hybrid', 'keyword', 'semantic'],
  },
  {
    tab: 'appearance',
    label: 'Default template',
    keywords: ['template', 'default template'],
  },
  {
    tab: 'appearance',
    label: 'Keyboard shortcuts',
    keywords: ['shortcut', 'keyboard', 'hotkey'],
  },

  // ── AI ──
  {
    tab: 'ai',
    label: 'Ollama URL',
    keywords: ['ollama', 'url', 'connection', 'ai url'],
  },
  {
    tab: 'ai',
    label: 'Chat model',
    keywords: ['chat model', 'model', 'llama'],
  },
  {
    tab: 'ai',
    label: 'Embedding model',
    keywords: ['embedding', 'embed', 'nomic', 'semantic model'],
  },
  { tab: 'ai', label: 'Embeddings', keywords: ['embeddings', 'vector'] },
  {
    tab: 'ai',
    label: 'Tag suggestions',
    keywords: ['tag suggestions', 'auto tag', 'tags'],
  },
  { tab: 'ai', label: 'Sentiment analysis', keywords: ['sentiment', 'mood'] },
  {
    tab: 'ai',
    label: 'Summarization',
    keywords: ['summarization', 'summary', 'summarize'],
  },
  {
    tab: 'ai',
    label: 'Reflection prompts',
    keywords: ['reflection', 'prompts', 'prompt'],
  },
  {
    tab: 'ai',
    label: "Writer's block helper",
    keywords: ['writer block', 'writer', 'block', 'suggestion'],
  },
  {
    tab: 'ai',
    label: 'Pull model',
    keywords: ['pull model', 'download model', 'install model'],
  },
  {
    tab: 'ai',
    label: 'Themes & Insights',
    keywords: ['themes', 'insights', 'patterns'],
  },

  // ── Tags ──
  {
    tab: 'tags',
    label: 'Tags',
    keywords: ['tags', 'tag', 'hashtag', 'rename tag', 'merge tags', 'unused tags', 'labels'],
  },

  // ── Data ──
  {
    tab: 'data',
    label: 'Storage',
    keywords: [
      'storage',
      'disk',
      'database size',
      'usage',
      'entries count',
      'media',
    ],
  },
  {
    tab: 'data',
    label: 'Import entries',
    keywords: [
      'import',
      'import entries',
      'zip',
      'json',
      'html',
      'diarium import',
    ],
  },
  {
    tab: 'data',
    label: 'Export',
    keywords: [
      'export',
      'markdown',
      'pdf',
      'html export',
      'diarium export',
      'backup export',
    ],
  },
  {
    tab: 'data',
    label: 'Remove duplicates',
    keywords: ['duplicate', 'duplicates', 'deduplicate', 'dedupe'],
  },
  {
    tab: 'data',
    label: 'Compact database',
    keywords: ['compact', 'vacuum', 'database maintenance'],
  },
  {
    tab: 'data',
    label: 'System check',
    keywords: ['integrity', 'corrupt', 'check database', 'system check'],
  },
  {
    tab: 'data',
    label: 'Local backup',
    keywords: ['local backup', 'archive', 'tar', 'manual backup'],
  },
  {
    tab: 'data',
    label: 'Scheduled backup',
    keywords: ['auto backup', 'scheduled', 'schedule', 'automatic', 'cron'],
  },
  {
    tab: 'data',
    label: 'Cloud backup',
    keywords: [
      'cloud',
      'google drive',
      'webdav',
      'onedrive',
      'dropbox',
      'nas',
      'sync',
    ],
  },
  {
    tab: 'data',
    label: 'Diagnostics',
    keywords: [
      'diagnostics',
      'health',
      'system status',
      'rebuild index',
      'search index',
    ],
  },

  // ── Sync ──
  {
    tab: 'sync',
    label: 'Sync with mobile',
    keywords: [
      'sync',
      'mobile',
      'phone',
      'device',
      'pair',
      'pairing',
      'lan',
      'local network',
      'devices',
    ],
  },
  {
    tab: 'sync',
    label: 'Allow device sync',
    keywords: ['allow device sync', 'enable sync', 'listener', 'lan', 'sync'],
  },
  {
    tab: 'sync',
    label: 'Paired devices',
    keywords: ['paired devices', 'revoke', 'unpair', 'phone', 'device'],
  },

  // ── Privacy ──
  {
    tab: 'privacy',
    label: 'What leaves your machine',
    keywords: [
      'privacy',
      'leaves device',
      'egress',
      'cloud',
      'data leaves',
      'local',
      'offline',
      'encryption',
      'secret key',
      'what leaves',
    ],
  },
  {
    tab: 'privacy',
    label: 'Weather for geotagged entries',
    keywords: [
      'weather',
      'open-meteo',
      'forecast',
      'geotagged',
      'coordinates',
      'location',
      'privacy',
    ],
  },
  {
    tab: 'privacy',
    label: 'Composer context sidebar',
    keywords: [
      'context',
      'photos',
      'camera roll',
      'calendar',
      'ics',
      'sidebar',
      'local files',
      'privacy',
    ],
  },

  // ── Dedication ──
  {
    tab: 'dedication',
    label: 'Memorial',
    keywords: [
      'dedication',
      'memorial',
      'remembrance',
      'remember',
      'tribute',
      'in loving memory',
      'candle',
      'reflection',
      'in memory',
      'title',
    ],
  },

  // ── About ──
  { tab: 'about', label: 'Version', keywords: ['version', 'about'] },
  {
    tab: 'about',
    label: 'Release notes',
    keywords: ['release notes', 'changelog', "what's new"],
  },
  {
    tab: 'about',
    label: 'Updates',
    keywords: ['update', 'updates', 'check for updates', 'release'],
  },
  {
    tab: 'about',
    label: 'System setup',
    keywords: [
      'system setup',
      'dependencies',
      'ollama install',
      'gstreamer',
      'audio recording',
    ],
  },
  {
    tab: 'about',
    label: 'Reset database',
    keywords: [
      'reset',
      'reset database',
      'erase',
      'danger',
      'clear',
      'delete all',
    ],
  },
]

import { useState } from 'react'
import {
  AlertTriangle,
  Brain,
  Download as DownloadIcon,
  Eye,
  Link,
  Loader,
  RefreshCw,
  Sparkles,
  Wifi,
  WifiOff,
} from 'lucide-react'
import {
  activateProvider,
  aiStatus,
  createProvider,
  deleteProvider,
  getProviderPresets,
  getThemes,
  listProviderModels,
  listProviders,
  previewProviderModels,
  pullModel,
  testProvider,
  updateProvider,
  type AIProvider,
  type AIProviderUpdate,
  type ProviderPreset,
} from '../../../api/ai'
import { ApiError } from '../../../api/client'
import {
  getOllamaModels,
  getSettings,
  updateSettings,
  type AIModelInfo,
  type AISettings,
} from '../../../api/settings'
import { useConfirm } from '../../../composables/useConfirm'
import { useMounted } from '../../../composables/useMounted'
import { useStateRef } from '../../../composables/useStateRef'
import type { ThemeInsight } from '../../../types'
import { cx } from '../../../utils/cx'
import { errorMessage } from '../../../utils/errorMessage'
import AccordionItem from '../shared/AccordionItem'
import SButton from '../shared/SButton'
import SettingGroup from '../shared/SettingGroup'
import SettingRow from '../shared/SettingRow'
import SettingsSection from '../shared/SettingsSection'
import SkeletonCard from '../shared/SkeletonCard'
import type { ToastHandler } from '../shared/toast'
import ToggleSwitch from '../shared/ToggleSwitch'

/** Provider errors arrive as an `ApiError` whose `.detail` is already the
 *  backend's readable message (the client parses it once). This keeps working
 *  for anything else by falling back to the message text. */
function apiErrMsg(e: unknown): string {
  if (e instanceof ApiError && e.detail) return e.detail
  return errorMessage(e)
}

function formatModelSize(bytes: number): string {
  if (!bytes) return ''
  const gb = bytes / 1024 ** 3
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${(bytes / 1024 ** 2).toFixed(0)} MB`
}

// Mirrors backend app.services.ollama_service.is_reasoning_model — reasoning /
// "thinking" models emit long <think> chains and stall every editor AI tool on
// CPU-only machines. We warn (but still allow) when one is selected.
const REASONING_MARKERS = [
  'qwen3',
  'deepseek-r1',
  'qwq',
  'gpt-oss',
  'magistral',
  'openthinker',
  'thinker',
  'reasoning',
  'nemotron',
]
function isReasoningModel(name: string): boolean {
  const lowered = (name ?? '').toLowerCase()
  return REASONING_MARKERS.some((m) => lowered.includes(m))
}

/** True when the configured Ollama URL points somewhere other than this
 *  machine. The backend requires explicit consent for remote hosts because
 *  the URL receives journal text. */
function isRemoteOllama(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return !(
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      /^127\./.test(host) ||
      host === '::1' ||
      host === '[::1]'
    )
  } catch {
    return false
  }
}

const AI_DEFAULTS: AISettings = {
  ollama_model: 'llama3.2:3b',
  ollama_base_url: 'http://localhost:11434',
  ollama_embed_model: 'nomic-embed-text',
  enable_embeddings: true,
  enable_tag_suggestions: true,
  enable_sentiment: true,
  enable_summarization: true,
  enable_reflection_prompts: true,
  enable_writer_block_helper: true,
}

const EMBED_SUGGESTIONS = ['nomic-embed-text', 'mxbai-embed-large', 'all-minilm']

// Feature toggles with descriptions + whether they need the embedding model.
const featureToggles = [
  {
    key: 'enable_embeddings',
    label: 'Embeddings',
    desc: 'Generate vector embeddings. Required for semantic search.',
    needsEmbed: true,
  },
  {
    key: 'enable_tag_suggestions',
    label: 'Tag suggestions',
    desc: 'Suggest tags for entries using the chat model.',
    needsEmbed: false,
  },
  {
    key: 'enable_sentiment',
    label: 'Sentiment analysis',
    desc: 'Score the mood of each entry.',
    needsEmbed: false,
  },
  {
    key: 'enable_summarization',
    label: 'Summarization',
    desc: 'Auto-generate entry summaries.',
    needsEmbed: false,
  },
  {
    key: 'enable_reflection_prompts',
    label: 'Reflection prompts',
    desc: 'Offer writing prompts based on past entries.',
    needsEmbed: false,
  },
  {
    key: 'enable_writer_block_helper',
    label: "Writer's block helper",
    desc: 'Suggest continuations while writing.',
    needsEmbed: false,
  },
] as const

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

const EMPTY_FORM = { name: '', preset: 'openai', base_url: '', model: '', api_key: '' }

export interface AITabProps {
  onToast?: ToastHandler
}

export default function AITab({ onToast }: AITabProps) {
  const { confirm } = useConfirm()

  // ── AI Configuration ──
  const [ai, setAi] = useState<AISettings | null>(null)
  const [ollamaModels, setOllamaModels] = useState<AIModelInfo[]>([])
  const [settingsLoading, setSettingsLoading] = useState(true)
  const [aiSaving, setAiSaving] = useState(false)
  // Dirty state: compare with the last loaded/saved snapshot, so the "Save"
  // affordance shows only when an edit really changes something.
  const [aiSnapshot, setAiSnapshot] = useState('')
  const aiDirty = !!ai && JSON.stringify(ai) !== aiSnapshot

  function patchAi(patch: Partial<AISettings>) {
    setAi((prev) => prev && { ...prev, ...patch })
  }

  async function loadAppSettings() {
    setSettingsLoading(true)
    try {
      const settings = await getSettings()
      setAi(settings.ai)
      setAiSnapshot(JSON.stringify(settings.ai))
    } catch {
      /* ignore */
    } finally {
      setSettingsLoading(false)
    }
  }

  async function loadOllamaModels() {
    try {
      setOllamaModels(await getOllamaModels())
    } catch {
      /* ignore */
    }
  }

  const [modelsRefreshing, setModelsRefreshing] = useState(false)
  async function refreshModels() {
    setModelsRefreshing(true)
    try {
      const models = await getOllamaModels()
      setOllamaModels(models)
      onToast?.('success', `Found ${plural(models.length, 'model')}`)
    } catch (e: unknown) {
      onToast?.('error', `Refresh failed: ${errorMessage(e)}`)
    } finally {
      setModelsRefreshing(false)
    }
  }

  async function saveAISettings() {
    if (!ai) return
    setAiSaving(true)
    try {
      await updateSettings({
        ai,
        // Explicit consent — the backend rejects a remote host without it.
        confirm_remote: isRemoteOllama(ai.ollama_base_url),
      })
      setAiSnapshot(JSON.stringify(ai))
      onToast?.('success', 'AI settings saved')
    } catch (e: unknown) {
      onToast?.('error', `Save failed: ${errorMessage(e)}`)
    } finally {
      setAiSaving(false)
    }
  }

  function resetAIDefaults() {
    if (!ai) return
    patchAi(AI_DEFAULTS)
    onToast?.('success', 'AI settings reset to defaults')
  }

  const availableEmbedModels = [
    ...new Set([
      ...ollamaModels
        .map((m) => m.name)
        .filter((n) => n.includes('embed') || n.includes('e5') || n.includes('minilm')),
      ...EMBED_SUGGESTIONS,
    ]),
  ]

  // ── Connection Test ──
  const [connTesting, setConnTesting] = useState(false)
  const [connOk, setConnOk] = useState<boolean | null>(null)

  async function testConnection() {
    setConnTesting(true)
    setConnOk(null)
    try {
      const res = await aiStatus()
      setConnOk(res.ollama_available)
      if (!res.ollama_available)
        onToast?.('error', `Ollama unavailable: ${res.error ?? 'connection refused'}`)
      else
        onToast?.(
          'success',
          `Connected — ${res.model_name} ${res.model_loaded ? '(loaded)' : '(not loaded)'}`,
        )
    } catch (e: unknown) {
      setConnOk(false)
      onToast?.('error', `Connection failed: ${errorMessage(e)}`)
    } finally {
      setConnTesting(false)
    }
  }

  // ── Pull AI Model ──
  const [pullModelName, setPullModelName] = useState('')
  const [pulling, setPulling] = useState(false)
  const [pullStatus, setPullStatus] = useState('')

  async function handlePullModel() {
    const name = pullModelName.trim()
    if (!name) return
    setPulling(true)
    setPullStatus('Pulling...')
    try {
      await pullModel(name)
      setPullStatus(`Pull started for ${name}`)
      onToast?.('success', `Model pull started: ${name}`)
    } catch (e: unknown) {
      setPullStatus(`Failed: ${errorMessage(e)}`)
      onToast?.('error', `Pull failed: ${errorMessage(e)}`)
    } finally {
      setPulling(false)
    }
  }

  // ── AI Themes & Insights ──
  const [themesMonths, setThemesMonths] = useState(6)
  const [themes, setThemes] = useState<ThemeInsight[]>([])
  const [themesLoading, setThemesLoading] = useState(false)

  async function fetchThemes() {
    setThemesLoading(true)
    try {
      setThemes((await getThemes(themesMonths)).themes)
    } catch (e: unknown) {
      onToast?.('error', `Themes failed: ${errorMessage(e)}`)
    } finally {
      setThemesLoading(false)
    }
  }

  // ── AI providers (cloud, OpenAI-compatible) ──
  const [providers, setProviders] = useState<AIProvider[]>([])
  const [presets, setPresets] = useState<ProviderPreset[]>([])

  // Cloud-egress warning: the active provider (if non-Ollama) receives the text of
  // any entry/note an AI tool runs on — it leaves the device. Surfaced as a banner
  // here and drives the editor "leaves device" badge + the Privacy tab.
  const [cloudWarningDismissed, setCloudWarningDismissed] = useState(false)
  const activeCloudProvider = providers.find((p) => p.is_active && p.preset !== 'ollama')
  const [testingId, setTestingId] = useState<number | null>(null)

  // Shared inline Add/Edit form. `formMode` null = collapsed; "add" = new-provider
  // form; "edit" = editing `editingId`. The same field layout serves both.
  const [formMode, setFormMode] = useState<'add' | 'edit' | null>(null)
  const [editingId, setEditingId, editingIdRef] = useStateRef<number | null>(null)
  const [form, setForm] = useState(EMPTY_FORM)
  const [providerSaving, setProviderSaving] = useState(false)
  const patchForm = (patch: Partial<typeof EMPTY_FORM>) => setForm((f) => ({ ...f, ...patch }))

  // Model selector inside the form: ↻ fetches the provider's real model list
  // (preview endpoint for add-mode, or the saved-key per-id endpoint for edit-mode).
  // "Custom…" drops back to a free-text input for unlisted models.
  const [formModels, setFormModels] = useState<string[]>([])
  const [formModelsLoading, setFormModelsLoading] = useState(false)
  const [formModelCustom, setFormModelCustom] = useState(false)
  // Always include the current model so the select is never blank.
  const formModelOptions =
    form.model && !formModels.includes(form.model) ? [form.model, ...formModels] : formModels

  async function loadProviders() {
    try {
      const [ps, list] = await Promise.all([getProviderPresets(), listProviders()])
      setPresets(ps)
      setProviders(list)
    } catch {
      /* ignore */
    }
  }

  function resetFormModels() {
    setFormModels([])
    setFormModelCustom(false)
  }

  function openAddForm() {
    const p = presets.find((x) => x.key === 'openai') ?? presets[0]
    setForm({
      name: p?.label ?? '',
      preset: p?.key ?? 'openai',
      base_url: p?.base_url ?? '',
      model: p?.model ?? '',
      api_key: '',
    })
    setEditingId(null)
    resetFormModels()
    setFormMode('add')
  }

  function openEditForm(p: AIProvider) {
    setForm({
      name: p.name,
      preset: p.preset,
      base_url: p.base_url,
      model: p.model,
      api_key: '', // never prefill — the key is write-only
    })
    setEditingId(p.id)
    resetFormModels()
    setFormMode('edit')
  }

  function closeForm() {
    setFormMode(null)
    setEditingId(null)
    resetFormModels()
  }

  function onFormPresetChange(preset: string) {
    // Preset is disabled in edit mode, so this only fires when adding.
    const p = presets.find((x) => x.key === preset)
    if (!p) return
    patchForm({
      preset,
      name: form.name || p.label,
      base_url: p.base_url,
      model: p.model,
    })
    resetFormModels()
  }

  async function fetchFormModels() {
    if (!form.base_url) return
    setFormModelsLoading(true)
    try {
      // Edit mode without a freshly-typed key → use the saved key (per-id endpoint).
      // Otherwise (add mode, or edit with a new key) → preview endpoint.
      const models =
        formMode === 'edit' && editingId != null && !form.api_key
          ? await listProviderModels(editingId)
          : await previewProviderModels(form.base_url, form.api_key || undefined)
      setFormModels(models.map((m) => m.id).sort())
      setFormModelCustom(false)
      onToast?.('success', `Found ${plural(models.length, 'model')}`)
    } catch (e) {
      onToast?.('error', `Models: ${apiErrMsg(e)}`)
    } finally {
      setFormModelsLoading(false)
    }
  }

  function onFormModelChange(value: string) {
    if (value === '__custom__') {
      setFormModelCustom(true) // current model stays in the free-text input
      return
    }
    patchForm({ model: value })
  }

  async function saveProvider() {
    setProviderSaving(true)
    try {
      const fields = {
        name: form.name.trim() || form.preset,
        base_url: form.base_url.trim(),
        model: form.model.trim(),
      }
      if (formMode === 'add') {
        await createProvider({
          ...fields,
          preset: form.preset,
          api_key: form.api_key || undefined,
          is_active: providers.length === 0, // first provider auto-activates
        })
        onToast?.('success', 'Provider added')
      } else if (formMode === 'edit' && editingId != null) {
        const patch: AIProviderUpdate = fields
        // Only send the key when the user typed a new one — blank means "keep".
        if (form.api_key) patch.api_key = form.api_key
        await updateProvider(editingId, patch)
        onToast?.('success', 'Provider saved')
      }
      closeForm()
      await loadProviders()
    } catch (e) {
      onToast?.('error', `Save failed: ${apiErrMsg(e)}`)
    } finally {
      setProviderSaving(false)
    }
  }

  async function removeProvider(p: AIProvider) {
    if (
      !(await confirm({
        title: 'Delete provider',
        message: `Delete provider "${p.name}"? This cannot be undone.`,
        confirmLabel: 'Delete',
      }))
    )
      return
    try {
      await deleteProvider(p.id)
      if (editingIdRef.current === p.id) closeForm()
      await loadProviders()
      onToast?.('info', 'Provider removed')
    } catch (e) {
      onToast?.('error', apiErrMsg(e))
    }
  }

  async function toggleActive(p: AIProvider) {
    // Toggle = is_active. Turning the active provider off leaves none active
    // (→ local Ollama fallback); turning one on deactivates the others.
    try {
      if (p.is_active) await updateProvider(p.id, { is_active: false })
      else await activateProvider(p.id)
      await loadProviders()
    } catch (e) {
      onToast?.('error', apiErrMsg(e))
    }
  }

  async function testConn(p: AIProvider) {
    setTestingId(p.id)
    try {
      const r = await testProvider(p.id)
      onToast?.('success', `Connected — ${r.model}`)
    } catch (e) {
      onToast?.('error', `Test failed: ${apiErrMsg(e)}`)
    } finally {
      setTestingId(null)
    }
  }

  useMounted(() => {
    void loadAppSettings()
    void loadOllamaModels()
    void loadProviders()
  })

  return (
    <>
      {activeCloudProvider && !cloudWarningDismissed && (
        <div className="mb-3 flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px] leading-snug text-amber-200">
          <AlertTriangle size={14} className="mt-px shrink-0" />
          <div className="flex-1">
            <strong className="font-medium">Cloud AI is on.</strong> Running any AI tool on an
            entry or note sends its text to <strong>{activeCloudProvider.name}</strong> — it leaves
            your device. Switch the active provider to local Ollama to keep everything on your
            machine. See <em>Privacy</em> for the full picture.
          </div>
          <button
            className="shrink-0 text-amber-200/70 hover:text-amber-200"
            title="Dismiss"
            aria-label="Dismiss cloud provider warning"
            onClick={() => setCloudWarningDismissed(true)}
          >
            ✕
          </button>
        </div>
      )}
      <SettingsSection
        title="AI Providers"
        icon={Sparkles}
        description="Cloud providers (OpenAI-compatible). The first one you add becomes active; Ollama below is the local fallback."
        settingKey="AI Providers"
      >
        {providers.length > 0 ? (
          <div className="space-y-1.5">
            {providers.map((p) => (
              <div
                key={p.id}
                className={cx(
                  'rounded-md bg-surface-hover',
                  formMode === 'edit' && editingId === p.id && 'ring-1 ring-accent/60',
                )}
              >
                <div className="flex items-center gap-2 px-2 py-1.5">
                  <ToggleSwitch
                    modelValue={p.is_active}
                    label={p.is_active ? 'Active — AI tools route here' : 'Set as active'}
                    onUpdateModelValue={() => void toggleActive(p)}
                  />
                  <div className="flex-1 min-w-0">
                    <div className="text-[12px] text-text-primary truncate flex items-center gap-1.5">
                      <span className="truncate">{p.name}</span>
                      {p.is_active && (
                        <span className="shrink-0 text-[9px] px-1 py-px rounded bg-accent/15 text-accent">
                          active
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-text-muted truncate">
                      {p.model} · {p.base_url}
                      {!p.has_key && p.preset !== 'ollama' && <span> · no key</span>}
                    </div>
                  </div>
                  <SButton
                    variant="ghost"
                    size="xs"
                    disabled={testingId === p.id}
                    onClick={() => void testConn(p)}
                  >
                    {testingId === p.id && <Loader size={11} className="animate-spin" />}
                    Test
                  </SButton>
                  <SButton
                    variant="ghost"
                    size="xs"
                    disabled={formMode !== null}
                    title="Edit provider"
                    onClick={() => openEditForm(p)}
                  >
                    Edit
                  </SButton>
                  <SButton
                    variant="ghost"
                    size="xs"
                    className="!text-text-muted hover:!text-danger"
                    title="Delete provider"
                    onClick={() => void removeProvider(p)}
                  >
                    Delete
                  </SButton>
                </div>
              </div>
            ))}
          </div>
        ) : (
          formMode !== 'add' && (
            <p className="text-[11px] text-text-muted">
              No cloud providers — AI tools use local Ollama.
            </p>
          )
        )}

        {/* Shared inline Add / Edit form */}
        {formMode !== null ? (
          <div className="mt-2 space-y-1.5 p-2 rounded-md border border-border">
            <div className="flex items-center gap-1.5 text-[11px] text-text-secondary">
              <Sparkles size={12} />
              {formMode === 'add' ? 'Add provider' : 'Edit provider'}
            </div>
            <div className="flex gap-1.5">
              <select
                value={form.preset}
                className="settings-select flex-1"
                disabled={formMode === 'edit'}
                onChange={(e) => onFormPresetChange(e.target.value)}
              >
                {presets.map((pr) => (
                  <option key={pr.key} value={pr.key}>
                    {pr.label}
                  </option>
                ))}
              </select>
              <input
                value={form.name}
                onChange={(e) => patchForm({ name: e.target.value })}
                placeholder="Name"
                className="settings-input flex-1"
              />
            </div>
            <input
              value={form.base_url}
              onChange={(e) => patchForm({ base_url: e.target.value })}
              placeholder="Base URL (…/v1)"
              className="settings-input w-full"
            />
            {/* Model: dropdown once a list is fetched, else free text. ↻ fetches from the provider. */}
            <div className="flex items-center gap-1.5">
              {formModels.length > 0 && !formModelCustom ? (
                <select
                  className="settings-select flex-1"
                  value={form.model}
                  onChange={(e) => onFormModelChange(e.target.value)}
                >
                  {formModelOptions.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                  <option value="__custom__">Custom…</option>
                </select>
              ) : (
                <input
                  value={form.model}
                  onChange={(e) => patchForm({ model: e.target.value })}
                  placeholder="Model id"
                  className="settings-input flex-1"
                />
              )}
              <SButton
                variant="ghost"
                size="xs"
                disabled={formModelsLoading || !form.base_url}
                title="Fetch available models from provider"
                onClick={fetchFormModels}
              >
                {formModelsLoading ? (
                  <Loader size={12} className="animate-spin" />
                ) : (
                  <RefreshCw size={12} />
                )}
              </SButton>
            </div>
            <input
              value={form.api_key}
              onChange={(e) => patchForm({ api_key: e.target.value })}
              type="password"
              placeholder={
                formMode === 'edit'
                  ? 'API key (leave blank to keep current)'
                  : 'API key (stored encrypted)'
              }
              className="settings-input w-full"
            />
            <div className="flex gap-1.5">
              <SButton
                variant="primary"
                disabled={providerSaving || !form.base_url || !form.model}
                onClick={saveProvider}
              >
                {providerSaving && <Loader size={11} className="animate-spin" />}
                {formMode === 'add' ? 'Add provider' : 'Save'}
              </SButton>
              <SButton variant="ghost" onClick={closeForm}>
                Cancel
              </SButton>
            </div>
          </div>
        ) : (
          <SButton variant="outline" size="xs" icon={Sparkles} onClick={openAddForm}>
            Add provider
          </SButton>
        )}
      </SettingsSection>

      <SettingsSection
        title="AI Configuration"
        icon={Brain}
        description="Local AI model and feature settings"
        settingKey="Ollama URL"
        resetLabel="Reset"
        onReset={resetAIDefaults}
      >
        {settingsLoading ? (
          <SkeletonCard lines={4} />
        ) : (
          ai && (
            <>
              <SettingGroup label="Connection">
                <SettingRow
                  icon={Link}
                  label="Ollama URL"
                  description="Base URL of your local Ollama server."
                >
                  <input
                    value={ai.ollama_base_url}
                    onChange={(e) => patchAi({ ollama_base_url: e.target.value })}
                    placeholder="http://localhost:11434"
                    className="settings-input w-44"
                  />
                </SettingRow>
                <div className="flex items-center gap-2 pl-[31px]">
                  <SButton variant="outline" disabled={connTesting} onClick={testConnection}>
                    {connTesting ? (
                      <Loader size={12} className="animate-spin" />
                    ) : (
                      <Wifi size={12} />
                    )}
                    Test Connection
                  </SButton>
                  {connOk !== null && (
                    <span
                      className={cx(
                        'flex items-center gap-1 text-[11px]',
                        connOk ? 'text-green-400' : 'text-red-400',
                      )}
                    >
                      {connOk ? <Wifi size={11} /> : <WifiOff size={11} />}
                      {connOk ? 'Connected' : 'Unreachable'}
                    </span>
                  )}
                </div>
              </SettingGroup>

              <SettingGroup label="Models">
                <SettingRow
                  icon={Sparkles}
                  label="Chat model"
                  description="Used for suggestions, summaries, and prompts."
                >
                  <select
                    value={ai.ollama_model}
                    onChange={(e) => patchAi({ ollama_model: e.target.value })}
                    className="settings-select max-w-44"
                  >
                    {ollamaModels.map((m) => (
                      <option key={m.name} value={m.name}>
                        {m.name} {m.size ? `(${formatModelSize(m.size)})` : ''}
                      </option>
                    ))}
                    {!ollamaModels.some((m) => m.name === ai.ollama_model) && (
                      <option value={ai.ollama_model}>{ai.ollama_model} (current)</option>
                    )}
                  </select>
                </SettingRow>
                {isReasoningModel(ai.ollama_model) && (
                  <div className="flex items-start gap-1.5 pl-[31px] text-[10.5px] leading-snug text-amber-400">
                    <AlertTriangle size={12} className="shrink-0 mt-px" />
                    <span>
                      Reasoning models (e.g. qwen3, deepseek-r1) can stall or hang on machines
                      without a GPU. For reliable editor AI, use a standard model like{' '}
                      <strong className="font-medium">gemma3:4b</strong> or{' '}
                      <strong className="font-medium">llama3.2:3b</strong>.
                    </span>
                  </div>
                )}
                <SettingRow
                  icon={Eye}
                  label="Embedding model"
                  description="Powers semantic search and similar-entry lookup."
                >
                  <input
                    value={ai.ollama_embed_model}
                    onChange={(e) => patchAi({ ollama_embed_model: e.target.value })}
                    list="embed-models"
                    placeholder="nomic-embed-text"
                    className="settings-input w-44"
                  />
                  <datalist id="embed-models">
                    {availableEmbedModels.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </SettingRow>
                <div className="flex items-center gap-2 pl-[31px]">
                  <SButton
                    variant="ghost"
                    size="xs"
                    disabled={modelsRefreshing}
                    onClick={refreshModels}
                  >
                    {modelsRefreshing ? (
                      <Loader size={11} className="animate-spin" />
                    ) : (
                      <RefreshCw size={11} />
                    )}{' '}
                    Refresh model list
                  </SButton>
                  <span className="text-[10.5px] text-text-muted">
                    {ollamaModels.length} available
                  </span>
                </div>
              </SettingGroup>

              <SettingGroup label="Features">
                {featureToggles.map((f) => (
                  <div key={f.key} className="flex items-start justify-between gap-3 py-1">
                    <div className="flex-1 min-w-0">
                      <div className="text-[12px] text-text-secondary flex items-center gap-1.5">
                        {f.label}
                        {f.needsEmbed && (
                          <span className="text-[9px] px-1 py-px rounded bg-accent/15 text-accent">
                            needs embed
                          </span>
                        )}
                      </div>
                      <p className="text-[10.5px] text-text-muted leading-snug mt-0.5">{f.desc}</p>
                    </div>
                    <ToggleSwitch
                      modelValue={ai[f.key]}
                      onUpdateModelValue={(v) => patchAi({ [f.key]: v })}
                      label={f.label}
                    />
                  </div>
                ))}
              </SettingGroup>

              {/* Save (dirty-aware) */}
              <div className="flex items-center gap-2 pt-1">
                <SButton
                  variant="primary"
                  disabled={aiSaving || !aiDirty}
                  onClick={saveAISettings}
                >
                  {aiSaving && <Loader size={12} className="animate-spin" />} Save AI Settings
                </SButton>
                {aiDirty && (
                  <span className="text-[10.5px] text-amber-500">Unsaved changes</span>
                )}
              </div>

              <SettingGroup label="Download">
                <SettingRow
                  icon={DownloadIcon}
                  label="Pull new model"
                  description="Download a model into your local Ollama."
                >
                  <div className="flex items-center gap-1.5">
                    <input
                      value={pullModelName}
                      onChange={(e) => setPullModelName(e.target.value)}
                      placeholder="e.g. llama3.2:3b"
                      className="settings-input w-44"
                    />
                    <SButton
                      variant="primary"
                      disabled={pulling || !pullModelName.trim()}
                      onClick={handlePullModel}
                    >
                      {pulling && <Loader size={12} className="animate-spin" />} Pull
                    </SButton>
                  </div>
                </SettingRow>
                {pullStatus && (
                  <p className="text-[10.5px] text-text-muted pl-[31px]">{pullStatus}</p>
                )}
              </SettingGroup>
            </>
          )
        )}
      </SettingsSection>

      <AccordionItem
        title="Themes & Insights"
        icon={Brain}
        description="Discover patterns in your journaling"
      >
        <div className="space-y-3">
          <SettingRow label="Analyze journaling themes over">
            <div className="flex items-center gap-1.5">
              <select
                value={themesMonths}
                onChange={(e) => setThemesMonths(Number(e.target.value))}
                className="settings-select w-24"
              >
                {[1, 3, 6, 12, 24].map((m) => (
                  <option key={m} value={m}>
                    {m} month{m > 1 ? 's' : ''}
                  </option>
                ))}
              </select>
              <SButton variant="primary" disabled={themesLoading} onClick={fetchThemes}>
                {themesLoading ? (
                  <Loader size={12} className="animate-spin" />
                ) : (
                  <Sparkles size={12} />
                )}{' '}
                Analyze
              </SButton>
            </div>
          </SettingRow>
          {themes.length > 0 ? (
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {themes.map((t, i) => (
                <div key={i} className="p-2.5 bg-surface-hover rounded-md space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] font-medium text-text-primary">{t.theme}</span>
                    <span className="text-[11px] text-accent">{t.frequency}</span>
                  </div>
                  {t.months_mentioned.length > 0 && (
                    <div className="text-[10px] text-text-muted">
                      Months: {t.months_mentioned.join(', ')}
                    </div>
                  )}
                  {t.insight && (
                    <div className="text-[11px] text-text-secondary">{t.insight}</div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            !themesLoading && (
              <div className="text-center py-3">
                <Sparkles size={18} className="mx-auto text-text-muted mb-1" />
                <p className="text-[11px] text-text-secondary">No theme analysis yet.</p>
                <p className="text-[10px] text-text-muted">
                  Click Analyze to discover patterns in your entries.
                </p>
              </div>
            )
          )}
        </div>
      </AccordionItem>
    </>
  )
}

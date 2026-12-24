export type ToastType = 'success' | 'error' | 'info'

/** `onToast` prop of every tab and panel: SettingsView renders the message. */
export type ToastHandler = (type: ToastType, message: string) => void

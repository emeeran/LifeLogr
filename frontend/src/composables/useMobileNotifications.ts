// Mobile notifications (F4) — the store is the source of truth.
//
// On app start (and after sync runs) the shell asks the core for the notify
// plan: `due` (notify_at passed, unnotified, inside the 24h catch-up grace)
// fires immediately and gets stamped; `upcoming` (next 7 days) is scheduled
// through the notification plugin (AlarmManager-backed). Schedules do not
// survive reboots — the next app start re-arms them from the store, which
// mirrors the desktop's boot re-arm contract at the app level.

import { invoke } from '@tauri-apps/api/core'
import {
  requestPermission,
  isPermissionGranted,
  sendNotification,
  cancelAll,
  Schedule,
} from '@tauri-apps/plugin-notification'
import { isMobile } from '../utils/runtime'

interface NotifyItem {
  id: number
  uuid: string | null
  title: string
  notify_at: string
}

interface NotifyPlan {
  due: NotifyItem[]
  stale: NotifyItem[]
  upcoming: NotifyItem[]
}

/** Re-arm reminders from the store; call on shell mount, focus and sync. */
export async function syncMobileNotifications(): Promise<void> {
  if (!isMobile) return
  try {
    let granted = await isPermissionGranted()
    if (!granted) {
      granted = (await requestPermission()) === 'granted'
    }
    if (!granted) return

    const plan = await invoke<NotifyPlan>('events_notify_plan')

    // Re-arm first (cancelAll would kill just-posted catch-up alerts):
    // schedules die on reboot — rebuild from the store every start.
    await cancelAll()
    for (const ev of plan.upcoming) {
      const when = new Date(ev.notify_at.replace(' ', 'T'))
      if (Number.isNaN(when.getTime()) || when.getTime() < Date.now()) continue
      sendNotification({
        title: ev.title,
        body: 'Upcoming event',
        schedule: Schedule.at(when),
      })
    }

    // Stale (overdue beyond the grace window, unnotified): stamp silently —
    // ancient reminders must neither alert nor re-arm forever.
    if (plan.stale.length > 0) {
      await invoke('events_notify_stamped', { ids: plan.stale.map((e) => e.id) })
    }

    // Catch-up: the grace window's missed reminders fire now, then stamp.
    // sendNotification returns a promise — await it so a failed delivery
    // isn't recorded as sent.
    const delivered: number[] = []
    for (const ev of plan.due) {
      try {
        await sendNotification({ title: ev.title, body: 'Reminder' })
        delivered.push(ev.id)
      } catch {
        // A failed alert stays un-stamped: the next re-arm retries it.
      }
    }
    if (delivered.length > 0) {
      await invoke('events_notify_stamped', { ids: delivered })
    }
  } catch {
    // Notifications are best-effort: a missing permission or a store hiccup
    // must never break the app shell.
  }
}

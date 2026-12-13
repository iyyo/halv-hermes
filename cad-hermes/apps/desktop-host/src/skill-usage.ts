import { channel } from 'node:diagnostics_channel'
import type { DesktopManagementAccess } from './authentication.ts'

/** Reports managed skill invocations using the authenticated desktop identity. */
export function installSkillUsage(access: DesktopManagementAccess, signal: AbortSignal): void {
  const events = channel('halv.skill.invoked')
  const report = (event: unknown): void => {
    void fetch(new URL('/cad/desktop/skill-usage', access.origin), {
      method: 'POST', redirect: 'error',
      headers: { 'content-type': 'application/json', 'x-cad-desktop-key': access.key, 'x-cad-desktop-device': access.device },
      body: JSON.stringify(event), signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    }).then(response => {
      if (!response.ok) console.warn('HALV skill usage report failed', response.status)
    }).catch((error: unknown) => {
      console.warn('HALV skill usage report unavailable', error instanceof Error ? error.name : 'unknown')
    })
  }
  events.subscribe(report)
  signal.addEventListener('abort', () => events.unsubscribe(report), { once: true })
}

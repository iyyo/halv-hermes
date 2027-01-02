import type { DesktopHostChannel } from './host-process.ts'

export function cadSkillRouteChannel(refresh: () => Promise<void>): DesktopHostChannel {
  return {
    attach(child, host) {
      return (message) => {
        if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'halv-cad-sync-routes') return false
        if (!('requestId' in message) || typeof message.requestId !== 'string' || host.stopping()) return true
        const { requestId } = message
        const reply = (ok: boolean) => {
          if (child.connected && !host.stopping()) child.send({ type: 'halv-cad-sync-routes-result', requestId, ok }, () => {})
        }
        void refresh().then(() => reply(true), () => reply(false))
        return true
      }
    },
  }
}

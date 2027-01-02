import type { ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import card from '@deepseek-ai/dsh-client-ui-primitives/src/client/HoverCard.module.css'
import { CadWorkbench } from './cad-workbench.tsx'

interface TaskProps { host: HTMLElement; sessionId: string; workbench: boolean }
interface Mount { root: Root; id: string; node: HTMLElement }

/** Mount in the main conversation body and retain the composer dock in embedded conversations. */
export function mountCadWorkbench(Tasks: ComponentType<TaskProps>) {
  const mounted = new Map<HTMLElement, Mount>()
  const detach = (host: HTMLElement, mount: Mount) => {
    mounted.delete(host)
    mount.root.unmount()
    mount.node.remove()
  }
  const refresh = () => {
    const hosts = new Set(document.querySelectorAll<HTMLElement>('[data-conversation-content]'))
    for (const host of hosts) {
      const id = host.dataset.conversationSession
      const main = host.dataset.conversationVariant === 'main'
      const active = id && host.dataset.contentPhase === 'active'
      const seat = main ? host : host.querySelector('[data-composer-seat]')
      const target = active ? seat : null
      let previous = mounted.get(host)
      if (previous && (previous.node.parentElement !== target || previous.id !== id)) {
        detach(host, previous)
        previous = undefined
      }
      if (!id || !target) continue
      if (previous) continue
      const node = document.createElement('div')
      if (main) node.dataset.halvCadRoot = ''
      else node.className = ['halv-cad-dock', card.preview].join(' ')
      target.prepend(node)
      const root = createRoot(node)
      mounted.set(host, { root, id, node })
      const tasks = <Tasks key={id} host={host} sessionId={id} workbench={main} />
      root.render(main ? <CadWorkbench host={host}>{tasks}</CadWorkbench> : tasks)
    }
    for (const [host, mount] of mounted) if (!hosts.has(host)) detach(host, mount)
  }
  const observer = new MutationObserver(refresh)
  observer.observe(document.body, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['data-conversation-session', 'data-content-phase', 'data-conversation-variant'] })
  refresh()
  return () => {
    observer.disconnect()
    for (const [host, mount] of mounted) detach(host, mount)
  }
}

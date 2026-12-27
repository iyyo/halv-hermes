/** Browser entry for the Web client. */
import '@deepseek-ai/dsh-client-ui-theme/brand-font.css'
import { AppWebEntry, applyIndexInjections, type BootSeams } from '@deepseek-ai/dsh-client-web'

interface DesktopBootGlobal {
  dshDesktopBoot?: {
    failed(message: string): Promise<void>
    ready(): Promise<{ injections: Parameters<typeof applyIndexInjections>[0]; streamBaseUrl: string }>
  }
}
const desktop = (globalThis as DesktopBootGlobal).dshDesktopBoot
function loadDesktopScript(src: string, retries = 1): Promise<void> {
  return new Promise((resolve, reject) => {
    const load = (attempt: number) => {
      const script = document.createElement('script')
      script.async = true
      script.src = src
      script.onload = () => {
        script.remove()
        resolve()
      }
      script.onerror = () => {
        script.remove()
        if (attempt < retries) window.setTimeout(() => { load(attempt + 1) }, 600 * (attempt + 1))
        else reject(new Error(`desktop web: failed to load ${src}`))
      }
      document.head.append(script)
    }
    load(0)
  })
}

// The module system already retries /?? entry bundles. Split chunks use a single direct request.
function loadDesktopBundle(src: string): Promise<void> {
  return loadDesktopScript(src, src.includes('/??') ? 0 : 2)
}
const reportFailure = (reason: unknown): void => {
  if (desktop === undefined) throw reason
  void desktop.failed(reason instanceof Error ? reason.message : String(reason)).catch(console.error)
}

try {
  const el = document.getElementById('root')
  if (el === null) throw new Error('web app: missing #root')
  const entry = new AppWebEntry(el)
  if (desktop !== undefined) {
    const gate = (globalThis as { __DSH_BOOT_READY__?: PromiseWithResolvers<void> }).__DSH_BOOT_READY__
    if (gate === undefined) throw new Error('desktop web: boot readiness is missing')
    // A React root failure after hydration can unmount the workspace without crashing Electron.
    window.addEventListener('error', (event) => {
      if (!event.message) return
      window.setTimeout(() => {
        if (el.isConnected && !el.hasChildNodes()) reportFailure(new Error(event.message))
      }, 1000)
    })
    void desktop.ready().then(async ({ injections, streamBaseUrl }) => {
      const transport = globalThis as { __DSH_TRANSPORT__?: BootSeams & { ownsHost: boolean; streamBaseUrl: string } }
      transport.__DSH_TRANSPORT__ = { ownsHost: true, streamBaseUrl, loadBundle: loadDesktopBundle }
      await applyIndexInjections(injections, loadDesktopScript)
      gate.resolve()
    }).catch((error: unknown) => { gate.reject(error) })
  }
  void entry.run(desktop === undefined ? undefined : reportFailure)
} catch (reason) {
  reportFailure(reason)
}

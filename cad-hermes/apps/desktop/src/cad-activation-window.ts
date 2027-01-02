/** Opens the local Windows activation form before the workspace starts. */
import { app, BrowserWindow, ipcMain } from 'electron'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CAD_LOGO, CAD_PRODUCT } from './cad-brand.ts'
import { CadActivationRejected } from './cad-management.ts'

const document = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'">
<title>激活 ${CAD_PRODUCT}</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 15px system-ui, sans-serif; margin: 24px; }
  h1 { margin: 0 0 18px; font-size: 22px; }
  p { margin: 12px 0; }
  input { display: block; box-sizing: border-box; width: 100%; padding: 8px; margin-top: 6px; font: inherit; }
  button { font: inherit; padding: 6px 18px; }
</style>
<h1>激活 ${CAD_PRODUCT}</h1>
<form>
  <label>激活码<input type="password" required maxlength="47" autocomplete="off" autofocus></label>
  <p id="status" role="status">请输入管理员发放的激活码。</p>
  <button type="submit">激活</button>
</form></html>`

/** @param activate - Validates and stores the submitted code.
 * @param message - Reason the saved code needs replacement, if any.
 * @returns Whether activation finished before the window closed.
 */
export async function promptCadActivation(activate: (key: string) => Promise<void>, message: string, retry?: () => Promise<void>): Promise<boolean> {
  const window = new BrowserWindow({
    width: 460, height: 310, resizable: false, autoHideMenuBar: true, show: false,
    icon: join(app.getAppPath(), 'renderer', CAD_LOGO),
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false,
      preload: fileURLToPath(new URL('./preload-cad-activation.cjs', import.meta.url)),
    },
  })
  const contents = window.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', event => event.preventDefault())
  let activated = false
  let pending = false
  ipcMain.handle('cad-activation:submit', async (event, key: unknown) => {
    if (event.sender !== contents || event.senderFrame !== contents.mainFrame || pending || typeof key !== 'string') {
      return '当前无法处理激活请求。'
    }
    pending = true
    try {
      if (retry) await retry()
      else await activate(key.trim())
      activated = true
      if (!window.isDestroyed()) window.close()
      return ''
    } catch (error) {
      if (error instanceof CadActivationRejected) {
        retry = undefined
        contents.send('cad-activation:message', error.message, false)
        return error.message
      }
      return retry ? `暂时无法连接 ${CAD_PRODUCT} 管理服务，请稍后重试。` : '激活失败。请检查网络连接和本机凭据存储后重试。'
    } finally {
      pending = false
    }
  })
  window.on('close', event => { if (pending && !activated) event.preventDefault() })
  const closed = new Promise<void>(resolve => { window.once('closed', resolve) })
  try {
    await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(document))
    if (!window.isDestroyed()) {
      if (message) contents.send('cad-activation:message', message, retry !== undefined)
      window.show()
    }
    await closed
    return activated
  } finally {
    ipcMain.removeHandler('cad-activation:submit')
    if (!window.isDestroyed()) window.destroy()
  }
}

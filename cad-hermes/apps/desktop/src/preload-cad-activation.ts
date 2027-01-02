/** Isolated form handler for the local activation window. */
import { ipcRenderer } from 'electron'
import { CAD_PRODUCT } from './cad-brand.ts'

window.addEventListener('DOMContentLoaded', () => {
  const form = document.querySelector('form')
  const input = form?.querySelector('input')
  const button = form?.querySelector('button')
  const status = document.getElementById('status')
  if (!form || !input || !button || !status) return
  let retrySaved = false
  ipcRenderer.on('cad-activation:message', (_event, message: string, retry: boolean) => {
    retrySaved = retry
    input.closest('label')?.toggleAttribute('hidden', retry)
    input.required = !retry
    button.textContent = retry ? '重试连接' : '激活'
    document.title = retry ? `${CAD_PRODUCT} 连接管理服务` : `激活 ${CAD_PRODUCT}`
    const heading = document.querySelector('h1')
    if (heading) heading.textContent = retry ? '管理服务暂时不可用' : `激活 ${CAD_PRODUCT}`
    status.textContent = message
  })
  form.addEventListener('submit', event => {
    event.preventDefault()
    if (button.disabled) return
    button.disabled = true
    input.disabled = true
    status.textContent = retrySaved ? '正在重试连接…' : '正在验证激活码…'
    void ipcRenderer.invoke('cad-activation:submit', input.value).then((message: string) => {
      status.textContent = message
    }).catch(() => {
      status.textContent = '激活请求失败，请重试。'
    }).finally(() => {
      button.disabled = false
      input.disabled = false
      input.focus()
    })
  })
})

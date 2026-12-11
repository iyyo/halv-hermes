/** Isolated form handler for the local activation window. */
import { ipcRenderer } from 'electron'

window.addEventListener('DOMContentLoaded', () => {
  const form = document.querySelector('form')
  const input = form?.querySelector('input')
  const button = form?.querySelector('button')
  const status = document.getElementById('status')
  if (!form || !input || !button || !status) return
  ipcRenderer.on('cad-activation:message', (_event, message: string) => { status.textContent = message })
  form.addEventListener('submit', event => {
    event.preventDefault()
    if (button.disabled) return
    button.disabled = true
    input.disabled = true
    status.textContent = '正在验证激活码…'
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

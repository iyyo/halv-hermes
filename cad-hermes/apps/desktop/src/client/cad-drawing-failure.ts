/**
 * Keep actionable drawing errors in the UI and leave process diagnostics with the caller.
 * @param cause Main progress text or the rejected Electron invocation.
 * @param fallback Recovery action for this surface.
 * @returns A single message suitable for the drawing form or conversation.
 */
export function drawingFailure(cause: unknown, fallback: string) {
  const raw = cause instanceof Error ? cause.message : cause
  if (typeof raw !== 'string') return fallback
  const message = raw.trim().replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/u, '')
  if (message.startsWith('CAD 图元构建失败')) {
    if (/ImportError|ModuleNotFoundError/u.test(message)) return '制图组件加载失败，请重试。'
    if (message.includes('requires more than 8 decimal places')) return '请将尺寸精度调整到小数点后 8 位以内。'
    return '图元构建失败，请核对尺寸后重试。'
  }
  if (message.startsWith('CAD DWG 转换与回读失败')) return 'DWG 转换或回读失败，请重试。'
  if (message.length > 160 || /[\r\n\\]|Traceback|^[{[]|:\//u.test(message)) return fallback
  return /\p{Script=Han}/u.test(message) ? message : fallback
}

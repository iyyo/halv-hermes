import type { FlangeChanges } from './cad-draft-flange.ts'
import type { FlangeSection } from './cad-draft-section.ts'

const fullSection = /^(?:补画|补充|补上?|添加|加上?|增加|生成|画|出)?(?:一?[张个])?(?:法兰)?(?:A[-—–]A)?全剖(?:视图?|图)?$/iu
const size = /^(补充|补上?)?(?:法兰)?厚度?((?:修改|更改|改|调整|设)(?:成|为|到|至)|为|是|取|[:：=])?(\d+(?:\.\d+)?)(?:mm|毫米)?$/iu

export function millimeters(text: string) {
  const match = /^(\d+(?:\.\d+)?)(?:mm|毫米)?$/iu.exec(text)
  const value = Number(match?.[1])
  if (value > 0 && value <= 1e6) return value
}

const precisionIssue = '法兰厚度最多支持 8 位小数，请重新输入厚度（mm）。'

export function bodyEdit(text: string) {
  // Inspect the original digits before Number can lose a nonzero tail.
  if (/^\d+\.\d{8}\d*[1-9]0*(?:mm|毫米)?$/iu.test(text)) return { thicknessIssue: precisionIssue }
  const thickness = millimeters(text)
  if (thickness) return { thickness }
}

/** A previously delivered end view only needs a global body thickness. */
export function thicknessEdit(edit: string, source: string): FlangeChanges | undefined {
  if (/\d\s+\d/u.test(source)) return
  const parts = edit.split(/[，,；;。]|并且?|同时/u)
  if (parts.length > 2) return
  const section = parts.find(part => fullSection.test(part))
  if (section && parts.length === 1) {
    if (/^(?:补|加|增加|添加|生成)/u.test(section)) return { fullSection: true }
    return
  }
  const remaining = parts.filter(part => part !== section)
  if (remaining.length !== 1) return
  const match = size.exec(remaining[0] ?? '')
  if (!match) return
  if (!section && !match[1] && !(source.includes('法兰') && /改|调整|设/u.test(match[2] ?? ''))) return
  const change = bodyEdit(match[3] ?? '')
  if (change) return { fullSection: true, ...change }
}

/** A thickness clarification must not introduce an extra feature or reinterpret overall height. */
export function thicknessReply(request: FlangeSection, answer: string) {
  if (/\d\s+\d/u.test(answer)) return
  const text = answer.replace(/\s+/gu, '').replace(/[。！!]+$/u, '')
  const value = text.replace(/^(?:法兰)?(?:基体净?|本体净?|净)?厚度?(?:为|是|取|[:：=])?/u, '')
  const change = bodyEdit(value)
  if (!change) return
  const updated = { ...request, thickness: change.thickness }
  if (change.thicknessIssue) updated.thicknessIssue = change.thicknessIssue
  else delete updated.thicknessIssue
  return updated
}

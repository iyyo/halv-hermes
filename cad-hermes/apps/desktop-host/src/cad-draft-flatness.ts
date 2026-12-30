/** A single datum-free control on the flange body, independent of every hole group. */
import { z } from 'zod'
import { separatePosition } from './cad-draft-position-note.ts'
import type { PositionDetails } from './cad-draft-position.ts'
import type { FlangeSection } from './cad-draft-section.ts'

export const flatnessSchema = z.strictObject({
  face: z.enum(['front', 'back']),
  tolerance: z.number().positive().max(1e6).refine(value => Number(value.toFixed(6)) === value),
  original: z.string().trim().min(1).max(256).optional(),
})
export type Flatness = z.infer<typeof flatnessSchema>
export interface FlatnessDetails {
  flatness?: Partial<Flatness>
  flatnessIssue?: string | undefined
}

const single = '平面度仅支持一个基体端面，请明确基体正面或背面及一个公差值'
const noDatum = '平面度为无基准形位公差，请去掉基准并确认基体端面和公差值'
const bodyOnly = '凸台、突面和密封面平面度暂不支持，请明确基体正面或背面的平面度'
const valueLabel = '平面度公差值（mm，须大于 0 且不超过 1000000，最多 6 位小数）'
const faceLabel = '平面度控制的基体端面（基体正面或基体背面）'
const unsupported = '请单独给出基体正面或背面的无基准平面度和公差值（mm）'
const side = /^(?:法兰)?(?:基体|本体)?(正面|前端面|背面|反面|后端面)/u
const doubleFace = /双面|两面|两端|双端|正反|正背|前后|正[、和及与/]?[背反]|正面(?:和|与|及|或|[、/，,])(?:基体)?[背反]面|背面(?:和|与|及|或|[、/，,])(?:基体)?正面/u
const raised = /凸台|凸面|突面|密封面|RF/iu
const datumFree = /[（(]?(?:无|不带|无需|不设)基准[）)]?/gu
const datum = /基准|相对|参照|参考|[|｜]|(?:\d|mm|毫米|[，(（])[A-Z](?:\/[A-Z])*[)）]?$/u
const datumClause = /^(?:(?:无|不带|无需|不设)基准|(?:以|带|相对|参考|参照)?[A-Z]?为?基准(?!端|(?:截面)?[为是:：=]?[大小]端)|(?:相对|参考|参照)[A-Z]|[A-Z](?:\/[A-Z])*$)/iu
const size = /^(?:\d+(?:\.\d{1,6})?|\.\d{1,6})(?:mm|毫米)?$/iu
const label = /^(?:法兰)?(?:基体|本体)?(?:端面)?的?平面度(?:公差)?(?:值)?(?:为|是|取|[:：=]|≤|不大于)?/u
const bodySide = /^(?:法兰)?(?:基体|本体)(?:正面|背面|反面|前端面|后端面)$/u

/**
 * @param subject - Normalized flange request without the drawing verb.
 * @param source - User text retaining the printed callouts.
 * @returns Body and hole inputs with separately tracked geometric controls.
 */
export function flangeControls(subject: string, source: string) {
  const control: FlatnessDetails & PositionDetails = {}
  if (subject.includes('位置度')) {
    const { remaining, ...details } = separatePosition(source)
    Object.assign(control, details)
    subject = source === subject ? remaining : separatePosition(subject).remaining
    source = remaining
  }
  if (subject.includes('平面度')) {
    const { remaining, ...details } = separateFlatness(source)
    Object.assign(control, details)
    subject = source === subject ? remaining : separateFlatness(subject).remaining
    source = remaining
  }
  return { subject, source, control }
}

export function readSide(text: string): Flatness['face'] | undefined {
  const match = side.exec(text)
  if (match) return /正|前/u.test(match[1] ?? '') ? 'front' : 'back'
}

function readNote(note: string): FlatnessDetails {
  const text = note.replace(/\s+/gu, '').replace(/[,、；;。！!]/gu, '，').replace(datumFree, '').replace(/^，|，$/gu, '')
    .replace(/^(?:要求|标注|增加|加上?|并|且|在)/u, '')
  if (raised.test(text)) return { flatness: {}, flatnessIssue: bodyOnly }
  if (doubleFace.test(text)) return { flatness: {}, flatnessIssue: single }
  if (datum.test(text)) return { flatness: {}, flatnessIssue: noDatum }
  const face = readSide(text)
  const rest = text.replace(side, '').replace(/^，/u, '')
  if (!label.test(rest)) return { flatness: {}, flatnessIssue: unsupported }
  let raw = rest.replace(label, '').replace(/^，/u, '')
  const after = readSide(raw)
  if (face && after) return { flatness: {}, flatnessIssue: single }
  if (after) raw = raw.replace(side, '').replace(/^[为是:：=，]/u, '')
  const flatness: Partial<Flatness> = {}
  const controlled = face ?? after
  if (controlled) flatness.face = controlled
  if (raw) {
    const value = Number(raw.replace(/(?:mm|毫米)$/iu, ''))
    if (!size.test(raw) || /\d\s+\d/u.test(note) || !flatnessSchema.shape.tolerance.safeParse(value).success) {
      return { flatness, flatnessIssue: valueLabel }
    }
    flatness.tolerance = value
  }
  if (note.length > 256) return { flatness, flatnessIssue: '平面度原注法须为 1～256 字符，请重新确认' }
  flatness.original = note
  return { flatness }
}

/** Keep the original callout, but remove it before thickness, RF and per-group parsing. */
export function separateFlatness(source: string): FlatnessDetails & { remaining: string } {
  let remaining = ''
  let original = ''
  let lastNote = -1
  const parts = source.replace(/(?<=\d|mm|毫米|编号|时针|平底|°)\s*(?=(?:基体|本体)?(?:正面|背面|反面|前端面|后端面|端面)?的?(?:无基准)?平面度)/giu, '，')
    .replace(/(平面度[^，,、；;。！!]*?(?:\d|mm|毫米))\s*(?=(?:基体净?|本体净?|净)?厚|(?:正面|背面|反面)?(?:RF|凸台|突面|凸面|盲孔|沉孔|锥形沉孔)|孔径|孔数|首孔|PCD|分度圆|圆柱深|钻尖深|平底)/giu, '$1，')
    .replace(/(?<=\d|mm|毫米)\s+(?=(?:基体净厚|第[一二三四五六七八九十\d]+组|g\d+))/giu, '，')
    .split(/([，,、；;。！!])/u)
  for (let index = 0; index < parts.length; index += 2) {
    const part = parts[index] ?? ''
    const clause = part.replace(/\s+/gu, '')
    if (!clause) continue
    const separator = parts[index - 1] ?? ''
    const control = bodySide.test(clause)
    const value = /平面度(?:公差)?\s*$/u.test(parts[index - 2] ?? '') && size.test(clause)
    if (control || value || clause.includes('平面度') || datumClause.test(clause)) {
      if (original) original += lastNote === index - 2 ? separator : '，'
      original += part
      lastNote = index
    } else {
      if (remaining) remaining += separator
      remaining += part
    }
  }
  const note = original.trim()
  if (note.indexOf('平面度') !== note.lastIndexOf('平面度')) return { remaining, flatness: {}, flatnessIssue: single }
  return { remaining, ...readNote(note) }
}

export function flatnessQuestions(request: FlangeSection) {
  if (!request.flatness) return []
  const missing: string[] = []
  if (request.flatnessIssue) missing.push(request.flatnessIssue)
  else {
    if (!request.flatness.face) missing.push(faceLabel)
    if (!request.flatness.tolerance) missing.push(valueLabel)
  }
  if (!request.thickness) missing.push('基体净厚（mm，不含凸高）')
  if (request.generic) missing.push('平面度须在 A-A 全剖视图标注，请确认端视图和 A-A 全剖')
  return missing
}

export function flatnessQuestion(request: FlangeSection) {
  const missing = flatnessQuestions(request)
  if (!missing.length) return
  const options = missing.length === 1 && missing[0] === faceLabel ? [{ label: '基体正面' }, { label: '基体背面' }] : []
  return { id: 'flange_flatness', question: '请确认' + missing.join('、') + '。', options }
}

/** A bare answer is usable only when exactly one measurement or face is outstanding. */
export function flatnessReply(request: FlangeSection, answer: string, otherMissing: boolean):
  (FlatnessDetails & { remaining: string }) | undefined {
  const text = answer.replace(/\s+/gu, '').replace(/[。！!]+$/u, '')
  const prior = request.flatness
  const missingValue = !prior?.tolerance || request.flatnessIssue === valueLabel
  const bare = /^[+-]?[\d.]+(?:mm|毫米)?$/iu.test(text)
  let update = answer.replace(/(平面度(?:公差值?)?)(?:修改|改|调整|换|设)(?:成|为|到|至)/u, '$1')
  if (prior && !text.includes('平面度')) {
    const face = readSide(text)
    const parts = text.split(/[，,、；;。]/u)
    const named = parts.find(part => bodySide.test(part))
    if (!prior.face && (named || (face && (!otherMissing || /^(?:基体|本体)/u.test(text))))) {
      if (/\d\s+\d/u.test(answer)) return
      update = text.replace(named ?? side, '$&平面度').replace(/平面度[，,](?=公差)/u, '平面度')
    } else if ((missingValue && !otherMissing && bare) || /^公差(?:值)?[为是:：=]?[+\-.\d]/u.test(text)) {
      update = '平面度' + answer
    } else if (parts.some(part => datumClause.test(part) && datum.test(part.replace(datumFree, '')))) {
      return { remaining: '', flatness: prior, flatnessIssue: noDatum }
    } else return
  }
  const { remaining, flatness, flatnessIssue } = separateFlatness(update)
  if (request.flatnessIssue && request.flatnessIssue !== valueLabel && !flatnessSchema.safeParse(flatness).success) return
  if (request.flatnessIssue === valueLabel && !flatness?.tolerance) return
  const merged = { ...prior, ...flatness }
  if (prior?.original && !request.flatnessIssue) merged.original = prior.original
  else if (update !== answer) delete merged.original
  if (request.revision?.editingFlatness) delete merged.original
  return { remaining, flatness: merged, flatnessIssue }
}

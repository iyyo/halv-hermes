import { confirmSlot, stemFeature, type FeatureResult } from './cad-draft-stem-features.ts'
import { stemSegment, type Segment } from './cad-draft-stem-input.ts'
import { checkValue } from './cad-draft-dimension-change.ts'
import { reviseThread } from './cad-draft-thread-edit.ts'
import { threadDepthQuestion } from './cad-draft-thread-depth.ts'
import type { Work } from './cad-draft-stem-question.ts'

export const position = /^(左端|右端|首段|末段|中间段|中段|第(?:\d+|[一二三四五六七八九十])段)(?:的)?/u

export function segmentIndex(label: string, count: number) {
  if (label === '左端' || label === '首段') return 0
  if (label === '右端' || label === '末段') return count - 1
  if (label.startsWith('中')) return count % 2 ? Math.floor(count / 2) : -1
  const ordinal = label.slice(1, -1)
  return /^\d+$/u.test(ordinal) ? Number(ordinal) - 1 : '一二三四五六七八九十'.indexOf(ordinal)
}

export const remove = /^(?:移除|去掉|取消|删除|清除)/u
const change = /(?:修改|更改|改|调整|设|换)(?:为|成|到|至)/gu

export const shaftFit = /^(?:轴径|外圆|直径|轴)?(?:配合公差|公差带|公差|配合)(?:代号)?/u

/** 只接受定位到单一轴段的配合修改，避免误删螺纹等级或其他轴段的公差。 */
export function reviseFit(item: Segment, clause: string) {
  const detail = clause.replace(remove, '')
  const tail = detail.replace(shaftFit, '')
  if (remove.test(clause)) {
    if (tail) return '请单独指定要取消公差的轴段'
    return item.designation ? { ...item, designation: null } : '该轴段未指定公差代号'
  }
  const match = /^(?:从([A-Za-z][A-Za-z0-9]{0,15}))?(?:修改|更改|改|调整|设|换)?(?:为|成|到|至)?([a-z]{1,2}\d{1,2})$/u.exec(tail)
  if (!match?.[2]) return '轴公差代号请用小写字母和数字，如 k6'
  if (match[1] && match[1] !== item.designation) return '原图轴公差代号为' + (item.designation ?? '未指定') + '，请核对原值'
  if (match[2] === item.designation) return '公差代号与原图相同，请核对新值'
  return { ...item, designation: match[2] }
}

export function fitWork(body: string, work: Work): Work | undefined {
  const target = position.exec(body.replace(remove, ''))
  if (!target?.[1]) return
  const clause = body.replace(target[0], '')
  if (!shaftFit.test(clause.replace(remove, ''))) return
  const index = segmentIndex(target[1], work.segments.length)
  const item = work.segments[index]
  if (!item) return { ...work, missing: ['改图轴段编号'] }
  const fit = reviseFit(item, clause)
  if (typeof fit === 'string') return { ...work, fit: { index, issue: target[1] + '的轴公差代号，' + fit } }
  work.segments[index] = fit
  return work
}

export function simpleSegment(text: string): Segment | undefined {
  const body = text.replace(/mm|毫米/giu, '')
  const forward = /^(?:[ØΦ]|直径[ØΦ]?)(\d+(?:\.\d+)?)([a-z]+\d+)?(?:长(?:度)?|[×x*])(\d+(?:\.\d+)?)$/iu.exec(body)
  const reverse = /^长(?:度)?(\d+(?:\.\d+)?)(?:[ØΦ]|直径[ØΦ]?)(\d+(?:\.\d+)?)([a-z]+\d+)?$/iu.exec(body)
  if (!forward && !reverse) return
  const diameter = Number(forward?.[1] ?? reverse?.[2])
  const length = Number(forward?.[3] ?? reverse?.[1])
  const designation = forward?.[2] ?? reverse?.[3]
  return { diameter, length, ...designation && { designation } }
}

export function dimensions(text: string) {
  const body = text.replace(change, '').replace(/mm|毫米|[，,、；;]|并|和|及/giu, '').replace(/轴径/u, '直径')
  const both = simpleSegment(body)
  if (both) return both
  const diameter = /^(?:直径[ØΦ]?|[ØΦ])(\d+(?:\.\d+)?)$/iu.exec(body)
  if (diameter) return { diameter: Number(diameter[1]) }
  const length = /^长(?:度)?(\d+(?:\.\d+)?)$/u.exec(body)
  if (length) return { length: Number(length[1]) }
}

export function removal(body: string, item: Segment) {
  const name = body.replace(remove, '')
  if (/^外圆(?:柱面|表面|面)?(?:的)?(?:表面)?粗糙度$/u.test(name) && item.roughness) return { ...item, roughness: null }
  if (/^(?:方头|铣方)$/u.test(name) && item.square) return { ...item, square: null }
  if (/^(?:长圆)?键?槽$/u.test(name) && item.slot) return { ...item, slot: null }
  if (!item.thread) return
  const internal = item.thread.kind === 'internal'
  const hole = /^M(\d+(?:\.\d+)?)(?:螺纹)?孔$/u.exec(name)
  if (internal && hole && Number(hole[1]) === item.thread.diameter) return { ...item, thread: null }
  if (name === '螺纹' || (internal && /^(?:内螺纹|螺纹孔)$/u.test(name)) || (!internal && name === '外螺纹')) {
    return { ...item, thread: null }
  }
}

const squareField = /^(?:方头|铣方)(?:的)?(转角|角度|对边|边长|长度?|铣方长度)/u
const slotField = /^(?:(?:正面)?(?:轴向)?(?:长圆)?键槽|长圆槽|槽)(?:的)?槽?(总长(?:度)?|(?:两端)?(?:圆心距|中心距)|宽度?|深度?|左边距|距(?:本|该)?段左端)/u

/** Apply an explicit edit to the named feature only, never overlay a new cut on an occupied segment. */
export function reviseFeature(item: Segment, text: string, original: string): FeatureResult | undefined {
  const square = squareField.exec(text)
  const slot = slotField.exec(text)
  const invalid = { kind: 'invalid', issue: '请核对原图特征、原值和新值，每次只改一个尺寸' } as const
  let next: Segment
  if (square && item.square) {
    const field = square[1]
    const key = field === '转角' || field === '角度' ? 'angleDegrees' :
      field === '对边' || field === '边长' ? 'side' : 'length'
    const value = checkValue(text.slice(square[0].length), item.square[key], key === 'angleDegrees')
    if (value === undefined || value === item.square[key]) return invalid
    next = { ...item, square: { ...item.square, [key]: value, original } }
  } else if (slot && item.slot) {
    const field = slot[1] ?? ''
    if (field.endsWith('心距')) {
      const change = text.slice(slot[0].length)
      if (/\.\d{3}\d*[1-9]/u.test(change)) return invalid
      const total = /[，,、；;](?:确认)?槽?总长(?:度)?[为:：=]?(\d+(?:\.\d+)?)(?:mm|毫米)?$/iu.exec(change)
      const previous = (Math.round(item.slot.totalLength * 1000) - Math.round(item.slot.width * 1000)) / 1000
      const centers = checkValue(change.slice(0, total?.index), previous)
      if (!centers || centers === previous) return invalid
      return confirmSlot(item, { ...item.slot, original }, centers, total ? Number(total[1]) : undefined)
    }
    const key = field.startsWith('宽') ? 'width' : field.startsWith('深') ? 'depth' :
      field.startsWith('总长') ? 'totalLength' : 'offset'
    const value = checkValue(text.slice(slot[0].length), item.slot[key])
    if (value === undefined || value === item.slot[key]) return invalid
    next = { ...item, slot: { ...item.slot, [key]: value, original } }
  } else if (item.thread) {
    const switchTo = /^(内螺纹|外螺纹|螺纹)?(?:改为|改成|换成|换为)((?:外螺纹|内螺纹).*)$/u.exec(text)
    if (!switchTo?.[2]) return threadDepthQuestion(item, text, original) ?? reviseThread(item, text, original)
    const label = item.thread.kind === 'internal' ? '内螺纹' : '外螺纹'
    if (switchTo[1] && switchTo[1] !== '螺纹' && switchTo[1] !== label) return invalid
    return stemFeature(item, switchTo[2], original) ?? invalid
  } else return
  const result = stemSegment.safeParse(next)
  return result.success ? { kind: 'ready', item: result.data } : invalid
}

/** Only consume explicitly labelled feature dimensions. Unconsumed geometry requires a generic manifest. */
import { machiningIssue, stemSegment, type Segment } from './cad-draft-stem-input.ts'

export const featureMarker = /方头|铣方|□|长圆槽|键槽|螺纹|攻丝|M\d|(?:^|[端段]的?)\d+(?:\.\d+)?[×xX*]\d/u
const slotTotal = '槽总长（两端最外缘距离，非圆心距）'
const drillDepth = '底孔圆柱深度（不含钻尖）'
const tipDepth = '钻尖深度或明确平底'

export type FeatureResult =
  | { kind: 'ready'; item: Segment }
  | { kind: 'missing'; fields: string[]; hint?: string; options?: { label: string }[] }
  | { kind: 'invalid'; issue: string }

function reader(source: string) {
  let rest = source
  const missing: string[] = []
  function take(pattern: RegExp) {
    const match = pattern.exec(rest)
    if (!match) return
    // Keep a boundary so removing one token cannot join two unrelated measurements.
    rest = rest.replace(pattern, '，')
    return match[1] ?? match[0]
  }
  function dimension(label: string, pattern: RegExp) {
    const value = take(pattern)
    if (!value) missing.push(label)
    return Number(value)
  }
  function result(item: Segment, data: object, issue?: string): FeatureResult | undefined {
    if (rest.replace(/[，,、；;。]/gu, '')) return
    if (issue) return { kind: 'invalid', issue }
    if (missing.length) return { kind: 'missing', fields: missing }
    const parsed = stemSegment.safeParse({ ...item, ...data })
    if (parsed.success) return { kind: 'ready', item: parsed.data }
    return { kind: 'invalid', issue: '请核对加工尺寸、整微米精度、转角及螺纹等级大小写' }
  }
  return { take, dimension, missing, result }
}

function squareCut(item: Segment, text: string, original: string, useRule: boolean): FeatureResult | undefined {
  const { take, dimension, result } = reader(text)
  take(/方头|铣方/u)
  take(/(?:沿(?:\+X|正X)(?:方向|轴)?看)?逆时针/iu)
  const pair = take(/(\d+(?:\.\d+)?[×xX*]\d+(?:\.\d+)?)/u)?.split(/[×xX*]/u)
  if (pair && Number(pair[0]) !== Number(pair[1])) return
  const sideLabel = /(?:□|对边(?:尺寸|边长)?|边长)[为:：=]?(\d+(?:\.\d+)?)/u
  const readSide = !useRule || sideLabel.test(text)
  const side = pair ? Number(pair[0]) : readSide ? dimension('方头对边边长', sideLabel) : undefined
  const length = dimension('铣方长度', /长(?:度)?[为:：=]?(\d+(?:\.\d+)?)/u)
  const angleDegrees = dimension('转角', /(?:转角|角度|旋转)[为:：=]?(\d+(?:\.\d+)?)(?:°|度)?/u)
  const square = { ...side !== undefined && { side }, length, angleDegrees, original }
  const issue = machiningIssue({ ...item, square }, true)
  const parsed = result(item, { square }, issue)
  if (parsed?.kind === 'missing' && parsed.fields.includes('转角')) {
    return { ...parsed, hint: '沿 +X 看逆时针计角，0° 也需明确填写' }
  }
  return parsed
}

/** Only offer a selectable length after checking the actual segment and cut. */
export function confirmSlot(item: Segment, slot: NonNullable<Segment['slot']>, centers: number, supplied?: number): FeatureResult {
  const sum = (Math.round(slot.width * 1000) + Math.round(centers * 1000)) / 1000
  const equation = '槽宽 ' + String(slot.width) + ' mm + 圆心距 ' + String(centers) + ' mm = 槽总长 ' + String(sum) + ' mm'
  if (supplied !== undefined && supplied !== sum) return { kind: 'invalid', issue: '槽总长与圆心距冲突，' + equation }
  const parsed = stemSegment.safeParse({ ...item, slot: { ...slot, totalLength: sum } })
  if (!parsed.success) return { kind: 'invalid', issue: '请核对槽总长、槽宽、槽深和左边距' }
  const issue = machiningIssue(parsed.data, true)
  if (issue) return { kind: 'invalid', issue }
  if (supplied !== undefined) return { kind: 'ready', item: parsed.data }
  return { kind: 'missing', fields: [slotTotal], hint: equation, options: [{ label: '确认总长 ' + String(sum) + ' mm' }] }
}

function axialSlot(item: Segment, text: string, original: string): FeatureResult | undefined {
  const { take, dimension, missing, result } = reader(text)
  if (!take(/(?:加工面[为:：=]?)?正面/u)) missing.push('加工面（正面）')
  if (!take(/(?:沿)?轴向/u)) missing.push('槽方向（轴向）')
  if (!take(/长圆(?:形)?(?:键)?槽/u)) {
    take(/键槽/u)
    if (!take(/长圆(?:形)?/u)) missing.push('槽形（长圆）')
  }
  const width = dimension('槽宽', /槽?宽(?:度)?[为:：=]?(\d+(?:\.\d+)?)/u)
  const totalLength = dimension(slotTotal, /槽?总长(?:度)?[为:：=]?(\d+(?:\.\d+)?)/u)
  const centers = take(/(?:两端)?(?:圆心距|中心距)[为:：=]?(\d+(?:\.\d+)?)/u)
  const ambiguous = take(/槽?长(?:度)?[为:：=]?(\d+(?:\.\d+)?)/u)
  const depth = dimension('槽深', /槽?深(?:度)?[为:：=]?(\d+(?:\.\d+)?)/u)
  const offset = dimension('槽最左外缘距段左端', /(?:槽?最?左外缘)?距(?:本|该)?段左端(?:面)?[为:：=]?(\d+(?:\.\d+)?)/u)
  const slot = { width, totalLength, depth, offset, face: 'front' as const, original }
  // The centre distance is not part of the final recipe, so validate its original digits here too.
  if (/\.\d{3}\d*[1-9]/u.test(text) || [width, totalLength, depth, offset, Number(centers), Number(ambiguous)]
    .some(value => value <= 0 || value > 1e6)) {
    return result(item, { slot }, '槽尺寸须为正数，精确至整微米（0.001 mm）')
  }
  if (ambiguous && totalLength && width && Number(ambiguous) !== totalLength &&
      Math.round(Number(ambiguous) * 1000) !== Math.round(totalLength * 1000) - Math.round(width * 1000)) {
    return result(item, { slot }, '请核对“长”的含义及槽总长')
  }
  const parsed = result(item, { slot })
  if (!parsed || parsed.kind === 'invalid' || !centers || !width) return parsed
  if (parsed.kind === 'missing' && !awaitingSlotTotal(parsed.fields)) return parsed
  if (ambiguous && !totalLength) return parsed
  return confirmSlot(item, slot, Number(centers), totalLength || undefined)
}

function threadCut(item: Segment, text: string, original: string): FeatureResult | undefined {
  const normalized = text
    .replace(/内螺纹(M\d+(?:\.\d+)?)孔/u, '内螺纹$1')
    .replace(/(底孔(?:直径)?[为:：=]?[ØΦ]?\d+(?:\.\d+)?)[，,、]?(?=深)/iu, '$1底孔')
    .replace(/(M\d+(?:\.\d+)?(?:[×xX*]\d+(?:\.\d+)?)?(?:-(?:[1-9][A-Za-z]){1,2})?)孔/u, '内螺纹$1')
    // A complete reply may repeat the nominal size of the initial “M8孔”.
    .replace(/^内螺纹M(\d+(?:\.\d+)?)[，,、；;。]+(?:内螺纹)?M\1(?=[×xX*]\d)/u, '内螺纹M$1')
  const { take, dimension, missing, result } = reader(normalized)
  const label = take(/外螺纹|内螺纹孔?|螺纹孔|攻丝/u)
  if (!label) return { kind: 'missing', fields: ['内螺纹或外螺纹'] }
  take(/^螺纹(?=M)/u)
  const diameter = dimension('螺纹公称直径', /(?:M|公称直径[为:：=]?[ØΦ]?)(\d+(?:\.\d+)?)/u)
  const pitch = dimension('螺距', /(?:[×xX*]|螺距[为:：=]?)(\d+(?:\.\d+)?)/u)
  const grade = take(/(?:-|精度(?:等级)?|等级|公差等级|公差带)[为:：=]?((?:[1-9][a-zA-Z]){1,2})/u)
  if (!grade) missing.push('螺纹精度等级')
  const rotation = take(/(?:旋向[为:：=]?)?(左旋|右旋|LH|RH)/u)
  if (!rotation) missing.push('旋向')
  const hand = rotation && (rotation === '左旋' || rotation === 'LH' ? 'left' : 'right')
  const common = { diameter, pitch, grade, hand, original }
  if (label === '外螺纹') {
    const length = dimension('有效长度', /(?:螺纹)?(?:有效)?长(?:度)?[为:：=]?(\d+(?:\.\d+)?)/u)
    const rootDiameter = dimension('外螺纹小径', /(?:小径|牙底径|根径)[为:：=]?[ØΦ]?(\d+(?:\.\d+)?)/iu)
    // A missing field is NaN. Reject invalid supplied values before the partial clause is retained.
    const supplied = [diameter, pitch, length, rootDiameter].filter(value => !Number.isNaN(value))
    if (/\.\d{3}\d*[1-9]/u.test(text) || supplied.some(value => !stemSegment.shape.length.safeParse(value).success)) {
      return { kind: 'invalid', issue: '外螺纹尺寸须为正数，精确至整微米（0.001 mm）' }
    }
    if (!Number.isNaN(diameter) && diameter !== item.diameter) {
      return { kind: 'invalid', issue: '外螺纹公称直径须等于所在段轴径' }
    }
    if (pitch >= item.diameter) return { kind: 'invalid', issue: '螺距须小于外螺纹公称直径' }
    if (rootDiameter >= item.diameter) return { kind: 'invalid', issue: '外螺纹小径须小于所在段轴径' }
    if (length >= item.length) return { kind: 'invalid', issue: '外螺纹有效长度须小于所在段长' }
    if (grade && /[A-Z]/u.test(grade)) return { kind: 'invalid', issue: '外螺纹精度等级须使用小写字母' }
    if (take(/M\d|公称径|公称直径|螺纹|攻丝|螺距|[×xX*]\d|精度|等级|公差带|\d[A-Za-z]|旋向|左旋|右旋|LH|RH/u)) {
      return { kind: 'invalid', issue: '外螺纹规格、精度或旋向重复或冲突' }
    }
    if (take(/小径|牙底径|根径|有效长|长(?:度)?[为:：=]?\d|底孔|钻尖|平底|有效深/u)) {
      return { kind: 'invalid', issue: '外螺纹小径或有效长度重复、无效或混入内螺纹孔参数' }
    }
    return result(item, { thread: { ...common, kind: 'external', length, rootDiameter } })
  }
  const length = dimension('有效深度', /(?:螺纹有效|有效螺纹|有效|螺纹)(?:深|长)度?[为:：=]?(\d+(?:\.\d+)?)/u)
  const drillDiameter = dimension('底孔直径', /底孔(?:直径)?[为:：=]?[ØΦ]?(\d+(?:\.\d+)?)/iu)
  const depth = dimension(drillDepth, /(?:底孔(?:完整)?(?:圆柱)?|圆柱)深度?[为:：=]?(\d+(?:\.\d+)?)/u)
  const tip = take(/平底/u) ? 0 : dimension(tipDepth, /(?:另计)?钻尖(?:(?:深|高)度?)?[为:：=]?(\d+(?:\.\d+)?)/u)
  if (take(/M\d|公称直径|内螺纹|外螺纹|螺距|[×xX*]\d|精度|等级|公差带|-[1-9][A-Za-z]|左旋|右旋|LH|RH/u)) {
    return { kind: 'invalid', issue: '螺纹规格重复或冲突，请重新提交该端的完整螺纹要求' }
  }
  if (take(/平底|钻尖|底孔|圆柱深|有效深|有效长/u)) {
    return { kind: 'invalid', issue: '孔底形式或尺寸重复，请重新提交该端的完整螺纹要求，平底和钻尖只选一项' }
  }
  return result(item, { thread: { ...common, kind: 'internal', length, drillDiameter, drillDepth: depth, tipDepth: tip } })
}

/** Parse one located clause, retaining its original spelling separately from the normalized measurements. */
export function stemFeature(item: Segment, clause: string, original: string, useRule = false) {
  const text = clause.replace(/\s+|mm|毫米/giu, '')
  if (/方头|铣方|□|^\d+(?:\.\d+)?[×xX*]\d/u.test(text)) return squareCut(item, text, original, useRule)
  if (/长圆槽|键槽/u.test(text)) return axialSlot(item, text, original)
  if (/螺纹|攻丝|M\d/u.test(text)) return threadCut(item, text, original)
}

/** A bare number can fill exactly one outstanding, explicitly labelled dimension. */
export function featureAnswer(fields: string[], answer: string) {
  if (fields.some(field => field === '转角' || field === '方头对边边长' || field === '铣方长度')) {
    answer = answer.replace(/^确认/u, '').replace(/^(?:方头|铣方)(?:的)?(?=转角|角度|对边|边长|长|□|\d+(?:\.\d+)?[×xX*])/u, '')
    if (fields.includes('转角')) {
      answer = answer.replace(/^((?:沿(?:\+X|正X)(?:方向|轴)?看)?逆时针)(?=\d)/iu, '$1转角')
    }
  }
  if (fields.includes('外螺纹小径') || fields.includes('有效长度')) {
    answer = answer.replace(/^确认/u, '').replace(/外螺纹(?:的)?(?=小径|牙底径|根径|有效长)/gu, '')
    if (fields.length === 1 && fields[0] === '外螺纹小径' && /^[ØΦ]\d/iu.test(answer)) return '小径' + answer
  }
  if (fields.includes(slotTotal)) answer = answer.replace(/^确认(?=槽?总长)/u, '')
  const [label] = fields
  if (fields.length !== 1 || !label) return answer
  if (label === '螺纹精度等级' && /^(?:[1-9][A-Za-z]){1,2}$/u.test(answer)) return '等级' + answer
  if (!/^\d+(?:\.\d+)?(?:mm|毫米|°|度)?$/iu.test(answer)) return answer
  if (label === slotTotal) return '总长' + answer
  if (label === drillDepth) return '底孔深' + answer
  if (label === tipDepth) return '钻尖深' + answer
  return label.replace(/^(?:方头|铣方|外螺纹|螺纹)/u, '') + answer
}

/** Keep unrelated messages out of a pending slot clarification. */
export function awaitingSlotTotal(fields: string[]) {
  return fields.length === 1 && fields[0] === slotTotal
}

/** An ambiguous or malformed length leaves the original slot intact for a corrected answer. */
export function slotResponse(reply: string) {
  const text = reply.replace(/\s+/gu, '')
  if (!/^(?:确认)?(?:槽?总长|槽?长度?(?=[为:：=\d]|$)|圆心距|中心距|\d|$)/u.test(text)) return 'unrelated'
  if (/\d\s+\d/u.test(reply)) return 'retry'
  return /^(?:(?:确认)?槽?总长(?:度)?[为:：=]?)?\d+(?:\.\d+)?(?:mm|毫米)?$/iu.test(text) ? 'answer' : 'retry'
}

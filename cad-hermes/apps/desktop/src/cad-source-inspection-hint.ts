import { scaledReading, type SourceInspection } from './cad-source-inspection.ts'

/** 原图单条读数中可供工程人员确认的检验信息。 */
type SourceInspectionHint = Partial<Omit<SourceInspection, 'instrument' | 'toleranceSource' | 'locations'>>

const decimal = String.raw`(?:\d{1,12}(?:\.\d{1,12})?|\.\d{1,12})`
// 1,020 也可表示千位分组，0,020 则明确是小数。
const ambiguousGrouping = /(?:^|\D)(?:[1-9]|\d{2,3}),\d{3}(?!\d)/u
const unitSuffix = String.raw`\s*(mm|μm|°)?`
const nominal = new RegExp(`^([+-]?${decimal})${unitSuffix}`, 'u')
// 只接受单个小写轴代号。x 与乘号有歧义，孔组和分度圆另按原标注识别。
const shaftFit = /^(?:[a-hjkmnprstuvyz]|cd|ef|fg|js|z[abc])(?:0[01]?|[1-9]|1[0-8])(?:\s*(mm|μm))?$/u
const symmetric = new RegExp(`^±\\s*(${decimal})${unitSuffix}$`, 'u')
const signed = String.raw`([+-]\s*${decimal})${unitSuffix}`
const paired = new RegExp(String.raw`^${signed}\s*(?:/|\n)\s*${signed}$`, 'u')
const labelled = String.raw`([上下])偏差\s*[:=]?\s*([+-]\s*${decimal}|0(?:\.0{1,12})?)${unitSuffix}`
const labelledOffsets = new RegExp(String.raw`^${labelled}(?:\s*[/，,]?\s*${labelled})?$`, 'u')
const roughness = new RegExp(`^R[az]\\s*${decimal}\\s*(μm)?$`, 'iu')
const frameValue = String.raw`(${decimal})(?:\s*(mm|μm))?`
const position = new RegExp(String.raw`^(位置度)\s*Ø\s*${frameValue}\s+([A-Z]{1,2}(?:\s+[A-Z]{1,2}){0,2})$`, 'u')
const flatness = new RegExp(String.raw`^(平面度)\s*${frameValue}$`, 'u')

function offsets(upper: string | undefined, lower: string | undefined, firstUnit?: string, secondUnit?: string) {
  if (firstUnit && secondUnit && firstUnit !== secondUnit) return
  return {
    upper: upper?.replace(/\s/gu, ''),
    lower: lower?.replace(/\s/gu, ''),
    unit: firstUnit ?? secondUnit,
    explicitMicrons: firstUnit === 'μm' && (secondUnit === 'μm' || !upper || !lower),
  }
}

function deviations(text: string) {
  const both = symmetric.exec(text)
  if (both?.[1]) return offsets(both[1], '-' + both[1], both[2])

  const pair = paired.exec(text)
  if (pair) return offsets(pair[1], pair[3], pair[2], pair[4])

  // 偏差的正负不能决定它是上偏差还是下偏差。
  const marked = labelledOffsets.exec(text)
  if (!marked) return
  const [, side, first, unit, otherSide, second, otherUnit] = marked
  if (side === otherSide) return
  return side === '上' ? offsets(first, second, unit, otherUnit) : offsets(second, first, unit, otherUnit)
}

function decimalPlaces(value = '') {
  return value.split('.')[1]?.length ?? 0
}

function format(value: bigint, places: number) {
  const sign = value < 0n ? '-' : ''
  const digits = value.toString().slice(sign.length).padStart(places + 1, '0')
  if (digits.length - places > 12) return
  if (!places) return sign + digits
  return sign + digits.slice(0, -places) + '.' + digits.slice(-places)
}

function limits(value: string, upper: string | undefined, lower: string | undefined, shift: number) {
  // 两端共用图示的最大小数位数，连同末尾的零一起保留。
  const places = Math.max(decimalPlaces(value), decimalPlaces(upper) + shift, decimalPlaces(lower) + shift)
  if (places > 12) return
  const base = scaledReading(value, places)
  const high = upper === undefined ? undefined : base + scaledReading(upper, places - shift)
  const low = lower === undefined ? undefined : base + scaledReading(lower, places - shift)
  if (low !== undefined && high !== undefined && low > high) return
  const lowerLimit = low === undefined ? undefined : format(low, places)
  const upperLimit = high === undefined ? undefined : format(high, places)
  if ((lower && !lowerLimit) || (upper && !upperLimit)) return
  return { ...(lowerLimit && { lowerLimit }), ...(upperLimit && { upperLimit }) }
}

type Callout = { reading: string; hint: SourceInspectionHint; unnamedColumn?: boolean }

function callout(text: string): Callout | undefined {
  // Z-d 表头允许省略直径符号。单独的数量、连字符或乘号不能确认孔组。
  const group = /^(?:(Z\s*[-×x]\s*Ø?d)(?:\s*[:=]\s*|\s+))?([1-9]\d{0,2})\s*[-×x]\s*(Ø)?/iu.exec(text)
  if (group && (group[1] || group[3])) {
    const count = Number(group[2])
    if (count > 200) return
    const reading = text.slice(group[0].length).replace(/通孔$/u, '').trim()
    return { reading, hint: { name: '孔径', point: '孔', count } }
  }

  const pitch = /^(?:D1\s*\/\s*)?PCD\s*[:=]?\s*Ø?\s*/iu.exec(text)
  if (pitch) return { reading: text.slice(pitch[0].length), hint: { name: '分度圆直径' } }

  const radius = /^(SR|R)\s*(?=[.\d≤≥])/u.exec(text)
  if (radius) {
    const name = radius[1] === 'SR' ? '球半径' : '半径'
    return { reading: text.slice(radius[0].length), hint: { name } }
  }

  const diameter = /^(?:(孔径|直径)\s*[:=]?\s*Ø?|Ø)\s*/u.exec(text)
  if (diameter) {
    const reading = text.slice(diameter[0].length)
    if (diameter[1] === '孔径') return { reading, hint: { name: '孔径', point: '孔' } }
    return { reading, hint: { name: '直径' } }
  }

  const label = /^(长度|角度|L(?=[\s:=≤≥]))\s*[:=]?\s*/u.exec(text)
  if (label) {
    const name = label[1] === '角度' ? '角度' : '长度'
    return { reading: text.slice(label[0].length), hint: { name } }
  }

  const column = /^(?:[Dd][123]?|L[12]|H|b|f)(?:\s*[:=]\s*|\s+|(?=[≤≥]))/u.exec(text)
  if (column) {
    const reading = text.slice(column[0].length)
    if (reading.startsWith('Ø')) return { reading: reading.slice(1).trim(), hint: { name: '直径' } }
    return { reading, hint: {}, unnamedColumn: true }
  }
  return { reading: text, hint: {} }
}

/**
 * @param text 单个原图气泡的完整读数。
 * @returns 形位框和轴配合只提示特性名及明示单位。括号内的参考尺寸不预填检验信息。
 */
export function sourceInspectionHint(text: string): SourceInspectionHint {
  if (/\d,\d/u.test(text) && (text.includes('.') || ambiguousGrouping.test(text))) return {}
  const source = text.trim()
    .replace(/(\d),(?=\d)/gu, '$1.')
    .replace(/[∅⌀Φφϕø]/gu, 'Ø')
    .replace(/[−–－]/gu, '-')
    .replace(/＋/gu, '+')
    .replace(/／/gu, '/')
    .replace(/：/gu, ':')
    .replace(/(?:µ|u)m/gu, 'μm')
    .replace(/^([≤≥])\s*Ø/u, 'Ø$1')
  const frame = position.exec(source) ?? flatness.exec(source)
  if (frame) {
    const [, name, value, unit, references] = frame
    if (!name || !value || !/[1-9]/u.test(value)) return {}
    // 基准顺序由原文保留。公差带直径不能作为孔径或尺寸上限。
    const datums = references?.split(/\s+/u) ?? []
    if (new Set(datums).size !== datums.length) return {}
    const hint: SourceInspectionHint = { name }
    if (unit === 'mm' || unit === 'μm') hint.unit = unit
    return hint
  }
  const surface = roughness.exec(source)
  if (surface) {
    const hint: SourceInspectionHint = { name: '表面粗糙度' }
    if (surface[1]) hint.unit = 'μm'
    return hint
  }

  const item = callout(source)
  if (!item) return {}
  const { hint } = item
  const bound = /^([≤≥])\s*/u.exec(item.reading)
  const reading = item.reading.slice(bound?.[0].length ?? 0)
  const match = nominal.exec(reading)
  if (!match?.[1]) return {}
  const value = match[1]
  const diameter = hint.name === '直径' || hint.name === '孔径' || hint.name === '分度圆直径'
  const radiusBound = bound && (hint.name === '半径' || hint.name === '球半径')
  if ((diameter || radiusBound) && (/^[+-]/u.test(value) || !/[1-9]/u.test(value))) return {}
  const tail = reading.slice(match[0].length).trim()
  if (bound && tail) return {}
  const fit = source.startsWith('Ø') && shaftFit.exec(tail)
  if (fit) {
    if (match[2] && fit[1]) return {}
    const unit = match[2] ?? fit[1]
    if (!unit) return { name: '轴径' }
    if (unit === 'mm' || unit === 'μm') return { name: '轴径', unit }
    return {}
  }
  const tolerance = deviations(tail)
  if (tail && !tolerance) return {}
  const microns = match[2] === 'mm' && tolerance?.explicitMicrons
  if (match[2] && tolerance?.unit && match[2] !== tolerance.unit && !microns) return {}

  const unit = match[2] ?? tolerance?.unit
  if (unit === '°') {
    if (item.unnamedColumn || (hint.name && hint.name !== '角度')) return {}
    hint.name = '角度'
    hint.unit = unit
  } else if (unit === 'mm' || unit === 'μm') {
    if (hint.name === '角度') return {}
    // 偏差以微米标注时，标称尺寸本身可能用毫米，须有独立的单位依据。
    if (!match[2] && unit === 'μm') return hint
    hint.unit = unit
  }
  if (bound) {
    const places = decimalPlaces(value)
    const limit = format(scaledReading(value, places), places)
    if (!limit) return {}
    if (bound[1] === '≤') hint.upperLimit = limit
    else hint.lowerLimit = limit
  }
  const range = tolerance && limits(value, tolerance.upper, tolerance.lower, microns ? 3 : 0)
  if (!item.unnamedColumn && (unit || range)) hint.name ??= '长度'
  return { ...hint, ...range }
}

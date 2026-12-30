/** Parse an explicitly located shaft surface independently of cuts on the same segment. */
import type { FeatureResult } from './cad-draft-stem-features.ts'
import { stemSegment, type Segment } from './cad-draft-stem-input.ts'

export const roughnessMarker = /粗糙|(?:Ra|Rz)(?![a-z])|外圆.*(?:μm|微米)/iu
const surface = /^外圆(?:柱面|表面|面)?(?:的)?/u
const finish = /^(?:表面)?粗糙度?/u
const operation = /^(?:调整|修改|更改|改|设|换)?(?:为|成|到|至|是|[:：=])/u
const removal = /(?:必须|要求|需|须|禁止|不得|不允许|不准|不指定|未指定|不要求)去除材料/u
const separator = /^[，,、；;。]+/u
const unitPattern = /^(?:单位[为:：=]?)?(?:μm|微米)$/u
const parameterField = '粗糙度参数（Ra 或 Rz）'
const valueField = '粗糙度数值'
const unitField = '粗糙度单位（μm）'
const surfaceField = '粗糙度表面（仅支持轴段外圆）'
export const correction = '完整外圆粗糙度'

type Clause = { text: string; original: string }

/** A comma or conjunction can introduce a second feature under the same segment label. */
export function splitSurfaceClause(clause: Clause, label: string): Clause[] {
  if (!roughnessMarker.test(clause.text)) return [clause]
  const split = /(?:[，,、；;。]\s*|并且?|以及|和|及)(?:同段|该段)?(?=(?:新增|添加|增加|加)?(?:外圆|正面轴向|轴向长圆|长圆键槽|方头|内螺纹|外螺纹|中心孔|B(?:型|\d)))/u
  const parts = clause.original.split(split)
  if (parts.length < 2) return [clause]
  const normalized = clause.text.split(split)
  if (normalized.length !== parts.length) return [clause]
  return normalized.map((text, index) => ({
    original: parts[index]?.trim() ?? text, text: (index ? label : '') + text,
  }))
}

/** Preserve explicit removal requirements and reject unsupported surfaces or units. */
export function stemRoughness(item: Segment, input: string, original: string): FeatureResult {
  const missing: string[] = []
  const mode = input.match(removal)?.[0]
  let text = input.replace(removal, '，').replace(/[，,、；;。]+$/u, '')
  if (!surface.test(text)) missing.push(surfaceField)
  text = text.replace(surface, '').replace(finish, '').replace(operation, '').replace(separator, '')
  const parameter = /^(Ra|Rz)/iu.exec(text)?.[1]
  if (!parameter) missing.push(parameterField)
  text = text.slice(parameter?.length ?? 0).replace(operation, '').replace(separator, '')
  const value = /^\d+(?:\.\d+)?/u.exec(text)?.[0]
  if (!value) missing.push(valueField)
  const unit = text.slice(value?.length ?? 0).replace(separator, '')
  if (!unit) missing.push(unitField)
  if ((unit && !unitPattern.test(unit)) || /\d\s+\d/u.test(original)) {
    return { kind: 'invalid', issue: '仅支持轴段外圆，请明确 Ra 或 Rz、数值及单位 μm，核对表面和材料去除要求' }
  }
  if (missing.length) return { kind: 'missing', fields: missing }
  let material = 'unspecified'
  if (mode && !/^(?:不指定|未指定|不要求)/u.test(mode)) {
    material = /^(?:禁止|不得|不允许|不准)/u.test(mode) ? 'prohibited' : 'required'
  }
  const parsed = stemSegment.safeParse({
    ...item, roughness: {
      parameter: parameter?.toLowerCase() === 'ra' ? 'Ra' : 'Rz', value: Number(value),
      unit: 'μm', removal: material, original,
    },
  })
  if (parsed.success) return { kind: 'ready', item: parsed.data }
  return { kind: 'invalid', issue: '粗糙度须大于 0 且不超过 1000000 μm，最多六位小数，原注法限 1～500 字符' }
}

/** Insert a single confirmed field without interpreting the dimension unit mm as a finish unit. */
export function surfaceAnswer(body: string, fields: string[], detail: string) {
  if (fields[0] === '位置' && !detail) return body
  const mode = body.match(removal)?.[0]
  const keepMode = mode && !removal.test(detail) ? '，' + mode : ''
  if (surface.test(detail)) {
    if (!detail.replace(surface, '')) return fields.includes(surfaceField) ? detail + body : undefined
    return detail + keepMode
  }
  if (/^(?:Ra|Rz)(?=\d)/iu.test(detail) && surface.test(body)) return '外圆' + detail + keepMode
  if (fields.includes(valueField) && fields.includes(unitField) && /^\d+(?:\.\d+)?(?:μm|微米)$/u.test(detail)) {
    return body.replace(/(Ra|Rz)/iu, parameter => parameter + detail)
  }
  if (fields.length !== 1) return
  if (fields[0] === unitField && unitPattern.test(detail)) return body + '，' + detail
  if (fields[0] === parameterField && /^(Ra|Rz)$/iu.test(detail)) {
    return body.replace(/(?=\d+(?:\.\d+)?(?:μm|微米))/u, detail)
  }
  if (fields[0] === valueField && /^\d+(?:\.\d+)?$/u.test(detail)) {
    return body.replace(/(Ra|Rz)/iu, parameter => parameter + detail)
  }
}

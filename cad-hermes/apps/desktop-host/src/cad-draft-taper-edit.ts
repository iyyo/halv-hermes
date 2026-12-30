/** Bind explicit pin edits to the saved bolt circle, including a single hole-type replacement. */
import { readBlindHole } from './cad-draft-blind-hole.ts'
import { readRecess } from './cad-draft-countersink.ts'
import { hasTaperFields, originalNote, patternTaper, taperFields } from './cad-draft-group-note.ts'
import { revisedGroupRecess } from './cad-draft-group-recess.ts'
import type { FlangeChanges } from './cad-draft-flange.ts'
import type { FlangeSection } from './cad-draft-section.ts'
import { readTaperPin, taperMarker, taperQuestions, type TaperPin } from './cad-draft-taper-pin.ts'

const change = /(?:修改|更改|改|调整|换|设|切换)(?:成|为|到|至|回)/gu
const replace = /^(?:同组)?(通孔|盲孔|圆柱沉孔|锥形沉孔|沉头孔|沉孔|孔组|锥销孔)组?(?:修改|更改|改|换|设|切换|恢复)(?:为|成|到|至|回)/u
const invalid = '请确认锥销孔大端加工面、标称径基准、锥度及引用规格，切换孔型时请明确原孔型。'

/**
 * @param edit - Group-local edit without its selector.
 * @param source - User wording including spacing in the specification.
 * @returns A named transition or a partial update to the selected pin.
 */
export function revisedGroupTaper(edit: string, source: string): FlangeChanges | undefined {
  if (!hasTaperFields(edit) && !/^(?:大端|标称孔径基准|引用规格)/u.test(edit)) return
  if (/^(?:圆)?锥销孔(?:数|的数量|的?(?:直径|孔?径)(?!基准))/u.test(edit)) return
  const normalized = edit.replace(/圆锥销孔/gu, '锥销孔')
  const previous = replace.exec(normalized)
  const target = normalized.replace(replace, '')
  if (previous?.[1] === '锥销孔' && /沉孔|沉头孔|埋头孔|⌵|⌴/u.test(target)) {
    const next = revisedGroupRecess('改为' + target)
    if (!next?.counterbore && !next?.countersink) return { recessIssue: invalid }
    return { ...next, taperPin: null }
  }
  if (previous?.[1] === '锥销孔' && /盲孔|平底孔|通孔/u.test(target)) {
    return revisedTaperPin(normalized, originalNote(source, [target]))
  }
  if (/取消|去掉|删除|移除|清除/u.test(normalized)) return revisedTaperPin(normalized, source)
  const body = target.replace(change, '').replace(/改(?=正面|背面|反面|1[:：])/gu, '')
    .replace(/^(?:新增|增加|添加|加上?|修改|调整|更改|改)/u, '')
  const clauses = taperFields(body)
  if (!clauses?.length) return { recessIssue: invalid }
  const details = patternTaper(clauses, source.replace(change, ''), {})
  const switching = /^(?:改为|改成|切换为|换成)/u.test(normalized) && taperMarker.test(body)
  let previousHole = previous?.[1]
  if (switching) previousHole = '孔组'
  return {
    ...details.taperPin && { taperPin: details.taperPin },
    ...details.taperIssue && { taperIssue: details.taperIssue },
    ...previousHole && { previousHole },
    ...!taperMarker.test(body) && { taperOnly: true },
  }
}

/** Parse a named pin edit or an explicit transition to another machining operation. */
export function revisedTaperPin(edit: string, source: string): FlangeChanges | undefined {
  if (/法兰|阀杆|端视图|分度圆|轴段|键槽|螺纹/u.test(edit)) return
  edit = edit.replace(/圆锥销孔/gu, '锥销孔')
  if (/^(?:(?:取消|去掉|删除|移除|清除)(?:同组)?锥销孔组?|锥销孔(?:取消|去掉|删除))(?:[，,]?改为通孔)?$/u.test(edit)) {
    return { taperPin: null }
  }
  const previousHole = replace.exec(edit)?.[1]
  const target = edit.replace(replace, '')
  if (previousHole === '锥销孔') {
    if (target === '通孔') return { taperPin: null }
    const parts = target.split(/[，,、；;。]/u)
    if (/盲孔|不通孔|非通孔|平底孔/u.test(target)) {
      const { remaining, blindHole, blindIssue } = readBlindHole(parts, source)
      if (!blindHole || remaining.length) return { recessIssue: invalid }
      return { taperPin: null, blindHole: { ...blindHole, original: source.trim() }, ...blindIssue && { blindIssue } }
    }
    if (/沉孔|沉头孔|⌵|⌴/u.test(target)) {
      const { remaining, countersink, counterbore, recessIssue } = readRecess(parts, source)
      if (remaining.length || recessIssue || (!counterbore && !countersink)) return { recessIssue: invalid }
      return { taperPin: null, ...counterbore && { counterbore }, ...countersink && { countersink } }
    }
  }
  const named = taperMarker.test(edit)
  if (!named && !/^(?:锥度|大端加工面|标称孔径基准|引用规格)/u.test(edit)) return
  const body = target.replace(change, '').replace(/^(?:新增|增加|添加|加上?|修改|调整|更改)/u, '')
    .replace(/^锥销孔组?的?/u, '').replace(/^(正面|背面|反面)锥销孔/u, '$1大端')
  if (!previousHole && body === edit.replace(/^锥销孔组?的?/u, '')) return
  const parts = body.split(/[，,、；;。]/u).filter(Boolean)
  const { remaining, taperPin, taperIssue } = readTaperPin(parts, source.replace(change, ''))
  if (remaining.length) return { recessIssue: invalid }
  const original = source.trim().replace(/[。！!]+$/u, '')
  if (original.length <= 256 && !/[\r\n]/u.test(original)) taperPin.original = original
  return { taperPin, ...taperIssue && { taperIssue }, ...previousHole && { previousHole } }
}

interface PriorGroup {
  id: string
  holeCount?: number
  holeDiameter?: number
  thickness?: number
  counterbore?: object
  countersink?: object
  blindHole?: object
  taperPin?: TaperPin
}

/** Resolve inherited dimensions and preserve an explicit clear while requesting missing fields. */
export function taperRevision(parent: PriorGroup, changes: FlangeChanges): FlangeSection | string | undefined {
  const thickness = changes.thickness ?? parent.thickness
  const holeDiameter = changes.holeDiameter ?? parent.holeDiameter
  if ((changes.taperOnly || changes.taperPin === null) && !parent.taperPin) return '当前法兰版本没有锥销孔，请核对孔型。'
  if (changes.taperPin === undefined) {
    if (!parent.taperPin) return
    if (changes.blindHole || changes.counterbore || changes.countersink || changes.counterboreDepth !== undefined || changes.throughOnly) {
      return '当前孔组为锥销孔，请明确取消锥销孔或切换孔型。'
    }
    return taperQuestions(parent, holeDiameter, thickness)[0]
  }
  if (changes.taperPin === null && !changes.blindHole && !changes.countersink && !changes.counterbore) return
  if (!parent.holeCount || !holeDiameter) return '请确认法兰孔数和标称孔径。'
  const clear = parent.blindHole ? 'blindHole' : parent.counterbore ? 'counterbore' : parent.countersink ? 'countersink' : undefined
  const prior = changes.previousHole
  if (clear && !prior) return '请明确将原盲孔或沉孔切换为锥销孔，同组不能混用。'
  if (prior && prior !== '孔组') {
    const matches = parent.taperPin ? prior === '锥销孔' : parent.blindHole ? prior === '盲孔'
      : parent.counterbore ? /^(?:圆柱)?沉孔$/u.test(prior) : parent.countersink ? /^(?:锥形沉孔|沉孔|沉头孔)$/u.test(prior) : prior === '通孔'
    if (!matches) return '指定的原孔型与已保存版本不符，请核对。'
  }
  const taperPin = { ...parent.taperPin, ...changes.taperPin }
  if (parent.taperPin) {
    if (parent.taperPin.original) taperPin.original = parent.taperPin.original
    else delete taperPin.original
  }
  return {
    route: 'flange-section', flange: undefined, generic: false, thickness,
    ...changes.taperPin && { taperPin, taperIssue: changes.taperIssue },
    ...changes.blindHole && { blindHole: changes.blindHole, blindIssue: changes.blindIssue },
    ...changes.counterbore && { counterbore: changes.counterbore },
    ...changes.countersink && { countersink: changes.countersink },
    revision: {
      parentId: parent.id, holeCount: parent.holeCount, holeDiameter, inheritedThickness: parent.thickness,
      ...clear && { clear }, ...changes.taperPin === null && { clear: 'taperPin' as const },
    },
  }
}

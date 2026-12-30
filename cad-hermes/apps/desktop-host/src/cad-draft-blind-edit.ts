/** Interpret explicit changes to the one bolt-circle group, then bind them to the saved version. */
import { blindMarker, blindQuestions, readBlindHole, type BlindHole } from './cad-draft-blind-hole.ts'
import { readRecess } from './cad-draft-countersink.ts'
import type { FlangeChanges } from './cad-draft-flange.ts'
import type { FlangeSection } from './cad-draft-section.ts'

const replace = /(?:修改|更改|改|调整|换|设|切换)(?:成|为|到|至)/gu
const removal = /^(?:取消|去掉|移除|清除|删除)(?:同组)?盲孔(?:组|加工)?(?:[，,]?改为通孔)?$/u
const through = /^(?:同组)?(?:盲孔组?|孔组|螺栓孔)?(?:改|换|恢复|切换)(?:成|为|回)通孔$/u
const feature = /^(?:(?:同组|各|每个)?(?:通孔|螺栓孔|孔组|盲孔|沉孔|圆柱沉孔|锥形沉孔|沉头孔))?(?:修改|更改|改|换|设|切换)(?:为|成|到|至)/u
const update = /^(?:新增|增加|添加|加上?|修改|调整|更改)/u
const thickness = /^(?:基体净?|本体净?|净)厚度?([0-9]+(?:\.[0-9]+)?)(?:mm|毫米)?$/iu
const invalid = '请明确同组盲孔的加工面、有效圆柱深及另计钻尖深或平底，切换孔型时明确要取消的加工。'

/** A change of hole type must be explicit. A second machining operation is never inferred. */
export function revisedBlindHole(edit: string, source: string): FlangeChanges | undefined {
  if (removal.test(edit) || through.test(edit) || /^盲孔(?:取消|去掉|移除|删除)$/u.test(edit)) return { blindHole: null }
  if (!blindMarker.test(edit) && !/^(?:有效圆柱|圆柱|有效)深/u.test(edit)) return
  if (/法兰|阀杆|轴段|键槽|螺纹|端视图|分度圆|^第.+段|^(?:左端|右端|中段)/u.test(edit)) return
  const switchFromBlind = /^(?:盲孔组?(?:改|换|切换)(?:成|为)|取消盲孔[，,]?(?:并)?(?:改为|增加|添加)?)/u
  const replacement = edit.replace(switchFromBlind, '')
  if (replacement !== edit && /沉孔|沉头孔|⌵|⌴/u.test(replacement)) {
    const parts = replacement.replace(/^通孔[，,]?(?:并|带)?/u, '').split(/[，,、；;。]/u)
    const { remaining, countersink, counterbore, recessIssue } = readRecess(parts, source)
    if (remaining.length || recessIssue || (!countersink && !counterbore)) return { recessIssue: invalid }
    if (countersink) delete countersink.original
    return { blindHole: null, ...counterbore && { counterbore }, ...countersink && { countersink } }
  }
  const switching = feature.test(edit) || /^(?:取消|去掉)(?:圆柱|锥形)?沉孔[，,并]/u.test(edit)
  const prior = /^(?:取消|去掉)?(圆柱沉孔|锥形沉孔|沉头孔|沉孔)/u.exec(edit)?.[1]
  const body = edit.replace(/^(?:取消|去掉)(?:圆柱|锥形)?沉孔[，,并]+/u, '').replace(update, '')
    .replace(/^(?:同组)?(?:通孔|螺栓孔|孔组|圆柱沉孔|锥形沉孔|沉头孔|沉孔)(?=(?:改|换|切换|设))/u, '')
    .replace(replace, '')
  if (edit === body) return
  const clauses = body.split(/(?:[，,、；;。]|并且?|同时|和|以及|及)+/u)
  const { remaining, blindHole, blindIssue } = readBlindHole(clauses, source, { blindHole: {} })
  const size = remaining.length === 1 ? thickness.exec(remaining[0] ?? '') : undefined
  if (!blindHole || (remaining.length && !size)) return { recessIssue: invalid }
  if (size && !(Number(size[1]) > 0 && Number(size[1]) <= 1e6)) return { recessIssue: invalid }
  blindHole.original = source.trim().replace(/[。！!]+$/u, '')
  return {
    blindHole, ...blindIssue && { blindIssue }, ...switching && { switchHole: true }, ...prior && { previousRecess: prior },
    ...size && { thickness: Number(size[1]) },
  }
}

interface PriorGroup {
  id: string
  holeCount?: number
  holeDiameter?: number
  thickness?: number
  counterbore?: object
  countersink?: object
  blindHole?: BlindHole
}

/** Resolve partial depth edits and carry explicit clear operations through a clarification. */
export function blindRevision(parent: PriorGroup, changes: FlangeChanges): FlangeSection | string | undefined {
  const thickness = changes.thickness ?? parent.thickness
  if (changes.blindHole === null && !parent.blindHole) return '当前法兰版本没有盲孔，请核对原孔型。'
  if (parent.blindHole && changes.blindHole === undefined) {
    if (changes.countersink || changes.counterboreDepth !== undefined || changes.throughOnly) {
      return '当前孔组为盲孔，请明确取消盲孔或切换孔型。'
    }
    if (changes.thickness && blindQuestions(parent, thickness).length) return '改后基体净厚须大于盲孔圆柱深与钻尖深之和。'
  }
  if (changes.blindOnly && !parent.blindHole) return '当前孔组为通孔，请先确认是否改为盲孔。'
  if (!changes.blindHole && !(changes.blindHole === null && (changes.counterbore || changes.countersink))) return
  const clear = parent.counterbore ? 'counterbore' : parent.countersink ? 'countersink' : undefined
  if (changes.previousRecess && (!clear || (changes.previousRecess !== '沉孔' &&
    (changes.previousRecess === '圆柱沉孔') !== !!parent.counterbore))) return '指定的原沉孔类型与当前法兰版本不符，请核对孔型。'
  if (clear && !changes.switchHole) return '请确认将原沉孔组切换为盲孔，同组不支持复合加工。'
  if (!parent.holeCount) return '请确认原法兰孔数。'
  const blindHole = { ...parent.blindHole, ...changes.blindHole }
  if (parent.blindHole?.original) blindHole.original = parent.blindHole.original
  return {
    route: 'flange-section', flange: undefined, generic: false, thickness,
    ...changes.blindHole && { blindHole, blindIssue: changes.blindIssue },
    ...changes.counterbore && { counterbore: changes.counterbore },
    ...changes.countersink && { countersink: changes.countersink },
    revision: {
      parentId: parent.id, holeCount: parent.holeCount, holeDiameter: parent.holeDiameter,
      inheritedThickness: parent.thickness,
      ...clear && { clear }, ...changes.blindHole === null && { clear: 'blindHole' as const },
    },
  }
}

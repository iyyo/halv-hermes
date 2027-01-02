/** Resolve an ordinal against the saved order and an ID against the saved identity. */
import { blindRevision } from './cad-draft-blind-edit.ts'
import { flatnessRevision } from './cad-draft-flatness-edit.ts'
import { positionRevision } from './cad-draft-position-edit.ts'
import { positionConflict } from './cad-draft-position.ts'
import { blindQuestions } from './cad-draft-blind-hole.ts'
import { patternRecessQuestions } from './cad-draft-group-recess.ts'
import { taperClearance } from './cad-draft-group-clearance.ts'
import { taperRevision } from './cad-draft-taper-edit.ts'
import { taperQuestions } from './cad-draft-taper-pin.ts'
import type { FlangeChanges } from './cad-draft-flange.ts'
import type { DrawingRequest } from './cad-draft-parameters.ts'
import type { FlangeSection } from './cad-draft-section.ts'
import type { AdditionalGroups } from './cad-draft-groups.ts'

type Parent = NonNullable<Extract<DrawingRequest, { route: 'flange-revision' }>['parent']>
type GroupEdit = { parentId: string; holeCount: number; additionalGroups: AdditionalGroups }

/**
 * @param parent - Successful delivery in this session.
 * @param changes - Only explicitly requested dimensions.
 * @returns A refusal, a feature dialogue, a full replacement array, or the ordinary top-level edit path.
 */
export function groupRevision(parent: Parent, changes: FlangeChanges): string | FlangeSection | GroupEdit | undefined {
  if (changes.position !== undefined) return positionRevision(parent, changes)
  if (changes.flatness !== undefined) return flatnessRevision(parent, changes)
  const result = resolveRevision(parent, changes)
  if (parent.position && typeof result !== 'string') {
    const groups = parent.additionalGroups ?? []
    const target = changes.target
    const id = target?.id || groups[(target?.ordinal ?? 1) - 2]?.id
    const body = id ? { ...parent, additionalGroups: groups.map(item => item.id === id ? { ...item, ...changes } : item) }
      : { ...parent, ...changes }
    const conflict = positionConflict(parent.position, body)
    if (conflict) return conflict + '，请先修改或取消原位置度。'
  }
  if (!parent.additionalGroups?.length || typeof result === 'string') return result
  if (result && 'route' in result) {
    if (result.revision) result.revision.geometry = parent
    return result
  }
  if (result) return taperClearance(parent, [parent, ...result.additionalGroups]) ?? result
  const first = { ...parent, ...changes }
  if (changes.raisedFace) first.raisedFace = { ...parent.raisedFace, ...changes.raisedFace }
  if (changes.countersink) first.countersink = { ...parent.countersink, ...changes.countersink }
  if (changes.removeRecess || changes.counterboreDepth === null) delete first.counterbore
  if (changes.removeRecess) delete first.countersink
  if (changes.counterboreDepth && first.counterbore) first.counterbore = { ...first.counterbore, depth: changes.counterboreDepth }
  return taperClearance(first, [first, ...parent.additionalGroups])
}

function resolveRevision(parent: Parent, changes: FlangeChanges): string | FlangeSection | GroupEdit | undefined {
  const groups = parent.additionalGroups ?? []
  const { target, holeCount, holeDiameter, pitchDiameter, direction, startAngleDegrees } = changes
  const first = !target || (target.ordinal === 1 && !target.id)
  const index = target?.id ? groups.findIndex(item => item.id === target.id) : (target?.ordinal ?? 1) - 2
  if (!first && (!groups[index] || (target.ordinal && index !== target.ordinal - 2))) {
    return '指定孔组不存在或序号与 ID 不一致，请核对保存版本中的孔组。'
  }
  if (groups.length && !target && !changes.fullSection && changes.thickness === undefined && changes.raisedFace === undefined) {
    return '请明确要修改的孔组（第一组或附加组 ID）。'
  }
  const total = groups.reduce((sum, group, i) => sum + (!first && i === index ? holeCount ?? group.holeCount : group.holeCount),
    (first ? holeCount : undefined) ?? parent.holeCount ?? 0)
  if (total > 1994) return '法兰总孔数不得超过1994。'
  if (first) {
    if (changes.thickness) {
      for (const item of groups) {
        const issue = item.taperPin && taperQuestions({ taperPin: item.taperPin }, item.holeDiameter, changes.thickness)[0]
        if (issue) return item.id + ' 锥销孔与改后厚度冲突，' + issue
      }
    }
    if (changes.thickness && groups.some(item => patternRecessQuestions(item, changes.thickness).length)) {
      return '改后厚度与附加组沉孔冲突，请核对深度或全角。'
    }
    if (changes.thickness && groups.some(item =>
      item.blindHole && blindQuestions({ blindHole: item.blindHole }, changes.thickness).length)) {
      return '改后基体净厚须大于各组盲孔圆柱深与钻尖深之和。'
    }
    let pending = taperRevision(parent, changes) ?? blindRevision(parent, changes)
    if (!pending && changes.counterbore?.diameter !== undefined) {
      if (!parent.counterbore) return '当前主组未确认圆柱沉孔，请核对原孔型。'
      if (!parent.holeCount || !parent.holeDiameter) return '请确认原法兰主组孔数和通孔直径。'
      pending = {
        route: 'flange-section', generic: false, flange: undefined, thickness: parent.thickness,
        counterbore: { ...parent.counterbore, diameter: changes.counterbore.diameter },
        revision: { parentId: parent.id, holeCount: parent.holeCount, holeDiameter: parent.holeDiameter,
          inheritedThickness: parent.thickness },
      }
    }
    if (typeof pending === 'object' && pending.revision && parent.additionalGroups) {
      pending.revision.additionalGroups = parent.additionalGroups
    }
    return pending
  }
  const selected = groups[index]
  if (!selected || !parent.holeCount) return '请确认原法兰孔组。'
  if (changes.recessIssue) return changes.recessIssue
  if (Object.keys(changes).some(key => ![
    'target', 'holeCount', 'holeDiameter', 'pitchDiameter', 'startAngleDegrees', 'direction',
    'blindHole', 'blindIssue', 'blindOnly', 'throughOnly', 'switchHole',
    'taperPin', 'taperIssue', 'taperOnly', 'previousHole',
    'counterbore', 'counterboreDepth', 'countersink', 'removeRecess', 'previousRecess', 'recessIssue',
  ].includes(key))) return '附加组仅支持通孔、盲孔、圆柱沉孔、锥形沉孔或锥销孔，请核对修改项。'
  const updated = { ...selected }
  if (changes.switchHole && changes.throughOnly) {
    if (!selected.blindHole && !selected.counterbore && !selected.countersink && !selected.taperPin) return '指定组已是普通通孔，请核对孔型。'
    delete updated.blindHole
    delete updated.taperPin
    delete updated.counterbore
    delete updated.countersink
    return { parentId: parent.id, holeCount: parent.holeCount,
      additionalGroups: groups.map(item => item.id === selected.id ? updated : item) }
  }
  const prior = {
    holeCount: selected.holeCount, holeDiameter: selected.holeDiameter, id: parent.id,
    ...parent.thickness && { thickness: parent.thickness },
    ...selected.blindHole && { blindHole: selected.blindHole },
    ...selected.counterbore && { counterbore: selected.counterbore },
    ...selected.countersink && { countersink: selected.countersink },
    ...selected.taperPin && { taperPin: selected.taperPin },
  }
  const pin = taperRevision(prior, changes)
  if (typeof pin === 'string') return selected.id + ' ' + pin
  if (pin?.revision) {
    pin.revision.holeCount = parent.holeCount
    pin.revision.additionalGroups = groups
    pin.revision.targetId = selected.id
    return pin
  }
  if (changes.taperPin === null) delete updated.taperPin
  if (changes.removeRecess || changes.counterboreDepth === null || changes.countersink === null) {
    if ((!selected.counterbore && !selected.countersink) || (changes.counterboreDepth === null && !selected.counterbore)
      || (changes.countersink === null && !selected.countersink)) return '指定组与要取消的沉孔类型不符，请核对。'
    delete updated.counterbore
    delete updated.countersink
  }
  if (changes.counterbore || changes.countersink || typeof changes.counterboreDepth === 'number') {
    if (selected.blindHole && !changes.switchHole && changes.blindHole !== null) return '该组为盲孔，请明确取消盲孔或切换孔型。'
    if (changes.blindHole === null && !selected.blindHole) return '该组没有盲孔，请核对原孔型。'
    if (changes.previousRecess && !matchesPrior(selected, changes.previousRecess)) return '指定的原孔型与当前组不符。'
    if (!changes.switchHole && ((selected.counterbore && changes.countersink) ||
      (selected.countersink && (changes.counterbore || changes.counterboreDepth)))) {
      return '同组圆柱沉孔与锥形沉孔互斥，请明确切换孔型。'
    }
    if (changes.counterboreDepth && !selected.counterbore) return '指定组未确认圆柱沉孔，请核对孔型。'
    const groupsAfterEdit = holeDiameter ? groups.map(item => item.id === selected.id ? { ...item, holeDiameter } : item) : groups
    const pending: FlangeSection = {
      route: 'flange-section', generic: false, flange: undefined, thickness: parent.thickness,
      revision: { parentId: parent.id, holeCount: parent.holeCount, holeDiameter: holeDiameter ?? selected.holeDiameter,
        inheritedThickness: parent.thickness, additionalGroups: groupsAfterEdit, targetId: selected.id },
    }
    if (changes.countersink) {
      pending.countersink = { ...selected.countersink, ...changes.countersink }
      if (selected.countersink) {
        if (selected.countersink.original) pending.countersink.original = selected.countersink.original
        else delete pending.countersink.original
      }
    } else {
      pending.counterbore = { ...selected.counterbore, ...changes.counterbore }
      if (selected.counterbore) {
        if (selected.counterbore.original) pending.counterbore.original = selected.counterbore.original
        else delete pending.counterbore.original
      }
      if (changes.counterboreDepth) pending.counterbore.depth = changes.counterboreDepth
    }
    return pending
  }
  const pending = blindRevision(prior, changes)
  if (typeof pending === 'string') return pending
  if (pending?.revision) {
    pending.revision.holeCount = parent.holeCount
    pending.revision.additionalGroups = groups
    pending.revision.targetId = selected.id
    return pending
  }
  if (holeCount !== undefined) updated.holeCount = holeCount
  if (holeDiameter !== undefined) updated.holeDiameter = holeDiameter
  if (pitchDiameter !== undefined) updated.pitchDiameter = pitchDiameter
  if (direction) updated.direction = direction
  if (startAngleDegrees !== undefined) updated.startAngleDegrees = startAngleDegrees
  if (changes.blindHole === null) delete updated.blindHole
  if (patternRecessQuestions(updated, parent.thickness).length) return '改后通孔直径与指定组沉孔冲突，请核对尺寸。'
  return { parentId: parent.id, holeCount: parent.holeCount,
    additionalGroups: groups.map(item => item.id === selected.id ? updated : item) }
}

function matchesPrior(group: AdditionalGroups[number], name: string) {
  if (name === '通孔') return !group.blindHole && !group.counterbore && !group.countersink && !group.taperPin
  if (name === '沉孔') return !!(group.counterbore || group.countersink)
  return name === '圆柱沉孔' ? !!group.counterbore : !!group.countersink
}

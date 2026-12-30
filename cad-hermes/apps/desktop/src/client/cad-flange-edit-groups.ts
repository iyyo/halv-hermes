/** Group inputs stay textual until the complete revision is validated. */
import type { FlangeHoleGroup, FlangeRecipe } from '../cad-flange.ts'
import { anglePrecisionIssue } from '../cad-angular-dimension.ts'
import { flatnessCopy, type FlatnessDraft } from './cad-flange-flatness.tsx'
import { positionDraft, positionInput, type PositionDraft } from './cad-flange-position-draft.ts'
import { sectionValues, type SectionValues } from './cad-flange-section-fields.tsx'
import { taperChanged, taperEdit } from './cad-flange-taper.tsx'

type GroupDraft = {
  id: string
  count: string
  diameter: string
  pitch: string
  angle: string
  direction: FlangeRecipe['direction']
  section: SectionValues
  original?: FlangeHoleGroup
}

/** Thickness and drawing-wide callouts persist across group selections. */
export type EditDraft = {
  focusThickness?: boolean
  flatness: FlatnessDraft
  focusFlatness?: boolean
  position: PositionDraft
  focusPosition?: boolean
  primary: GroupDraft
  additional: GroupDraft[]
  selected: string
  reservedIds: ReadonlySet<string>
  attempt?: { key: string; requestId: string }
  error?: string | undefined
  sending?: boolean
}

function groupDraft(recipe: FlangeRecipe, group?: FlangeHoleGroup): GroupDraft {
  const source = group ?? recipe
  return {
    id: group?.id ?? 'g1', count: String(source.holeCount), diameter: String(source.holeDiameter),
    pitch: String(source.pitchDiameter), angle: String(source.startAngleDegrees), direction: source.direction,
    section: sectionValues(group ? { ...group, thickness: recipe.thickness } : recipe),
    ...(group && { original: group }),
  }
}

/**
 * @param recipe Version opened for editing.
 * @param initialGroupId Selected hole's group when starting a fresh draft.
 * @returns Stable group identities, including sparse imported IDs.
 */
export function openEdit(recipe: FlangeRecipe, initialGroupId?: string): EditDraft {
  const additional = (recipe.additionalGroups ?? []).map(group => groupDraft(recipe, group))
  const reservedIds = new Set(additional.map(group => group.id))
  const selected = initialGroupId && reservedIds.has(initialGroupId) ? initialGroupId : 'g1'
  const flatness: FlatnessDraft = {
    face: recipe.flatness?.face ?? 'none',
    tolerance: String(recipe.flatness?.tolerance ?? ''),
    original: recipe.flatness?.original ?? '',
  }
  return { primary: groupDraft(recipe), additional, selected, reservedIds, flatness, position: positionDraft(recipe.position) }
}

/**
 * @param draft Current version inputs.
 * @returns A new through group with empty dimensions to avoid duplicating an existing pattern.
 */
export function addGroup(draft: EditDraft): EditDraft {
  const reservedIds = new Set(draft.reservedIds)
  let index = 2
  for (const id of reservedIds) index = Math.max(index, Number(id.slice(1)) + 1)
  if (index > 999999) index = 2
  while (reservedIds.has('g' + String(index))) index++
  const id = 'g' + String(index)
  reservedIds.add(id)
  const group: GroupDraft = {
    id, count: '', diameter: '', pitch: '', angle: '0', direction: 'counterclockwise',
    section: { ...sectionValues({}), thickness: draft.primary.section.thickness },
  }
  return { ...draft, additional: [...draft.additional, group], reservedIds, selected: id, error: undefined }
}

/**
 * @param draft Current version inputs.
 * @param changes Fields from the selected group, including shared base thickness.
 * @returns Updated draft without changing other groups' machining parameters.
 */
export function updateGroup(draft: EditDraft, changes: Partial<GroupDraft>): EditDraft {
  const { primary, selected } = draft
  if (selected === primary.id) return { ...draft, primary: { ...primary, ...changes }, error: undefined }
  const thickness = changes.section?.thickness ?? primary.section.thickness
  return {
    ...draft, error: undefined,
    primary: { ...primary, section: { ...primary.section, thickness } },
    additional: draft.additional.map(group => group.id === selected ? { ...group, ...changes } : group),
  }
}

function missingBlindInput(section: SectionValues, thickness: string) {
  if (section.holeType !== 'blind') return
  if (!thickness) return '请补充法兰基体净厚，以校验盲孔底部余量。'
  if (!section.blindFace) return '请选择盲孔加工面。'
  if (!section.blindDepth) return '请填写盲孔圆柱深。'
  if (!section.bottom) return '请选择平底或钻尖。'
  if (section.bottom === 'tip' && !(Number(section.tipDepth) > 0)) return '钻尖深须大于 0，平底请选择“平底”。'
}

type Machining = Pick<FlangeRecipe, 'blindHole' | 'counterbore' | 'countersink' | 'taperPin'>

/**
 * @param section Pending fields including inactive inputs retained for type switches.
 * @param taperPin Parsed taper inputs, when the selected operation is a taper pin hole.
 * @returns Only the selected machining operation for the revision.
 */
export function machiningValues(section: SectionValues, taperPin?: FlangeRecipe['taperPin']): Machining {
  if (section.holeType === 'taperPin' && taperPin) return { taperPin }
  if (section.holeType === 'blind' && section.blindFace) {
    return { blindHole: {
      face: section.blindFace, depth: Number(section.blindDepth), tipDepth: section.bottom === 'flat' ? 0 : Number(section.tipDepth),
    } }
  }
  if (section.holeType !== 'through' || section.face === 'none') return {}
  const recess = { face: section.face, diameter: Number(section.diameter) }
  return section.recessType === 'counterbore'
    ? { counterbore: { ...recess, depth: Number(section.depth) } }
    : { countersink: { ...recess, angleDegrees: Number(section.angleDegrees) } }
}

/**
 * @param before Parent machining values.
 * @param after Proposed machining values.
 * @returns Changed operations independent of the source callout.
 */
export function machiningChanges(before: Machining, after: Machining) {
  const { blindHole, counterbore, countersink } = after
  return {
    pinChanged: taperChanged(before.taperPin, after.taperPin),
    blindChanged: blindHole?.face !== before.blindHole?.face || blindHole?.depth !== before.blindHole?.depth ||
      blindHole?.tipDepth !== before.blindHole?.tipDepth,
    counterboreChanged: counterbore?.face !== before.counterbore?.face ||
      counterbore?.diameter !== before.counterbore?.diameter || counterbore?.depth !== before.counterbore?.depth,
    countersinkChanged: countersink?.face !== before.countersink?.face ||
      countersink?.diameter !== before.countersink?.diameter || countersink?.angleDegrees !== before.countersink?.angleDegrees,
  }
}

/** @param a Earlier pattern. @param b Proposed pattern. @returns Whether machining values match. */
function sameGroup(a: FlangeHoleGroup, b: FlangeHoleGroup) {
  return a.id === b.id && a.holeCount === b.holeCount && a.holeDiameter === b.holeDiameter &&
    a.pitchDiameter === b.pitchDiameter && a.startAngleDegrees === b.startAngleDegrees && a.direction === b.direction &&
    !Object.values(machiningChanges(a, b)).some(Boolean)
}

function groupValues(group: GroupDraft, thickness: string) {
  const { section } = group
  const holeDiameter = Number(group.diameter)
  const taper = section.holeType === 'taperPin' ? taperEdit(section, holeDiameter, Number(thickness)) : undefined
  const values = {
    id: group.id, holeCount: Number(group.count), holeDiameter,
    pitchDiameter: Number(group.pitch), startAngleDegrees: Number(group.angle), direction: group.direction,
    ...machiningValues(section, taper?.pin),
  }
  const precision = values.countersink && anglePrecisionIssue(values.countersink.angleDegrees)
  const issue = group.angle ? missingBlindInput(section, thickness) ?? precision : '请填写首孔角度。'
  return {
    values: group.original && sameGroup(group.original, values) ? group.original : values,
    issue: taper?.issue ?? issue,
  }
}

function decimalPlaces(text: string) {
  // Number() can round a nonzero tail away before the geometry checks run.
  const [mantissa, exponent = '0'] = text.toLowerCase().split('e')
  const fraction = mantissa?.split('.')[1] ?? ''
  const trailingZeros = mantissa?.replace('.', '').match(/0+$/u)?.[0].length ?? 0
  return fraction.length - trailingZeros - Number(exponent)
}

export function thicknessPrecisionIssue(text: string): string | undefined {
  if (decimalPlaces(text) > 8) return '法兰厚度最多支持 8 位小数，请核对厚度。'
}

function flatnessInputIssue(values: FlatnessDraft, thickness: string) {
  if (values.face === 'none') return
  const copy = flatnessCopy()
  if (!thickness) return copy.needThickness
  if (!values.tolerance) return copy.needTolerance
  if (decimalPlaces(values.tolerance) > 6) return copy.precision
  if (values.original.trim().length > 256) return copy.length
}

/**
 * @param draft All groups, including incomplete inputs hidden by the selector.
 * @param recipe Parent revision.
 * @returns Full replacement list and form errors before shared geometry validation.
 */
export function groupProposal(draft: EditDraft, recipe: FlangeRecipe) {
  const thickness = draft.primary.section.thickness
  const primary = groupValues(draft.primary, thickness)
  const position = positionInput(draft.position, thickness, decimalPlaces(draft.position.tolerance))
  let issue = thicknessPrecisionIssue(thickness) ?? flatnessInputIssue(draft.flatness, thickness) ?? position.issue ?? primary.issue
  const groups: FlangeHoleGroup[] = []
  for (const group of draft.additional) {
    const next = groupValues(group, thickness)
    groups.push(next.values)
    if (!issue && next.issue) issue = group.id.toUpperCase() + ' · ' + next.issue
  }
  const original = recipe.additionalGroups ?? []
  const changed = groups.length !== original.length || groups.some((group, index) => {
    const saved = original[index]
    return !saved || !sameGroup(group, saved)
  })
  return { primary: primary.values, groups, changed, issue, position: position.value }
}

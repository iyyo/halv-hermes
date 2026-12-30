import type { FlangeChanges } from './cad-draft-flange.ts'
import type { Parent } from './cad-draft-parameters.ts'
import type { FlangeSection } from './cad-draft-section.ts'
import { readSide, separateFlatness } from './cad-draft-flatness.ts'
import { bodyEdit } from './cad-draft-thickness.ts'

const remove = /^(?:取消|去掉|删除|移除|清除)/u
const change = /(?:修改|更改|改|调整|切换|换|设)(?:成|为|到|至)/u
const add = /^(?:增加|新增|添加|加上?|补充|补上?|标注|设置|修改|更改|调整)/u
const invalid = '请单独修改基体端面的平面度，明确一个受控面和公差值（mm）。'

/** Keep the named prior face separate from a replacement face. */
export function revisedFlatness(edit: string, source: string): FlangeChanges | undefined {
  if (/阀杆|轴段|分度圆|外径|^画|^绘|^生成/u.test(edit)) return
  edit = edit.replace(/^(?:旧图|原图|上版|上次的?法兰图?)的?/u, '')
  const removing = remove.test(edit) || /(?:取消|去掉|删除|移除|清除)$/u.test(edit)
  if (!removing && !change.test(edit) && !add.test(edit)) return
  const body = removing ? edit.replace(remove, '').replace(/(?:取消|去掉|删除|移除|清除)$/u, '') : edit.replace(add, '')
  const [before = '', after, extra] = body.split(change)
  const previous = readSide(before)
  const prior = previous && (removing || after !== undefined || /^(?:修改|更改|调整)/u.test(edit)) ? previous : undefined
  const target = prior ? { priorFlatnessFace: prior } : {}
  if (removing && /^(?:基体|本体)?(?:正面|背面|反面|前端面|后端面|端面)?的?平面度(?:公差)?$/u.test(body)) {
    return { flatness: null, ...target }
  }
  if (removing || after === '' || extra !== undefined || /\d\s+\d/u.test(source)) {
    return { ...target, flatness: {}, flatnessIssue: invalid }
  }
  let note = body
  if (after !== undefined) {
    if (readSide(after) && /^(?:基体|本体)?(?:正面|背面|端面)?的?平面度(?:受控面|控制面|公差值?)?$/u.test(before)) {
      note = after.replace(/^((?:基体|本体)?(?:正面|背面|反面|前端面|后端面))(?:的?平面度)?/u, '$1平面度')
    } else note = before + after
  }
  const { remaining, flatness, flatnessIssue } = separateFlatness(note)
  const thickness = /^(?:基体净?|本体净?|净)厚度?[为是:：=]?(.+)$/u.exec(remaining)
  const size = bodyEdit(thickness?.[1] ?? '')
  if (!flatness || (remaining && !size?.thickness)) return { ...target, flatness: {}, flatnessIssue: invalid }
  if (flatnessIssue) return { ...target, ...size, flatness, flatnessIssue }
  flatness.original = source.trim().replace(/[。！!]+$/u, '')
  const adding = /^(?:增加|新增|添加|加上?)/u.test(edit)
  return { flatness, ...target, ...size, ...adding && { addFlatness: true } }
}

export function flatnessRevision(parent: Parent, changes: FlangeChanges): FlangeSection | string | undefined {
  if (changes.target) return '平面度属于法兰基体，请单独指定基体正面或背面。'
  const previous = parent.flatness
  if (previous && changes.addFlatness) return '当前版本已有平面度，仅支持一个基体端面，请明确修改或取消原平面度。'
  if (changes.priorFlatnessFace && previous && previous.face !== changes.priorFlatnessFace) {
    return '指定的平面度受控面与原版不符，请核对基体正面或背面。'
  }
  if (changes.flatness === null) {
    if (!previous) return '当前法兰版本没有平面度，请核对原图。'
    return
  }
  if (!parent.holeCount) return '请确认原法兰孔数。'
  if (parent.thickness && changes.thickness && changes.thickness !== parent.thickness) return invalid
  const flatness = { ...previous, ...changes.flatness }
  if (previous) delete flatness.original
  if (flatness.original && flatness.original.length > 256) return '平面度原注法须为 1～256 字符，请重新确认。'
  return {
    route: 'flange-section', flange: undefined, generic: false, thickness: parent.thickness ?? changes.thickness,
    flatness, flatnessIssue: changes.flatnessIssue,
    revision: {
      parentId: parent.id, holeCount: parent.holeCount, inheritedThickness: parent.thickness,
      ...previous && { editingFlatness: true },
      ...parent.additionalGroups && { additionalGroups: parent.additionalGroups },
    },
  }
}

/** Keep the named prior group separate from a replacement group and from the locating hole. */
import type { FlangeChanges } from './cad-draft-flange.ts'
import type { Parent } from './cad-draft-parameters.ts'
import type { FlangeSection } from './cad-draft-section.ts'
import { invalidTolerance, positionSchema, type Position, type PositionDetails } from './cad-draft-position.ts'
import { positionGroup, separatePosition } from './cad-draft-position-note.ts'
import { bodyEdit } from './cad-draft-thickness.ts'

const remove = /^(?:取消|去掉|删除|移除|清除)|(?:取消|去掉|删除|移除|清除)$/u
const add = /^(?:增加|新增|添加|加上?)/u
const prefix = /^(?:增加|新增|添加|加上?|补充|补上?|标注|设置|修改|更改|调整)/u
const change = /(?:修改|更改|改|调整|切换|换|设)(?:成|为|到|至)/u
const invalid = '请单独确认位置度的受控孔组、公差带直径和基准顺序，其他修改请分开提出'
const mismatch = '指定的位置度受控孔组与原版不符，请核对孔组编号。'

/** @param edit - Normalized edit command. @param source - Original user text.
 * @returns An explicit removal, a partial edit or an unresolved request.
 */
export function revisedPosition(edit: string, source: string): FlangeChanges | undefined {
  if (/阀杆|轴段|^画|^绘|^生成|^出一张|^新绘/u.test(edit)) return
  edit = edit.replace(/^(?:旧图|原图|上版|上次的?法兰图?)的?/u, '')
  const removing = remove.test(edit)
  if (!removing && !prefix.test(edit) && !change.test(edit) && !/改|取消|删除|去掉|移除/u.test(edit)) return
  const body = edit.replace(removing ? remove : prefix, '')
  const target = positionGroup(body)
  const prior = { ...target && { priorPositionGroup: target.groupId }, ...add.test(edit) && { addPosition: true } }
  if (removing && /^(?:孔组|螺栓孔组?)?位置度(?:公差)?$/u.test(target?.rest ?? body)) {
    return { ...prior, position: null }
  }
  const blocked = { ...prior, position: {}, positionIssue: invalid }
  if (removing || /\d\s+\d/u.test(source)) return blocked
  const [before = '', after, extra] = body.split(change)
  if (extra !== undefined || after === '') return blocked
  let note = body
  if (after !== undefined) {
    const selector = positionGroup(before)?.rest ?? before
    if (/^(?:孔组)?位置度的?(?:受控孔组|孔组)?$/u.test(selector) && positionGroup(after)) {
      note = after.includes('位置度') ? after : '位置度，' + after
    } else if (before.endsWith('基准') || before.endsWith('基准顺序')) {
      note = before.replace(/的?基准(?:顺序)?$/u, '') + '，基准' + after.replace(/^基准/u, '')
    } else note = before + after
  }
  const { remaining, position, positionIssue } = separatePosition(note, true)
  const thickness = /^(?:基体净?|本体净?|净)厚度?[为是:：=]?(.+)$/u.exec(remaining)
  const size = bodyEdit(thickness?.[1] ?? '')
  if (!position || (remaining && !size?.thickness)) return blocked
  if (positionIssue) return { ...prior, ...size, position, positionIssue }
  if (after !== undefined && !position.tolerance && !position.datums && !position.groupId) return blocked
  position.original = source.trim().replace(/[。！!]+$/u, '')
  if (position.original.length > 256) return { ...prior, position: {}, positionIssue: '位置度原注法须为 1～256 字符' }
  return { ...prior, ...size, position }
}

/** @param parent - Saved version selected by the conversation. @param changes - Explicit changes.
 * @returns A section carrying the original group geometry until clarification completes.
 */
export function positionRevision(parent: Parent, changes: FlangeChanges): FlangeSection | string | undefined {
  const previous = parent.position
  if (previous && changes.addPosition) return '当前版本已有位置度，仅支持一个受控孔组，请明确修改或取消原位置度。'
  if (previous && changes.priorPositionGroup && changes.priorPositionGroup !== previous.groupId) return mismatch
  if (changes.position === null) {
    if (!previous) return '当前法兰版本没有位置度，请核对原图。'
    return
  }
  if (!parent.holeCount) return '请确认原法兰孔数。'
  if (parent.thickness && changes.thickness && parent.thickness !== changes.thickness) return invalid
  const position = { ...previous, ...changes.position }
  if (previous) delete position.original
  if (changes.positionIssue === invalidTolerance) delete position.tolerance
  if (previous && !changes.positionIssue && !changes.position?.tolerance && !changes.position?.datums &&
      (!changes.position?.groupId || changes.position.groupId === previous.groupId)) return invalid
  return {
    route: 'flange-section', generic: false, flange: undefined, thickness: parent.thickness ?? changes.thickness,
    position, ...changes.positionIssue && { positionIssue: changes.positionIssue },
    revision: {
      parentId: parent.id, positionParent: parent, holeCount: parent.holeCount, inheritedThickness: parent.thickness,
      ...parent.additionalGroups && { additionalGroups: parent.additionalGroups },
    },
  }
}

/** @param request - Pending position or a pending dimension. @param answer - User reply.
 * @param otherMissing - A bare number could answer another measurement.
 * @returns A merged position plus untouched clauses for the remaining flange parsers.
 */
export function positionReply(request: FlangeSection, answer: string, otherMissing: boolean):
    (PositionDetails & { remaining: string }) | undefined {
  const prior = request.position
  const text = answer.replace(/\s+/gu, '').replace(/[。！!]+$/u, '')
  const edit = text.includes('位置度') && revisedPosition(text.replace(/^(?:请)?(?:把|将)?/u, ''), answer)
  if (edit && edit.position === null) {
    if (!prior || request.revision || (edit.priorPositionGroup && edit.priorPositionGroup !== prior.groupId)) return
    return { remaining: '' }
  }
  if (edit && edit.priorPositionGroup && request.revision?.positionParent?.position &&
      edit.priorPositionGroup !== request.revision.positionParent.position.groupId) return
  let source = answer
  const bare = /^[+-]?[\d.]+(?:mm|毫米)?$/iu.test(text)
  if (prior && !prior.tolerance && bare) {
    if (otherMissing) return
    source = 'Ø' + answer
  }
  if (prior && !prior.tolerance && /^公差值?(?:改为|改成|[为是:：=])?[-+.\d]/u.test(text)) {
    if (request.flatness && !request.flatness.tolerance) return
    source = answer.replace(/^\s*公差值?(?:改为|改成)?/u, '公差带直径')
  }
  const parsed = edit ? { ...edit, remaining: edit.thickness ? `基体净厚${edit.thickness}` : '' }
    : separatePosition(source, !!prior)
  const { remaining, position: update, positionIssue } = parsed
  if (!update) return {
    remaining: answer, ...prior && { position: prior }, ...request.positionIssue && { positionIssue: request.positionIssue },
  }
  if (request.positionIssue && request.positionIssue !== invalidTolerance && !positionSchema.safeParse(update).success) return
  if (prior?.tolerance && otherMissing && update.tolerance && !/位置度|公差/u.test(text)) return
  const position: Partial<Position> = { ...prior, ...update }
  if (positionIssue === invalidTolerance) delete position.tolerance
  if (prior?.original && !request.positionIssue) position.original = prior.original
  if (request.revision?.positionParent?.position) delete position.original
  return { remaining, position, ...positionIssue && { positionIssue } }
}

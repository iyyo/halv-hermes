/** Parse only a circular raised sealing face with an explicitly supplied working side. */
import { z } from 'zod'
import type { Counterbore } from './cad-draft-counterbore.ts'

const size = z.number().positive().max(1e6)
export const raisedFaceSchema = z.strictObject({ diameter: size, height: size, face: z.enum(['front', 'back']) })
export type RaisedFace = z.infer<typeof raisedFaceSchema>

export const raisedFaceName = /凸台|凸面|突面|RF/iu
const feature = /^(?:带|设有|加|增加)?(?:圆形)?(?:凸台密封面|凸台|凸面|突面|RF)(?:密封面)?(?:[（(]RF[）)])?的?/iu
const side = /(?:工作面|密封面朝向|位于|设在|在)?(?:为|是|[:：=])?(正面|前端面|前面|背面|反面|后端面|后面|front|back)/iu
const width = /^(?:外径|直径)?(?:为|[:：=])?[ØΦ]?(\d+(?:\.\d+)?)(?:mm|毫米)?/iu
const height = /^(?:[×x*](?:凸?高度?)?|凸?高度?)(?:为|[:：=])?(\d+(?:\.\d+)?)(?:mm|毫米)?$/iu
const editVerb = /(?:修改|更改|改|调整|换|设)(?:成|为|到|至)/gu
const add = /^(?:新增|增加|添加|加上?)/u
const bodySize = /^(?:基体净?|本体净?|净)厚度?(?:为|是|[:：=])?(\d+(?:\.\d+)?)(?:mm|毫米)?$/iu

function faceField(clause: string, allowShort: boolean) {
  let text = clause.replace(/[（(](正面|背面|反面)[）)]/u, '$1')
  const fields: Partial<RaisedFace> = {}
  const position = side.exec(text)
  if (position) {
    if (position.index && !text.endsWith(position[0]) && !feature.test(text)) return
    fields.face = /正|前|front/iu.test(position[1] ?? '') ? 'front' : 'back'
    text = text.replace(position[0], '')
  }
  const named = feature.test(text)
  if (!named && !allowShort && !/^(?:凸高|工作面)/u.test(clause)) return
  if (!named && text && !/^(?:直径|[ØΦ]|凸?高)/iu.test(text)) return
  text = text.replace(feature, '')
  const diameter = width.exec(text)
  if (diameter) {
    fields.diameter = Number(diameter[1])
    text = text.slice(diameter[0].length)
  }
  if (text) {
    const rise = height.exec(text)
    if (!rise) return
    fields.height = Number(rise[1])
  }
  return fields
}

/** Keep unrelated geometry in the original clauses so the standard template cannot discard it. */
export function readRaisedFace(clauses: string[], previous?: Partial<RaisedFace>, blindGroup = false) {
  if (!previous && !clauses.some(clause => raisedFaceName.test(clause))) return { remaining: clauses }
  const fields: Partial<RaisedFace> = {}
  const remaining: string[] = []
  const alongsideRecess = clauses.some(clause => /沉孔|沉头孔|埋头孔|⌵/u.test(clause))
  for (const clause of clauses) {
    const part = faceField(clause, !alongsideRecess && !blindGroup)
    if (!part || Object.keys(part).some(key => key in fields)) remaining.push(clause)
    else Object.assign(fields, part)
  }
  return { remaining, raisedFace: { ...previous, ...fields } }
}

type FaceContext = {
  outerDiameter: number
  boreDiameter: number
  pitchDiameter: number
  holeDiameter: number
}

/** The larger recess opening affects clearance only on its own face. */
export function raisedFaceQuestions(face: Partial<RaisedFace>, flange?: FaceContext, recess?: Partial<Counterbore>, oppositeBlind = false) {
  const missing: (keyof RaisedFace)[] = []
  if (!face.face) missing.push('face')
  const opening = face.face && recess?.face === face.face ? recess.diameter : flange?.holeDiameter
  if (!face.diameter || face.diameter > 1e6 || face.diameter <= (flange?.boreDiameter ?? 0)
    || (flange && face.diameter >= flange.outerDiameter)
    || (!oppositeBlind && flange && opening && face.diameter + opening >= flange.pitchDiameter)) missing.push('diameter')
  if (!face.height || face.height > 1e6) missing.push('height')
  return missing
}

/** Parse an explicit RF edit. Only a removal command emits null. */
export function revisedRaisedFace(edit: string) {
  if (!raisedFaceName.test(edit) && !/^(?:工作面|凸高|密封面)/u.test(edit)) return
  const remove = /^(?:取消|去掉|移除|清除|删除)/u
  if (remove.test(edit) && !edit.replace(remove, '').replace(feature, '')) return { raisedFace: null }
  const normalized = edit.replace(editVerb, '').replace(/^密封面/u, '凸台密封面')
  const clauses = normalized.split(/[，,、；;]|并且?|同时/u)
  const adding = clauses.some(clause => add.test(clause))
  if (normalized === edit && !adding) return
  const { raisedFace, remaining } = readRaisedFace(clauses.map(clause => clause.replace(add, '')), {})
  if (!raisedFace || (!adding && !Object.keys(raisedFace).length)) return
  if (!remaining.length) return { raisedFace }
  if (remaining.length !== 1) return
  const thickness = Number(bodySize.exec(remaining[0] ?? '')?.[1])
  if (thickness > 0 && thickness <= 1e6) return { raisedFace, thickness }
}

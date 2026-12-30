import { checkValue } from './cad-draft-dimension-change.ts'
import { machiningIssue, stemSegment, type Segment } from './cad-draft-stem-input.ts'
import { measurementIssue, type StemQuestion, type Work } from './cad-draft-stem-question.ts'
import { dimensions, fitWork, position, remove, reviseFit, segmentIndex, shaftFit } from './cad-draft-stem-revision.ts'

const labels = { length: '段长', diameter: '轴径', designation: '轴公差代号' }
type Field = keyof typeof labels
type Edit = { index: number; key: Field; value?: string | number | null; problem?: string }
export type BatchQuestion = {
  field: string
  issue: string
  options: { label: string }[]
} & ({ edits: Edit[]; target: Edit } | { clauses: string[]; replaceAt: number })

const dimension = /^(段长|长度?|轴径|直径|[ØΦ])/u
const directSize = /^(?:为|改为|调整为|改成)?(\d+(?:\.\d+)?)(?:mm|毫米)?$/iu
const describe = (edit: Edit) => '第' + String(edit.index + 1) + '段' + labels[edit.key]

function parseEdit(text: string, index: number, item: Segment): Edit[] | undefined {
  if (shaftFit.test(text.replace(remove, ''))) {
    const fit = reviseFit(item, text)
    const key = 'designation'
    if (typeof fit === 'string') return [{ index, key, problem: fit }]
    return [{ index, key, value: fit.designation ?? null }]
  }
  const name = dimension.exec(text)?.[0]
  if (!name) return
  const key = name.includes('长') ? 'length' : 'diameter'
  const raw = text.slice(name.length)
  const detail = key === 'diameter' ? raw.replace(/(^|从|由|为|至|到|成|→)[ØΦ]/gu, '$1') : raw
  if (/\d(?:[x×*]|e[+-]?)\d/iu.test(detail)) return
  const grade = key === 'diameter' ? /(?<=\d)([a-zA-Z]{1,2}\d{1,2})$/u.exec(detail) : null
  const size = detail.slice(0, grade?.index)
  const direct = directSize.exec(size)
  const next = direct ? Number(direct[1]) : checkValue(size, item[key])
  const edits: Edit[] = []
  if (next === undefined) {
    const problem = /从|由|^\d+.*(?:改|→)/u.test(size) ? '原图为 ' + String(item[key]) + ' mm，请核对后填写新值' : '请填写新值'
    edits.push({ index, key, problem })
  } else if (!stemSegment.shape[key].safeParse(next).success) {
    edits.push({ index, key, problem: '尺寸须为正数，最大 1000000 mm，精确至整微米' })
  } else edits.push({ index, key, value: next })
  if (grade?.[1]) {
    edits.push(/^[a-z]{1,2}\d{1,2}$/u.test(grade[1])
      ? { index, key: 'designation', value: grade[1] }
      : { index, key: 'designation', problem: '请用小写字母和数字' })
  }
  return edits
}

function same(a: Edit, b: Edit) {
  return a.index === b.index && a.key === b.key
}

function option(value: Edit['value']) {
  if (typeof value === 'number') return String(value) + ' mm'
  return value ?? '取消公差'
}

export function batchSummary({ batch, segments }: Work) {
  if (!batch || !('edits' in batch)) return
  const lines = new Map<string, string>()
  for (const edit of batch.edits) {
    const field = describe(edit)
    const item = segments[edit.index]
    if (!item || lines.has(field)) continue
    const prefix = edit.key === 'diameter' ? 'Ø' : ''
    const original = item[edit.key]
    const before = original == null ? '未指定' : prefix + String(original)
    const pending = same(edit, batch.target) || batch.edits.some(other =>
      same(edit, other) && (other.problem || other.value !== edit.value))
    const unit = edit.key === 'designation' ? '' : ' mm'
    lines.set(field, pending ? field + '原值 ' + before + unit
      : field + ' ' + before + ' → ' + prefix + option(edit.value))
  }
  return [...lines.values()].join('  \n')
}

/** 每次都用原图重建整轴，未确认的值不会进入绘图参数。 */
function resolve(work: Work, edits: Edit[]): Work {
  function ask(target: Edit, problem: string, choices: Edit[] = []): Work {
    const field = describe(target)
    const unit = target.key === 'designation' ? '' : '（mm）'
    const options = choices.map(edit => ({ label: option(edit.value) }))
    const issue = field + unit + '，' + problem
    return { ...work, batch: { edits, target, field, issue, options } }
  }
  const pending = edits.find(edit => edit.problem)
  if (pending?.problem) return ask(pending, pending.problem)
  const segments = work.segments.slice()
  const byField = new Map<string, Edit>()
  for (const edit of edits) {
    const id = describe(edit)
    const prior = byField.get(id)
    if (prior && prior.value !== edit.value) {
      const choices = new Map(edits.filter(row => same(edit, row)).map(row => [row.value, row]))
      return ask(edit, '收到多个不同的值，请选择或填写最终值', [...choices.values()])
    }
    byField.set(id, edit)
    const item = segments[edit.index]
    if (!item) return { ...work, missing: ['改图轴段编号'] }
    segments[edit.index] = { ...item, [edit.key]: edit.value }
  }
  for (const [index, item] of segments.entries()) {
    const previous = segments[index - 1]
    if (previous?.diameter === item.diameter) {
      const target = edits.find(edit => edit.key === 'diameter' && (edit.index === index || edit.index === index - 1)
        && edit.value !== work.segments[edit.index]?.diameter)
      if (target) return ask(target, '与相邻轴段等径，无法形成轴肩，请填写新轴径')
    }
    // A simultaneous chamfer resize or removal can make the new length valid. Check the combined geometry in build.
    if (work.clauses.length) continue
    const issue = machiningIssue(item, index === 0 || index === segments.length - 1)
    if (issue) {
      const candidates = edits.filter(edit => edit.index === index && edit.key !== 'designation')
      const target = candidates.find((edit) => {
        const original = work.segments[index]?.[edit.key]
        return !machiningIssue({ ...item, [edit.key]: original }, index === 0 || index === segments.length - 1)
      })
      if (target) return ask(target, issue + '，请重新填写')
    }
  }
  return { ...work, segments }
}

export function batchDimensions(body: string, work: Work): Work | undefined {
  const clauses = body.split(/[，,、；;]|并且|以及|并|和|及/u).filter(Boolean).map(text => text.replace(/^(?:把|将)/u, ''))
  const minimum = work.clauses.length ? 1 : 2
  if (clauses.length < minimum) return
  const located = clauses.map(text => position.exec(text.replace(remove, '')))
  if (located.filter(Boolean).length < minimum) return
  const edits: Edit[] = []
  for (const [i, text] of clauses.entries()) {
    const incomplete = (reason: string): Work => ({
      ...work, batch: { clauses, replaceAt: i, field: '轴段和尺寸', options: [],
        issue: '“' + text + '”' + reason + '，请重新填写这一项的轴段编号、参数名和新值' },
    })
    const label = located[i]
    if (!label?.[1]) return incomplete('缺少轴段编号')
    const index = segmentIndex(label[1], work.segments.length)
    const item = work.segments[index]
    if (!item) return incomplete('的轴段不存在或位置不唯一')
    const changes = parseEdit(text.replace(label[0], ''), index, item)
    if (!changes) return incomplete('需要分开写明段长、轴径或配合要求')
    edits.push(...changes)
  }
  return resolve(work, edits)
}

/**
 * @param body - Compact dimension-only revision.
 * @param work - Editable copy of the parent stem.
 * @returns A batch, fit or single-segment edit when recognized.
 */
export function dimensionRevision(body: string, work: Work): Work | undefined {
  const updatePlan = batchDimensions(body, work) ?? fitWork(body, work)
  if (updatePlan) return updatePlan
  const label = position.exec(body)?.[1]
  if (!label) return
  const update = dimensions(body.replace(position, '').replace(/^(长度?|直径|轴径)为/u, '$1'))
  if (!update) return
  const index = segmentIndex(label, work.segments.length)
  const item = work.segments[index]
  if (!item) return { ...work, missing: ['改图轴段编号'] }
  work.segments[index] = { ...item, ...update }
  return work
}

/** 新任务交回主路由；只有匹配当前轴段、参数和单位的答复才会替换待核项。 */
export function answerBatch<T>(request: StemQuestion, reply: string, build: (work: Work) => T) {
  const { batch, ...work } = request.work
  if (!batch || /[，,、；;?？]|并|以及|画|新绘|另改|多长|多少|怎么|为什么/u.test(reply)) return
  if (measurementIssue(reply)) return request
  const text = reply.replace(/\s+/gu, '').replace(/^(?:确认|把|将)/u, '')
  if ('clauses' in batch) {
    const next = position.exec(text.replace(remove, ''))?.[1]
    if (!next) return /^[ØΦ\d+-]/u.test(text) ? request : undefined
    const clauses = batch.clauses.slice()
    const prior = position.exec(clauses[batch.replaceAt]?.replace(remove, '') ?? '')?.[1]
    const count = work.segments.length
    const index = prior ? segmentIndex(prior, count) : -1
    if (work.segments[index] && segmentIndex(next, count) !== index) return request
    clauses[batch.replaceAt] = text
    const corrected = batchDimensions(clauses.join('，'), { ...work, text: work.text + '，更正为' + reply })
    return corrected ? build(corrected) : request
  }
  const { target, edits } = batch
  const label = position.exec(text)
  const detail = text.replace(position, '')
  const item = work.segments[target.index]
  if (!item) return request
  if (label?.[1] && segmentIndex(label[1], work.segments.length) !== target.index) {
    return dimension.test(detail) || shaftFit.test(detail) || /^(?:[ØΦ]?\d|[a-zA-Z]+\d)/u.test(detail) ? request : undefined
  }
  if (!label && !dimension.test(text) && !shaftFit.test(text) &&
      !/^(?:\d|[A-Za-z]+\d|改为|取消公差|[-+.]\d|默认|继续|随意)/u.test(text)) return
  const named = dimension.test(detail) || shaftFit.test(detail.replace(remove, ''))
  const changes = parseEdit(named ? detail : labels[target.key] + detail, target.index, item)
  const change = changes?.[0]
  if (!change || changes.length !== 1 || !same(change, target) || change.problem) return request
  const corrected = edits.map(edit => edit === target || (!target.problem && same(edit, target)) ? change : edit)
  return build(resolve({ ...work, text: work.text + '，' + batch.field + '确认' + option(change.value) }, corrected))
}

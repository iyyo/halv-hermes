/** Deterministic stepped-stem requests. The host must account for every clause before using a recipe. */
import { awaitingSlotTotal, featureAnswer, featureMarker, slotResponse, stemFeature } from './cad-draft-stem-features.ts'
import { position, removal, remove, reviseFeature, segmentIndex, shaftFit, simpleSegment } from './cad-draft-stem-revision.ts'
import { dimensionRevision, answerBatch } from './cad-draft-stem-batch.ts'
import { chamferAnswer, chamferCut, chamferMarker, chamferRevision } from './cad-draft-stem-chamfer.ts'
import { datumAnswer, resolveDatums, splitDatums } from './cad-draft-stem-datums.ts'
import { bothEnds, centerCut, centerRevision, centerStart } from './cad-draft-stem-center.ts'
import { ruleParameter, ruleRequested, selectRule, standaloneRule } from './cad-draft-stem-rule.ts'
import { effectiveStem, machiningKeys, stemInput, stemIssue, type Stem, type StemParent } from './cad-draft-stem-input.ts'
import { ask, measurementIssue, type StemQuestion, type Work } from './cad-draft-stem-question.ts'
import { depthChoice, specifyDepth } from './cad-draft-thread-depth.ts'
export type { StemQuestion } from './cad-draft-stem-question.ts'
import { correction, roughnessMarker, splitSurfaceClause, stemRoughness, surfaceAnswer } from './cad-draft-stem-roughness.ts'

const draw = /^(?:请|麻烦)?(?:帮我|给我|为我)?(?:新绘|绘制|绘|画出|画一下|画|出一张|生成)(?:一个|一张|一份|个|张)?/u
const part = /^(?:阶梯阀杆|阶梯轴|台阶轴|阀杆)/u
const prefix = /^(?:请|麻烦)?(?:帮我|给我)?再?只?(?:把|将|给|在)?(?:之前|上一版|上一个|原来|已有|当前|这根|这张)?的?/u
const add = /^(?:新增|增加|加工|加上?|添加|开设|开|车)(?:一个|个)?/u
const keep = /[，,；;]?(?:其他|其它|其余)(?:尺寸|参数|部分|特征)?(?:均|都)?(?:保持(?:不变|原样)?|不变|不改)$/u
const complex = { route: 'complex-stem' } as const

type Ready = { route: 'stem' | 'stem-revision'; text: string; expected: Stem; parent?: StemParent }
type Plan = Ready | StemQuestion | typeof complex

const order = /^(?:从|自)左(?:到|至)右(?:分别)?(?:为|是|[:：])?/u
const millimeters = /^单位[为:：=]?(?:mm|毫米)$/iu

function newStem(text: string, hasDatums = false): Work | undefined {
  const [title, ...parts] = text.trim().replace(/[。！!]+$/u, '').split(/(?=[，,、；;。])/u)
  const subject = title?.replace(/\s+/gu, '').replace(draw, '')
  if (!subject || !part.test(subject) || subject.replace(part, '')) return
  const work: Work = { text, segments: [], clauses: [] }
  if (ruleRequested(text)) work.choice = {}
  let units = false
  let ordered = false
  for (const raw of parts) {
    const original = raw.slice(1).trim()
    let clause = original.replace(/\s+/gu, '')
    if (work.choice && (standaloneRule(clause) || ruleParameter(work.choice, original))) continue
    if (millimeters.test(clause)) {
      units = true
      continue
    }
    if (order.test(clause)) {
      ordered = true
      clause = clause.replace(order, '')
    }
    if (!clause) continue
    const segment = simpleSegment(clause)
    if (segment && !work.clauses.length) work.segments.push(segment)
    else if (position.test(clause) || centerStart.test(clause) || !work.clauses.length) work.clauses.push({ text: clause, original })
    else {
      const last = work.clauses.at(-1)
      if (!last) return
      last.text += '，' + clause
      last.original += raw
    }
  }
  if (work.segments.length < 2) return
  work.clauses = work.clauses.flatMap((clause) => {
    const label = position.exec(clause.text)?.[0]
    return label ? splitSurfaceClause(clause, label) : [clause]
  })
  if (work.choice) work.ruleIndex = selectRule(text, work.clauses) ?? -1
  if (!units || !ordered) {
    if (!work.clauses.length && !hasDatums) return
    work.missing = []
    if (!units) work.missing.push('单位')
    if (!ordered) work.missing.push('轴段排列方向')
  }
  return work
}

function editBody(text: string) {
  return text.replace(/\s+/gu, '').replace(/[。！!]+$/u, '').replace(keep, '').replace(prefix, '')
    .replace(/^(?:修改|调整|更改|改版|改(?=第|左端|右端|中段))[，,]?/u, '').replace(part, '').replace(/^的/u, '').replace(/^改版[，,]?/u, '')
}

/** Recognize follow-ups such as “改版中段Ø42长100” without requiring the part name again. */
export function stemEditRequest(text: string) {
  const body = editBody(text)
  if (body.includes('基准') && !draw.test(text) && !/法兰|分度圆|端视图|锥销/u.test(text)) {
    return /阀杆|阶梯轴|台阶轴/u.test(text) || position.test(body)
      || /^(?:新增|增加|添加|设置|指定|取消|删除|去掉|移除|清除|清空)?(?:设计|测量|装配|所有|全部)基准/u.test(body)
      || /^(?:取消|清空)基准$|^基准(?:改为)?(?:轴肩|第\d+轴肩|[左右]端面)/u.test(body)
  }
  const located = position.test(body.replace(add, '').replace(remove, ''))
  if (located && shaftFit.test(body.replace(remove, '').replace(position, '').replace(remove, ''))) return true
  if (chamferMarker.test(body) && !draw.test(text) && !/法兰|分度圆|端视图/u.test(body)) {
    return located || /阀杆|阶梯轴|台阶轴/u.test(text) || add.test(body) || remove.test(body) || body.startsWith('倒角')
  }
  if (body.includes('中心孔') && !/法兰|分度圆|端视图/u.test(body)) {
    return located || bothEnds.test(body.replace(add, '').replace(remove, '')) || /^(?:新增|增加|取消|移除|删除|去掉)B/iu.test(body)
  }
  if (roughnessMarker.test(body)) {
    return located || (/阀杆|阶梯轴|台阶轴/u.test(text) && !draw.test(text)) ||
      /^(?:外圆|粗糙度).*(?:改为|改成|调整为)/u.test(body)
  }
  if (featureMarker.test(body)) return located || add.test(body) || remove.test(body)
  return located && /[ØΦ]|直径|轴径|长度?|改为|改成/iu.test(body)
}

function revision(text: string, parent: StemParent): Work | undefined {
  const body = editBody(text)
  const work = { text, parent, segments: effectiveStem(parent.stem).segments, clauses: [] }
  if (chamferMarker.test(body)) return chamferRevision(body, work)
  if (featureMarker.test(body) || roughnessMarker.test(body) || body.includes('中心孔')) {
    const clause = body.replace(add, '')
    const item = { text: clause, original: text.trim().replace(/[。！!]+$/u, '') }
    const label = position.exec(clause)?.[0]
    return { ...work, clauses: label ? splitSurfaceClause(item, label) : centerRevision(item, work.segments) }
  }
  return dimensionRevision(body, work)
}

function build(work: Work): Plan {
  if (work.batch) return ask(work, -1, [work.batch.field], work.batch.issue, work.batch.options)
  if (work.fit) return ask(work, -1, ['轴公差代号'], work.fit.issue)
  if (work.missing?.length) return ask(work, -1, work.missing, work.missing.join('、'))
  const datums = resolveDatums(work.datumEntries ?? [], work.segments.length, work.parent?.stem)
  if ('issue' in datums) return ask(work, -2, datums.fields, datums.issue)
  const { choice, ruleIndex } = work
  if (choice?.invalid || ruleIndex === -1) {
    return ask(work, -1, [], '唯一的系列和工序，并在对应端的方头旁注明“按企标”')
  }
  if (choice && (!choice.series || !choice.operation)) {
    const fields = [!choice.series && '系列', !choice.operation && '工序'].filter((val): val is string => !!val)
    return ask(work, -1, fields, '方头企标的' + fields.join('、') + '，请带字段名回复')
  }
  let ruleScope: Stem['ruleScope']
  const segments = [...work.segments]
  const finishes = new Set<number>()
  const chamfers = new Set<number>()
  for (const [index, clause] of work.clauses.entries()) {
    if (chamferMarker.test(clause.text)) {
      const question = chamferCut(work, index, segments, chamfers)
      if (question) return question
      continue
    }
    if (clause.text.includes('中心孔') && !roughnessMarker.test(clause.text)) {
      const result = centerCut(segments, clause, !!work.parent)
      if ('issue' in result) return ask(work, index, result.fields, result.issue)
      for (const [target, updated] of result.updates) segments[target] = updated
      continue
    }
    const text = clause.text.replace(remove, '')
    const label = position.exec(text)?.[1]
    if (!label) {
      if (!featureMarker.test(text) && !roughnessMarker.test(text)) return complex
      return ask(work, index, ['位置'], '加工位置（左端、右端或第几段）')
    }
    const target = segmentIndex(label, segments.length)
    const item = segments[target]
    if (!item) return ask(work, index, [], '加工轴段编号')
    const body = text.replace(position, '').replace(/^(外圆(?:表面)?粗糙度)(去掉|取消|删除|移除)$/u, '$2$1')
    if (work.parent && (remove.test(clause.text) || remove.test(body))) {
      const updated = removal(body, item)
      if (!updated) return ask(work, index, [], label + '要移除的现有特征')
      segments[target] = updated
      continue
    }
    const feature = body.replace(add, '').replace(/^(?:改为|改成)/u, '')
    if (work.parent && !item.thread && /^(?:内|外)?螺纹.+(?:改[为成到至]|调整为|换[成为]|→)/u.test(body)) {
      return ask(work, index, [], label + '原图没有螺纹，请核对轴段或提供新增螺纹的完整参数')
    }
    if (roughnessMarker.test(feature)) {
      if (finishes.has(target)) return ask(work, index, [], label + '唯一的外圆粗糙度要求')
      const result = stemRoughness(item, feature, clause.original)
      if (result.kind === 'missing') return ask(work, index, result.fields, label + '的' + result.fields.join('、'))
      if (result.kind === 'invalid') return ask(work, index, [correction], label + '的外圆粗糙度，' + result.issue)
      segments[target] = result.item
      finishes.add(target)
      continue
    }
    if (target !== 0 && target !== segments.length - 1 && /方头|铣方|□|螺纹|M\d|^\d+(?:\.\d+)?[×xX*]\d/u.test(feature)) return complex
    if (item.chamfer) return ask(work, index, [], label + '已有外圆倒角，同一轴段最多一种加工特征')
    if (index === ruleIndex && choice?.series && choice.operation) {
      ruleScope = { series: choice.series, operation: choice.operation, end: target === 0 ? 'left' : 'right' }
    }
    const result = machiningKeys.some(key => item[key])
      ? work.parent && reviseFeature(item, body, clause.original)
      : stemFeature(item, feature, clause.original, index === ruleIndex)
    if (!result) return complex
    if (result.kind === 'missing') {
      const issue = label + '的' + result.fields.join('、')
      return ask(work, index, result.fields, result.hint ? issue + '。' + result.hint : issue, result.options)
    }
    if (result.kind === 'invalid') return ask(work, index, [], label + '的加工参数，' + result.issue)
    segments[target] = result.item
  }
  const parent = work.parent
  const parsed = stemInput.safeParse({
    stem: { units: 'mm', segments, ...datums, ...ruleScope && { ruleScope }, ...parent && { parentId: parent.id } },
  })
  if (!parsed.success) return ask(work, -1, [], '完整轴段尺寸（正数，精确至整微米）')
  const expected = parsed.data.stem
  const issue = stemIssue(effectiveStem(expected, parent?.stem))
  if (issue) return ask(work, -1, [], issue)
  return { route: parent ? 'stem-revision' : 'stem', text: work.text, expected, ...parent && { parent } }
}

/** Undefined leaves previously supported, free-form plain stems to the original host validation. */
export function prepareStem(text: string, parent?: StemParent) {
  const issue = measurementIssue(text)
  if (issue) return ask({ text, segments: [], clauses: [] }, -1, [], issue)
  const hasDatums = text.replace(/\s+/gu, '').includes('基准')
  const { entries, rest } = hasDatums ? splitDatums(parent ? editBody(text) : text) : { entries: [], rest: text }
  let work: Work | undefined
  if (parent && entries.length && !rest) work = { text, parent, segments: effectiveStem(parent.stem).segments, clauses: [] }
  else work = parent ? revision(rest, parent) : newStem(rest, hasDatums)
  if (work && hasDatums) work = { ...work, text, datumEntries: entries }
  // A plain bore callout does not identify a B center drill.
  if (!parent && work?.clauses.some(c => /^中心孔[ØΦ]\d+(?:\.\d+)?(?:mm|毫米)?$/iu.test(c.text))) return complex
  const plan = work && build(work)
  if (chamferMarker.test(text.replace(/\s+/gu, '')) && (!plan || plan.route === 'complex-stem')) {
    return ask(work ?? { text, segments: [], clauses: [] }, -1, [], '完整轴段尺寸及首段或末段的 45° 外圆倒角注法')
  }
  if (hasDatums && (!plan || plan.route === 'complex-stem')) {
    return ask(work ?? { text, segments: [], clauses: [] }, -2, [], '完整轴段和加工要求，并分别注明设计、测量或装配基准及位置')
  }
  if (text.includes('中心孔') && (!plan || plan.route === 'complex-stem')) {
    return ask(work ?? { text, segments: [], clauses: [] }, -1, [],
      '从左到右的完整轴段尺寸、中心孔位置和 B 型中心孔五项尺寸，每段只选一种加工特征')
  }
  if (roughnessMarker.test(text) && (!plan || plan.route === 'complex-stem')) {
    return ask(work ?? { text, segments: [], clauses: [] }, -1, [],
      '完整轴段尺寸、加工特征及第几段外圆的粗糙度（Ra 或 Rz、数值和单位 μm）')
  }
  if (ruleRequested(text) && (!plan || plan.route === 'complex-stem' || parent)) {
    return ask(work ?? { text, segments: [], clauses: [] }, -1, [],
      '企标新绘参数（系列、工序、轴段尺寸、方头位置、长度和转角），改图沿用原图企标')
  }
  return plan
}

/** Direct integration entry point. Returns a complete manifest payload only for confirmed recipes. */
export function stemDraftInput(text: string, parent?: StemParent) {
  const plan = prepareStem(text, parent)
  if (plan && 'expected' in plan) return { stem: plan.expected }
}

/** Apply a reply to the single outstanding feature, preserving all other original annotations. */
export function stemAnswer(request: StemQuestion, answer: string, originalAnswer = answer) {
  const { index, work, fields } = request
  const clause = work.clauses[index]
  const reply = answer.trim().replace(/[。！!]+$/u, '')
  if (!fields.length || !reply) return
  if (work.batch) return answerBatch(request, reply, build)
  if (work.fit && work.parent) {
    if (!/^[a-z]{1,2}\d{1,2}$/u.test(reply)) return /^[A-Za-z]+\d+$/u.test(reply) ? request : undefined
    const text = '第' + String(work.fit.index + 1) + '段轴公差代号改为' + reply
    const next = revision(text, work.parent)
    if (next) return build({ ...next, datumEntries: work.datumEntries ?? [] })
    return
  }
  const original = originalAnswer.trim().replace(/[。！!]+$/u, '')
  const issue = measurementIssue(original, fields) ?? (original !== reply ? measurementIssue(reply, fields) : undefined)
  if (issue) return ask(work, index, fields, issue + '，请重新填写' + fields.join('、'), request.question.options)
  if (index === -2 && work.datumEntries && fields[0]) {
    const datumEntries = datumAnswer(work.datumEntries, fields[0], reply.replace(/\s+/gu, ''))
    if (!datumEntries) return request
    const next = build({ ...work, datumEntries })
    return next.route === 'stem-question' && next.index === -2 && next.fields[0] === fields[0] ? request : next
  }
  if (work.missing?.length) {
    const missing = new Set(work.missing)
    for (const token of reply.replace(/\s+/gu, '').split(/[，,、；;。]/u)) {
      if (millimeters.test(token) || /^(?:mm|毫米)$/iu.test(token)) missing.delete('单位')
      else if (/^(?:从|自)左(?:到|至)右$/u.test(token)) missing.delete('轴段排列方向')
      else return
    }
    return build({ ...work, missing: [...missing] })
  }
  if (index === -1 && work.choice) {
    const choice = { ...work.choice }
    for (const token of reply.split(/[，,、；;。]/u)) {
      if (!ruleParameter(choice, token)) return
    }
    return build({ ...work, choice })
  }
  if (!clause) return
  const detail = reply.replace(/\s+/gu, '')
  if (awaitingSlotTotal(fields)) {
    const response = slotResponse(reply)
    if (response === 'unrelated') return
    if (response === 'retry') return request
  }
  let text: string
  if (fields[0]?.startsWith('倒角')) {
    const updated = chamferAnswer(request, clause.text, detail)
    if (typeof updated !== 'string') return updated
    text = updated
  } else if (fields[0] === depthChoice) {
    const updated = specifyDepth(request, clause.text, detail)
    if (!updated) return
    text = updated
  } else if (roughnessMarker.test(clause.text)) {
    const label = position.exec(clause.text)?.[1]
    const answerLabel = position.exec(detail)?.[1]
    const count = work.segments.length
    if (answerLabel && label && segmentIndex(answerLabel, count) !== segmentIndex(label, count)) return
    const location = label ?? answerLabel
    if (!location) return
    const update = surfaceAnswer(clause.text.replace(position, ''), fields, detail.replace(position, ''))
    if (!update) return
    text = location + update
  } else {
    text = fields[0] === '位置' ? detail + clause.text : clause.text + '，' + featureAnswer(fields, detail)
  }
  const clauses = [...work.clauses]
  clauses[index] = { text, original: clause.original + '，' + original }
  const result = build({ ...work, clauses })
  // Keep the last valid partial answer so a rejected dimension can be entered again.
  if (result.route === 'stem-question' && !result.fields.length && (result.index === index || result.index === -1)) {
    return { ...request, question: { ...request.question, question: result.question.question + '请重新填写' + fields.join('、') + '。' } }
  }
  if (result.route !== 'complex-stem') return result
}

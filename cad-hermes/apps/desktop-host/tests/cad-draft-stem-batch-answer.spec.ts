import { randomUUID } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import { prepareStem, stemAnswer } from '../src/cad-draft-stem.ts'
import { checkStem, effectiveStem, type StemParent } from '../src/cad-draft-stem-input.ts'

const parent: StemParent = {
  id: randomUUID(),
  stem: { units: 'mm', datums: { design: 'left' }, segments: [
    { length: 50, diameter: 30 },
    { length: 90, diameter: 40, designation: 'k6', slot: { face: 'front', width: 8, totalLength: 36, depth: 4, offset: 20 } },
    { length: 40, diameter: 24 },
  ] },
}
const original = structuredClone(parent)
const missingDiameter = '第1段长55，第二段轴径改为，测量基准轴肩2'
type Plan = ReturnType<typeof prepareStem>

afterEach(() => {
  expect(parent).toEqual(original)
})

function question(plan: Plan) {
  if (plan?.route !== 'stem-question') throw new Error('应追问：' + JSON.stringify(plan))
  expect(plan.question.id).toBe('stem_feature')
  expect(plan.work.parent).toEqual(original)
  return plan
}

function revision(plan: Plan, { length = 55, diameter = 42, designation = 'k6', measurement = false } = {}) {
  if (plan?.route !== 'stem-revision') throw new Error('应改版：' + JSON.stringify(plan))
  expect(plan.expected.parentId).toBe(original.id)
  expect(effectiveStem(plan.expected, parent.stem)).toEqual({
    units: 'mm',
    datums: measurement ? { design: 'left', measurement: 'shoulder-2' } : { design: 'left' },
    segments: [
      { length, diameter: 30 },
      { ...original.stem.segments[1], diameter, designation },
      original.stem.segments[2],
    ],
  })
  expect(checkStem({ stem: plan.expected }, plan.text, parent, plan.expected)).toBeUndefined()
}

it('裸值只补第二段轴径，保留首段修改、键槽、配合及新旧基准', () => {
  const pending = question(prepareStem(missingDiameter, parent))
  expect(pending.question.question).toMatch(/轴径|直径/u)
  revision(stemAnswer(pending, '42'), { measurement: true })
})

it('首段原长写错时先追问，补答目标长度后保留第二段轴径修改', () => {
  const pending = question(prepareStem('第一段长度从51改为55，第二段直径改为42', parent))
  revision(stemAnswer(pending, '55'))
})

it.each([55, 60])('首段与第1段长度冲突，两项都可选，本次选择 %i mm', (length) => {
  const pending = question(prepareStem('第1段长55，首段长60，第2段轴径改为42', parent))
  const labels = pending.question.options.map(option => option.label)
  expect(labels).toHaveLength(2)
  const choice = labels.filter(label => label.includes(String(length)))
  expect(choice).toHaveLength(1)
  const [label] = choice
  if (!label) throw new Error('缺少段长选项')
  expect(label).not.toContain(length === 55 ? '60' : '55')
  revision(stemAnswer(pending, label), { length })
})

it('同一段不同称呼给出相同长度时直接合并', () => {
  revision(prepareStem('第1段长55，首段长55，第2段轴径改为42', parent))
})

it('第二段改成与首段等径后允许补答新轴径', () => {
  const pending = question(prepareStem('第1段长55，第2段直径改为30', parent))
  revision(stemAnswer(pending, '42'))
})

it('大写孔公差不能自动转为轴公差，明确补答 h7 后保留原轴径', () => {
  const pending = question(prepareStem('第1段长55，第二段配合改为H7', parent))
  revision(stemAnswer(pending, 'h7'), { diameter: 40, designation: 'h7' })
})

it('连续补问首段长度和第二段轴径，第二次补答保留第一次更正和基准', () => {
  const first = question(prepareStem('第一段长度从51改为55，第二段轴径改为，测量基准轴肩2', parent))
  const second = question(stemAnswer(first, '55'))
  expect(second.question.question).toMatch(/轴径|直径/u)
  revision(stemAnswer(second, '42'), { measurement: true })
})

it.each(['第4段轴径42', '第二段改一下', '第三段长40，另加5'])('要求整项补答 %s，保留其他已知段', (clause) => {
  const pending = question(prepareStem('首段长55，' + clause + '，测量基准轴肩2', parent))
  question(stemAnswer(pending, '42'))
  revision(stemAnswer(pending, '第二段轴径42'), { measurement: true })
})

it('补轴径时保留同一条要求中的配合代号', () => {
  const pending = question(prepareStem('第1段长55，第二段Ø30h7', parent))
  revision(stemAnswer(pending, 'Ø42'), { designation: 'h7' })
})

it.each(['第二段改一下', '第二段Ø42x90', '第二段Ø42e2'])('重述 %s 时锁定原段号', (part) => {
  const pending = question(prepareStem('第一段长55，' + part, parent))
  const retry = question(stemAnswer(pending, '第三段轴径26'))
  revision(stemAnswer(retry, '第二段轴径42'))
})

it('非改图话题交回对话', () => {
  expect(stemAnswer(question(prepareStem(missingDiameter, parent)), '长江有多长')).toBeUndefined()
})

it.each(['42cm', '42英寸', '42°', '4 2', '4mm2', '第二段长42', '第三段轴径42'])('拒绝错误补答 %s，更正后仍可完成原改版', (answer) => {
  const pending = question(prepareStem(missingDiameter, parent))
  const result = stemAnswer(pending, answer)
  const retry = question(result)
  revision(stemAnswer(retry, '42'), { measurement: true })
})

it.each([
  '第1段长55，第二段直径改为42，另加5',
  '第1段长55，第4段直径改为42',
])('未重述不明数据时，裸值不能授权部分改版或猜测轴段：%s', (text) => {
  const pending = question(prepareStem(text, parent))
  const result = stemAnswer(pending, '42')
  if (result !== undefined) question(result)
})

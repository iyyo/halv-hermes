/** V01 host contracts, using the real Main parser without exporting a drawing. */
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { expect, it } from 'vitest'
import { flangeManifest, flangeRecipe } from '../../desktop/src/cad-flange-manifest.ts'
import { parseLocalDrawing } from '../../desktop/src/cad-local-drawing.ts'
import { revisedFlange } from '../src/cad-draft-flange.ts'
import { drawingInstructions, drawingViolation, missingDrawingContext, type DrawingRequest } from '../src/cad-draft-parameters.ts'
import { drawingRoute } from '../src/cad-draft-routing.ts'
import {
  flangeSection, needsSectionAnswer, sectionAnswer, sectionQuestionId, sectionRecipe, sectionReply,
} from '../src/cad-draft-section.ts'

const subject = '法兰端视图和A-A全剖视图，单位mm，外径200，内孔100，4个Ø18通孔均布在Ø150分度圆上，首孔在正X方向，逆时针编号'
const flange = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, holeCount: 4,
  holeDiameter: 18, pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise',
} as const
const counterbore = { diameter: 28, depth: 6, face: 'front' } as const

function section(text: string) {
  const request = flangeSection(text)
  if (request?.route !== 'flange-section') throw new Error('Expected a flange section for ' + text)
  return request
}

function call(input: object) {
  return { kind: 'manifest', input: JSON.stringify(input) }
}

it.each(['全剖', 'A-A全剖视图', '剖视图', '全剖视图A—A'])('binds %s to the exact confirmed flange recipe', (view) => {
  const request = section(subject.replace('A-A全剖视图', view) + '，厚度22')
  const recipe = { ...flange, thickness: 22 }
  expect(sectionRecipe(request)).toEqual(recipe)
  expect(drawingViolation(request, call({ flange: recipe }))).toBeUndefined()
  expect(drawingViolation(request, call({ flange: { ...recipe, counterbore } }))).toBeDefined()
  expect(drawingViolation(request, call({ flange }))).toBeDefined()
})

it.each([
  ['正面圆柱沉孔Ø28深6', 'front'],
  ['柱形沉孔Φ28×6（背面）', 'back'],
  ['沉孔直径28mm，深度6mm，加工面为正面', 'front'],
  ['从后端面加工沉孔大径28，沉孔深度6毫米', 'back'],
  ['各通孔正面加工圆柱沉孔Ø28深6', 'front'],
  ['圆柱沉孔（背面）Ø28深6', 'back'],
])('preserves %s while waiting for thickness', (detail, face) => {
  const pending = section(subject + '，' + detail)
  expect(drawingInstructions(pending)).toContain('只询问法兰厚度')
  expect(sectionRecipe(pending)).toBeUndefined()
  const request = sectionAnswer(pending, '22.5 mm')
  if (request?.route !== 'flange-section') throw new Error('Missing answered section')
  const expected = { ...flange, thickness: 22.5, counterbore: { ...counterbore, face } }
  expect(sectionRecipe(request)).toEqual(expected)
  expect(drawingViolation(request, call({ flange: expected }))).toBeUndefined()
  const draft = sectionAnswer(pending, '只出端视草稿')
  if (draft?.route !== 'flange-draft') throw new Error('Missing explicit draft')
  expect(drawingViolation(draft, call({ flange }))).toBeUndefined()
  expect(drawingInstructions(draft)).toContain('沉孔待补充确认')
})

it('requires a machining face and resumes the same section with a matching answer', () => {
  const pending = section(subject + '，厚度22，圆柱沉孔Ø28深6')
  const id = 'flange_counterbore'
  const question = '请确认沉孔加工面（正面或背面），尺寸单位 mm。'
  const options = [{ label: '正面' }, { label: '背面' }]
  expect(drawingInstructions(pending)).toContain(question)
  expect(sectionQuestionId({ questions: [{ id, question, options }] }, pending)).toBe(id)
  expect(sectionQuestionId({ questions: [{ id, question, options: [options[0]] }] }, pending)).toBeUndefined()
  expect(sectionRecipe(pending)).toBeUndefined()
  expect(sectionAnswer(pending, '直接出图')).toBeUndefined()
  const value = { answers: [{ id, selected: ['正面'] }] }
  expect(sectionReply(value, 'unrelated', pending)).toBeUndefined()
  const answer = sectionReply(value, id, pending)
  const request = sectionAnswer(pending, answer ?? '')
  if (request?.route !== 'flange-section') throw new Error('Missing answered section')
  const recipe = { ...flange, thickness: 22, counterbore }
  expect(sectionRecipe(request)).toEqual(recipe)
  expect(drawingViolation(request, call({ flange: { ...recipe, counterbore: { ...counterbore, face: 'back' } } }))).toBeDefined()
})

it.each([
  ['正面沉孔Ø28深22', '沉孔深度', '6'],
  ['正面沉孔Ø28', '沉孔深度', '深度6'],
  ['正面沉孔Ø18深6', '沉孔直径', '28mm'],
  ['正面沉孔深6', '沉孔直径', '沉孔直径28'],
])('asks only for the unresolved dimension of %s', (detail, field, answer) => {
  const pending = section(subject + '，厚22，' + detail)
  expect(needsSectionAnswer(pending)).toBe(true)
  expect(drawingInstructions(pending)).toContain(field)
  expect(sectionRecipe(pending)).toBeUndefined()
  const request = sectionAnswer(pending, answer)
  if (request?.route !== 'flange-section') throw new Error('Expected a dimension correction')
  expect(sectionRecipe(request)).toEqual({ ...flange, thickness: 22, counterbore })
})

it.each(['半剖视图', '局部剖视图', 'B-B全剖', '纵剖视图', '全剖，带密封槽'])(
  'keeps %s on the generic path after a thickness reply', (view) => {
    const pending = section(subject.replace('A-A全剖视图', view))
    const request = sectionAnswer(pending, '法兰厚度为22.5mm')
    if (request?.route !== 'flange-section') throw new Error('Missing section')
    expect(sectionRecipe(request)).toBeUndefined()
    expect(drawingInstructions(request)).toContain('通用 manifest')
    expect(drawingInstructions(request)).toContain('22.5 mm')
    const end = flangeManifest({ drawingId: randomUUID(), recipe: flange })
    const both = { ...end, entities: [
      ...end.entities,
      { type: 'polyline', layer: 'SECTION', closed: true, points: [[150, 50], [172.5, 50], [172.5, 100], [150, 100]] },
      { type: 'linear_dimension', layer: 'SECTION', start: [150, 100], end: [172.5, 100], base: [150, 120], expected: 22.5 },
    ] }
    expect(drawingViolation(request, call({ flange: { ...flange, thickness: 22.5 } }))).toBeDefined()
    expect(drawingViolation(request, call(end))).toBeDefined()
    expect(drawingViolation(request, call({ ...both, flange }))).toBeDefined()
    expect(drawingViolation(request, call({ ...both, entities: [] }))).toBeDefined()
    expect(drawingViolation(section(subject.replace('A-A全剖视图', view) + '，厚度18'), call(both))).toBeDefined()
    expect(drawingViolation(request, call(both))).toBeUndefined()
  })

it('passes the same counterbore and dimensions through the Main template and parser', () => {
  const request = section(subject + '，厚度22，正面圆柱沉孔Ø28深6')
  const recipe = flangeRecipe.parse(sectionRecipe(request))
  const output = flangeManifest({ recipe, drawingId: randomUUID() })
  const { entities } = parseLocalDrawing(JSON.stringify(output))
  for (const layer of ['HOLES', 'COUNTERBORE']) {
    expect(entities.filter(entity => entity.layer === layer && entity.type === 'circle')).toHaveLength(4)
  }
  expect(entities.some(entity => entity.layer === 'SECTION')).toBe(true)
  expect(entities.filter(entity => entity.type === 'hatch' && entity.layer === 'HATCH').length).toBeGreaterThan(1)
  for (const [name, expected] of [['thickness', 22], ['counterbore-diameter', 28], ['counterbore-depth', 6]] as const) {
    expect(entities).toContainEqual(expect.objectContaining({ id: name + '-dimension', type: 'linear_dimension', expected }))
  }
  const interference = section(subject + '，厚度22，正面圆柱沉孔Ø50深6')
  expect(flangeRecipe.safeParse(sectionRecipe(interference)).success).toBe(false)
})

it.each(['把孔径改成8', '再把螺栓孔直径改为Φ20', '把通孔孔径和沉孔深度分别改为20和8', '取消沉孔'])(
  'resolves a saved flange before editing %s', (text) => {
    expect(drawingRoute(text)).toBe('flange-revision')
  })

it('requires the saved face and large diameter for a combined revision, allowing null only for removal', () => {
  const id = randomUUID()
  const changes = revisedFlange('把孔径和沉孔深度分别改为20、8')
  if (!changes) throw new Error('Missing combined revision')
  expect(changes).toEqual(revisedFlange('孔径改成20，沉孔深度改为8'))
  const request: DrawingRequest = { route: 'flange-revision', changes, parent: { id, holeCount: 4, counterbore } }
  expect(missingDrawingContext({ ...request, parent: { id, holeCount: 4 } })).toContain('沉孔')
  const edit = { parentId: id, holeCount: 4, holeDiameter: 20, counterbore: { ...counterbore, depth: 8 } }
  expect(drawingViolation(request, call({ flange: edit }))).toBeUndefined()
  expect(drawingViolation(request, call({ flange: { ...edit, counterbore: null } }))).toBeDefined()
  expect(drawingViolation(request, call({ flange: { ...edit, thickness: 30 } }))).toBeDefined()
  const remove = revisedFlange('取消沉孔')
  if (!remove) throw new Error('Missing counterbore removal')
  const cleared = call({ flange: { parentId: id, holeCount: 4, counterbore: null } })
  expect(drawingViolation({ ...request, changes: remove }, cleared)).toBeUndefined()
})

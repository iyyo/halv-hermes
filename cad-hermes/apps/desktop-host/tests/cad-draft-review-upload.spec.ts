import { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { installDrawingRoute } from '../src/cad-draft-routing.ts'
import { requestLocalCad } from '../src/cad-local-request.ts'

vi.mock('../src/cad-local-request.ts', () => ({ requestLocalCad: vi.fn() }))
const ipc = vi.mocked(requestLocalCad)
afterEach(() => { ipc.mockReset() })

const digest = 'abc1'.repeat(16)
const file = { type: 'file', attachment: { name: '原图.DWG', bytes: 20, attachmentId: 'sha256:' + digest } }
const views = { dimensions: 5, conflicts: 0, pending: 0, views: 3, panel: 'views', incomplete: false }
const dimensions = { ...views, conflicts: 1, pending: 2, panel: 'dimensions' }

const flange = { ...views, views: 0, panel: 'flange', canRebuild: true }

function route(text = '把法兰通孔直径和圆柱沉孔深度分别改为20和8', attachments = [file]) {
  const ctx = new Context()
  ctx.provide('tools', { get: () => ({}) } as never)
  installDrawingRoute(ctx)
  const restrict = vi.fn((_rule: object) => vi.fn())
  const agent = { ctx: { tools: { restrict } }, session: { id: randomUUID(), readEvents: vi.fn() } }
  const controller = new AbortController()
  const message = { source: { kind: 'user' }, content: [...attachments, { type: 'text', text }] }
  ctx.emit('agent/inbox/claimed', { agent, turn: 1, message } as never)
  async function step() {
    const event = { agent, signal: controller.signal, messages: [message] }
    const result = await ctx.waterfall('agent/pre-step', event as never, async () => ({ kind: 'enter', messages: [] })) as PreStepDecision
    if (result.kind !== 'enter') throw new Error('没有路由提示')
    return result.messages.flatMap(item => item.content).map(block => block.type === 'text' ? block.text : '').join('')
  }
  async function deny() {
    const input = JSON.stringify({ flange: { parentId: randomUUID(), holeCount: 4, holeDiameter: 20 } })
    const exec = { agent, name: 'halv_cad_draft', arguments: { kind: 'manifest', input }, token: Symbol() }
    const result: unknown = await ctx.waterfall('tools/pre-execute', exec as never, async () => ({ kind: 'allow' as const }))
    expect(result).toMatchObject({ kind: 'deny', info: { code: 'CAD_PARENT_REQUIRED' } })
    expect(agent.session.readEvents).not.toHaveBeenCalled()
  }
  function replaceUpload() {
    const other = { ...file, attachment: { ...file.attachment, attachmentId: 'sha256:' + 'b'.repeat(64) } }
    const next = { source: message.source, content: [other, { type: 'text', text: '读取新图' }] }
    ctx.emit('agent/inbox/claimed', { agent, turn: 2, message: next } as never)
  }
  return { step, deny, controller, restrict, session: agent.session.id, replaceUpload }
}

it.each([
  ['把法兰孔数改为6', { holeCount: 6 }],
  ['通孔数改为6', { holeCount: 6 }],
  ['通孔直径改为Ø20', { holeDiameter: 20 }],
  ['孔径改成8.5', { holeDiameter: 8.5 }],
  ['PCD改为160', { pitchDiameter: 160 }],
  ['分度圆直径改为Φ155', { pitchDiameter: 155 }],
] as const)('仅向未匹配审阅传单项目标，重建须人工确认：%s', async (text, change) => {
  const { step, controller, session, deny } = route(text)
  ipc.mockResolvedValueOnce('null').mockResolvedValueOnce(JSON.stringify(flange))
  const first = await step()
  expect(first).toContain('在“法兰端视图重建”确认原图孔组、首孔和方向后生成独立端视草稿')
  expect(first).not.toMatch(/已生成|已核对|原图审阅|尺寸冲突确认|调用 halv_cad_draft/u)
  expect(await step()).toBe(first)
  expect(ipc.mock.calls).toEqual([
    [digest, controller.signal, session, 'match-flange'],
    [JSON.stringify({ digest, change }), controller.signal, session, 'review-upload'],
  ])
  await deny()
})

const dxf = { ...file, attachment: { ...file.attachment, name: '原图.DxF', attachmentId: 'sha256:' + digest.toUpperCase() } }
const pdfDigest = 'd2'.repeat(32)
const pdf = { ...file, attachment: { ...file.attachment, name: '原图.PdF', attachmentId: 'sha256:' + pdfDigest.toUpperCase() } }
const pair = { ...views, views: 0, panel: 'pair' }

it.each([
  ['核对这两份图纸的图号、版次和尺寸', [file, pdf], pair, '原图审阅'],
  ['对比图纸', [pdf, dxf], dimensions, '尺寸冲突确认'],
  ['检查图号和版次', [dxf, pdf], views, '原图审阅'],
  ['请帮我比对一下 PDF 和 DWG 的尺寸。', [pdf, file], { ...pair, dimensions: 0, panel: 'scale' }, '核对法兰比例'],
  ['核对两张图纸', [file, pdf], { ...pair, panel: 'none' }, '证据不足'],
  ['核对两张图纸', [file, pdf], { issue: 'pdf-too-large' }, '可先单独审阅 CAD'],
  ['核对图签', [pdf, file], { ...pair, incomplete: true }, '读取不完整'],
] as const)('双图只读审阅仅发送两份摘要，按面板引导：%s', async (command, files, receipt, expected) => {
  const { step, deny, restrict, session, controller } = route(command, [...files])
  ipc.mockResolvedValueOnce(JSON.stringify(receipt))
  const [first, again] = await Promise.all([step(), step()])
  expect(first).toContain(expected)
  expect(first).not.toMatch(/法兰端视图重建|已生成|已核对|调用 halv_cad_draft/u)
  expect(again).toBe(first)
  expect(await step()).toBe(first)
  expect(restrict).toHaveBeenNthCalledWith(1, { allow: [] })
  expect(ipc).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ digest, pdfDigest }), controller.signal, session, 'review-upload')
  await deny()
})

it('配对审阅取消后丢弃迟到结果，不重复请求或授权改图', async () => {
  const { step, deny, controller } = route('对比图纸', [file, pdf])
  ipc.mockImplementationOnce(async () => {
    controller.abort()
    return JSON.stringify(pair)
  })
  expect(await step()).toContain('审阅已取消')
  expect(await step()).not.toContain('原图审阅')
  expect(ipc).toHaveBeenCalledTimes(1)
  await deny()
})

it.each([flange, { ...dimensions, canRebuild: true }, { ...views, canRebuild: true },
  { ...pair, canRebuild: true }, { ...pair, conflicts: 1 }, { ...pair, pending: 1 }, { ...pair, views: 1 },
  { ...pair, path: 'secret.pdf' }])('双图严拒重建和矛盾回执 %#', async (receipt) => {
  const { step, deny } = route('核对图号和版次', [pdf, file])
  ipc.mockResolvedValueOnce(JSON.stringify(receipt))
  const reply = await step()
  expect(reply).toContain('审阅未完成')
  expect(reply).not.toMatch(/法兰端视图重建|原图审阅|secret/u)
  await deny()
})

it.each([[file, pdf, dxf], [pdf, file, pdf], [file, { ...file, attachment: { ...file.attachment, name: '相同.pdf' } }],
  [pdf, { ...dxf, attachment: { ...dxf.attachment, attachmentId: 'bad' } }],
  [file, { ...pdf, attachment: { ...pdf.attachment, attachmentId: pdfDigest } }]])(
  '配对附件数量或摘要异常只提示重选 %#', async (...files) => {
    const { step, deny } = route('对比图纸', files)
    expect(await step()).toContain('重新上传')
    expect(ipc).not.toHaveBeenCalled()
    await deny()
  })

it.each([
  ['请把上传的 DXF 文件中的法兰孔数改为 6', { holeCount: 6 }, undefined],
  ['将这份DXF图纸的第二组通孔直径改为20', { holeDiameter: 20 }, '第2组'],
  ['G2分度圆改为160', { pitchDiameter: 160 }, 'G2'],
] as const)('DXF 仅审阅本轮摘要一次，禁止直接出图：%s', async (text, change, target) => {
  const { step, deny, session, controller } = route(text, [dxf])
  ipc.mockResolvedValueOnce(JSON.stringify({ ...flange, groupCount: 2 }))
  const reply = await step()
  expect(reply).toContain('法兰端视图重建')
  expect(reply).toContain('手选对应孔组')
  expect(await step()).toBe(reply)
  expect(ipc).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ digest, change, target }),
    controller.signal, session, 'review-upload')
  await deny()
})

it.each([['DXF', file], ['DWG', dxf]] as const)('用户指定 %s 与附件格式矛盾时要求重选', async (format, attachment) => {
  const { step, deny } = route('将上传的' + format + '中的法兰孔数改为6', [attachment])
  expect(await step()).toContain('只上传一份')
  expect(ipc).not.toHaveBeenCalled()
  await deny()
})

it('DXF 联合修改仅传摘要，取消后丢弃迟到的审阅结果', async () => {
  const { step, deny, session, controller } = route(undefined, [dxf])
  ipc.mockImplementationOnce(async () => {
    controller.abort()
    return JSON.stringify(views)
  })
  expect(await step()).toContain('审阅已取消')
  expect(ipc).toHaveBeenCalledExactlyOnceWith(digest, controller.signal, session, 'review-upload')
  await deny()
})

it.each([[dxf, file], [file, dxf], [dxf, dxf], [dxf, { ...file, attachment: { ...file.attachment, name: '图.pdf' } }],
  ...['sha256:' + digest.slice(1), 'sha256:' + digest + '0', digest, 'sha256:' + 'g'.repeat(64)]
    .map(attachmentId => [{ ...dxf, attachment: { ...dxf.attachment, attachmentId } }])])(
  'DXF 多附件或非法摘要拒绝匹配和审阅 %#', async (...files) => {
    const { step, deny } = route('法兰孔数改为6', files)
    expect(await step()).toContain('只上传一份')
    expect(ipc).not.toHaveBeenCalled()
    await deny()
  })

it('分解标注仅引导核对比例，即使用户指定了孔组也禁止改图', async () => {
  const { step, deny } = route('把法兰第二组孔数改为6')
  const receipt = { ...views, dimensions: 0, views: 0, panel: 'scale' }
  ipc.mockResolvedValueOnce('null').mockResolvedValueOnce(JSON.stringify(receipt))
  const reply = await step()
  expect(reply).toContain('原图审阅')
  expect(reply).toContain('核对法兰比例')
  expect(reply).toContain('禁止直接改图或用于检验')
  await deny()
})

it.each([
  ['把法兰第一组孔数改为6', { holeCount: 6 }, '第1组'],
  ['把法兰第二组通孔直径改为20', { holeDiameter: 20 }, '第2组'],
  ['第02组PCD改为160', { pitchDiameter: 160 }, '第2组'],
  ['G2孔径改为8', { holeDiameter: 8 }, 'G2'],
  ['g002通孔数改为6', { holeCount: 6 }, 'G2'],
  ['G999999分度圆直径改为160', { pitchDiameter: 160 }, 'G999999'],
  ['第999999组孔数改为6', { holeCount: 6 }, '第999999组'],
  ['孔数改为6', { holeCount: 6 }, undefined],
] as const)('多组外图仅传原意提示，要求手选并逐组确认：%s', async (text, change, target) => {
  const { step, controller, session, deny } = route(text)
  ipc.mockResolvedValueOnce('null').mockResolvedValueOnce(JSON.stringify({ ...flange, groupCount: 2 }))
  const first = await step()
  expect(first).toContain('识别到 2 组孔')
  expect(first).toContain('分度圆直径从大到小')
  expect(first).toContain('禁止按排序推断原图组号或自动选组')
  expect(first).toContain('在“法兰端视图重建”手选对应孔组，逐组确认首孔和编号方向')
  if (target) expect(first).toContain('用户指定“' + target + '”')
  else expect(first).not.toContain('用户指定')
  expect(await step()).toBe(first)
  expect(ipc.mock.calls).toEqual([
    [digest, controller.signal, session, 'match-flange'],
    [JSON.stringify({ digest, change, target }), controller.signal, session, 'review-upload'],
  ])
  await deny()
})

it.each(['盲孔数改为6', '锥销孔直径改为8', '通孔直径和沉孔深度分别改为20和8',
  '第二组盲孔数改为6', 'G2锥销孔直径改为8', 'G2通孔直径和圆柱沉孔深度分别改为8和7',
  '第0组孔数改为6', 'G0孔径改为8', '第1000000组孔数改为6', 'G1000000孔径改为8', '第二组(G3)孔径改为8'])(
  '歧义组、越界组、限定孔型或复合修改仅传摘要：%s', async (text) => {
    const { step, controller, session, deny } = route(text)
    ipc.mockResolvedValueOnce('null').mockResolvedValueOnce(JSON.stringify(views))
    const first = await step()
    expect(first).toContain('原图审阅')
    expect(first).not.toContain('法兰端视图重建')
    expect(ipc).toHaveBeenNthCalledWith(2, digest, controller.signal, session, 'review-upload')
    await deny()
  })

it.each(['第二组孔数改为6', 'G2孔径改为8'])('指定组时拒绝缺少组数的单组重建：%s', async (text) => {
  const { step, deny } = route(text)
  ipc.mockResolvedValueOnce('null').mockResolvedValueOnce(JSON.stringify(flange))
  const first = await step()
  expect(first).toContain('审阅未完成')
  expect(first).not.toContain('法兰端视图重建')
  await deny()
})

it.each([[views, '原图审阅'], [dimensions, '尺寸冲突确认']] as const)('重建提示保留审阅入口 %#', async (report, entry) => {
  const { step, deny } = route('孔数改为6')
  ipc.mockResolvedValueOnce('null').mockResolvedValueOnce(JSON.stringify({ ...report, canRebuild: true }))
  const first = await step()
  expect(first).toContain(entry)
  expect(first).toContain('法兰端视图重建')
  await deny()
})

it.each([
  { ...flange, canRebuild: undefined }, { ...flange, canRebuild: false }, { ...flange, canRebuild: 'true' },
  { ...flange, views: 1 }, { ...flange, conflicts: 1 }, { ...flange, pending: 1 },
  { ...flange, panel: 'none' }, { ...flange, path: 'secret.dwg' },
  { ...flange, groupCount: 1 }, { ...flange, groupCount: 9 }, { ...flange, groupCount: 2.5 },
  { ...flange, groupCount: 2, verifiedSelection: { firstHandle: 'C2', direction: 'clockwise' } },
  { ...flange, groupCount: '2' }, { ...flange, groupCount: 2, incomplete: true },
  { ...flange, groupCount: 2, canRebuild: undefined }, { ...flange, groupCount: 2, conflicts: 1 },
  { ...flange, groupCount: 2, pending: 1 }, { ...flange, groupCount: 2, views: 1 },
  { ...views, canRebuild: true, groupCount: 2 }, { ...dimensions, canRebuild: true, groupCount: 2 },
])('拒绝矛盾或非法重建回执 %#', async (report) => {
  const { step, deny } = route('孔数改为6')
  ipc.mockResolvedValueOnce('null').mockResolvedValueOnce(JSON.stringify(report))
  const first = await step()
  expect(first).toContain('审阅未完成')
  expect(first).not.toMatch(/法兰端视图重建|secret/u)
  await deny()
})

it('已换图时丢弃迟到的未匹配结果', async () => {
  const { step, replaceUpload } = route()
  ipc.mockImplementationOnce(async () => {
    replaceUpload()
    return 'null'
  })
  expect(await step()).toBe('')
  expect(ipc).toHaveBeenCalledTimes(1)
})

it.each([
  [dimensions, '尺寸冲突确认', '原图审阅'],
  [views, '原图审阅', '尺寸冲突确认'],
  [{ ...views, views: 0, panel: 'none' }, '核对原图版次和孔组', '原图审阅'],
  [{ ...views, views: 0, panel: 'balloons' }, '核对原图尺寸和测点', '尺寸冲突确认'],
  [{ ...dimensions, incomplete: true }, '尺寸冲突确认', '原图审阅'],
] as const)('依照审阅回执提示准确入口 %#，并发及重复 pre-step 仅审阅一次', async (report, expected, absent) => {
  const { step, deny, controller, session, restrict } = route()
  ipc.mockResolvedValueOnce('null').mockResolvedValueOnce(JSON.stringify(report))
  const [first, second] = await Promise.all([step(), step()])
  expect(first).toContain(expected)
  expect(first).not.toContain(absent)
  expect(first).toContain('只读')
  expect(first).not.toMatch(/已生成|已核对|调用 halv_cad_draft/u)
  if (report.incomplete) expect(first).toContain('核对原图版次和孔组')
  if (report.panel === 'none') expect(first).not.toContain('尺寸冲突确认')
  expect(second).toBe(first)
  expect(await step()).toBe(first)
  expect(ipc.mock.calls).toEqual([[digest, controller.signal, session, 'match-flange'], [digest, controller.signal, session, 'review-upload']])
  expect(restrict.mock.calls.filter(([rule]) => 'deny' in rule)).toHaveLength(1)
  await deny()
})

it.each(['null', 'bad json', '{}', JSON.stringify(flange), JSON.stringify({ ...views, panel: 'unknown' }),
  JSON.stringify({ ...views, views: 0 }), JSON.stringify({ ...views, incomplete: 0 }),
  JSON.stringify({ ...dimensions, conflicts: -1 }), JSON.stringify({ ...dimensions, pending: 6 }),
  JSON.stringify({ ...dimensions, views: 1.5 }), JSON.stringify({ ...dimensions, path: 'secret.dwg' }),
])('非法审阅回执安全拒绝且不重试 %#', async (raw) => {
  const { step, deny } = route()
  ipc.mockResolvedValueOnce('null').mockResolvedValueOnce(raw)
  const first = await step()
  expect(first).toContain('审阅未完成')
  expect(first).not.toMatch(/原图审阅|尺寸冲突确认|法兰端视图重建|secret/u)
  expect(await step()).toBe(first)
  expect(ipc).toHaveBeenCalledTimes(2)
  await deny()
})

it.each(['匹配取消', '迟到回执', '读取异常'])('%s时禁止出图和展示候选入口', async (state) => {
  const { step, controller, deny } = route('孔数改为6')
  ipc.mockImplementationOnce(async () => {
    if (state === '匹配取消') controller.abort()
    return 'null'
  }).mockImplementationOnce(async () => {
    if (state === '读取异常') throw new Error('secret.dwg')
    controller.abort()
    return JSON.stringify(flange)
  })
  const first = await step()
  expect(first).not.toMatch(/secret|原图审阅|尺寸冲突确认|法兰端视图重建/u)
  expect(await step()).toBe(first)
  expect(ipc).toHaveBeenCalledTimes(state === '匹配取消' ? 1 : 2)
  await deny()
})

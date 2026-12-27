import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { drawingRoute, installDrawingRoute } from '../src/cad-draft-routing.ts'
import { ballValveSchematic } from '../src/cad-ball-valve.ts'
import { parseLocalDrawing } from '../../desktop/src/cad-local-drawing.ts'

it.each(['给我画一个球阀', '请绘制一张手动法兰球阀结构示意图。', '画个球阀'])('uses the schematic for %s', (request) => {
  expect(drawingRoute(request)).toBe('ball-valve')
})

it.each(['画一个 DN50 PN16 球阀', '画个球阀，长度 120mm', '给我画一个电动球阀', '绘制一张法兰零件图'])(
  'keeps custom drafting requirements for %s', (request) => { expect(drawingRoute(request)).toBe('manifest') })

it.each(['画三维球阀', '给我画一个球阀的 Python 脚本', '怎么画一个球阀？', '画一个球阀参考附件', '画球阀并导出 DXF',
  '画一个球阀的流程图', '生成原图的DWG', '给我画一个球阀3D', '画一个球阀，使用卖鱼佬'])(
  'leaves other workflows available for %s', (request) => { expect(drawingRoute(request)).toBeUndefined() })

it('validates the generated geometry with the real desktop parser', () => {
  const drawing = parseLocalDrawing(ballValveSchematic())
  expect(drawing.title).toContain('未校准')
  expect(drawing.entities.filter(item => item.layer === 'HOLES')).toHaveLength(8)
  expect(drawing.entities.some(item => item.type === 'linear_dimension')).toBe(false)
})

it('restricts one drafting turn, removes the tool after delivery and releases it on steering or idle', () => {
  const ctx = new Context()
  const release = vi.fn()
  const restrict = vi.fn(() => release)
  ctx.provide('tools', { get: () => ({}) } as never)
  const agent = { ctx: { tools: { restrict } } }
  installDrawingRoute(ctx)
  const claim = (text: string, kind = 'user') => {
    ctx.emit('agent/inbox/claimed', { agent, turn: 1, message: {
      content: [{ type: 'text', text }], source: { kind },
    } } as never)
  }
  claim('画个球阀', 'agent-message')
  expect(restrict).not.toHaveBeenCalled()
  claim('画个球阀')
  expect(restrict).toHaveBeenCalledWith({ allow: ['halv_cad_draft', 'ask_user_question'] })
  ctx.emit('tools/result', { agent, name: 'halv_cad_draft' } as never, { isError: true } as never)
  expect(restrict).toHaveBeenCalledTimes(1)
  ctx.emit('tools/result', { agent, name: 'halv_cad_draft' } as never, { isError: false } as never)
  expect(restrict).toHaveBeenLastCalledWith({ allow: [] })
  claim('改为三维建模')
  expect(release).toHaveBeenCalledTimes(2)
  claim('画个法兰')
  ctx.emit('agent/status', { agent, status: 'idle' } as never)
  expect(release).toHaveBeenCalledTimes(3)
})

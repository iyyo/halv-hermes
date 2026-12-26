import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { registerLocalDrawingResult } from '../src/cad-local-files.ts'

it('registers local drawing paths and describes their desktop delivery entry', () => {
  const register = vi.fn()
  const ctx = new Context()
  ctx.provide('workspaceFiles', { hostFiles: { register } } as never)
  const result = registerLocalDrawingResult(ctx, '已回读\nDWG: C:/drawings/sheet.dwg\nPDF: C:/drawings/sheet.pdf')
  expect(register.mock.calls).toEqual([['C:/drawings/sheet.dwg'], ['C:/drawings/sheet.pdf']])
  expect(result).toContain('[DWG 源文件](<C:/drawings/sheet.dwg>) · [生成的 PDF](<C:/drawings/sheet.pdf>)')
  expect(result).toContain('隔离工作区中的命令和 present 工具无法访问这些本机路径')
})

it('links only the available source and escapes unusual path characters', () => {
  const register = vi.fn()
  const ctx = new Context()
  ctx.provide('workspaceFiles', { hostFiles: { register } } as never)
  const result = registerLocalDrawingResult(ctx, 'DWG: C:\\drawings\\总装图 #1.dwg\nPDF 导出失败')
  expect(result).toContain('[DWG 源文件](<C:/drawings/总装图 %231.dwg>)')
  expect(result).not.toContain('[生成的 PDF]')
})

it('preserves responses without a generated drawing pair', () => {
  const register = vi.fn()
  const ctx = new Context()
  ctx.provide('workspaceFiles', { hostFiles: { register } } as never)
  expect(registerLocalDrawingResult(ctx, '等待尺寸确认')).toBe('等待尺寸确认')
  expect(register).not.toHaveBeenCalled()
})

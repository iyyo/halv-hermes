import type { parseLocalDrawing } from './cad-local-drawing.ts'

const genericLayerNames = new Set(['0', 'OUTLINE', 'HOLES', 'DIMENSIONS', 'CENTER', 'CENTERLINE'])

/** Builds a Windows-safe drawing name from the manifest title or its visible content. */
export function localDrawingName(drawing: ReturnType<typeof parseLocalDrawing>): string {
  const usefulLabel = (value: string | undefined) => value && !/^(?:drawing|cad\s*drawing|untitled|图纸|cad图纸|未命名图纸?)$/iu.test(value.trim())
    ? value : undefined
  const label = usefulLabel(drawing.title)
    ?? usefulLabel(drawing.entities.find(item => item.type === 'text')?.text)
    ?? drawing.entities.find(item => item.layer && !genericLayerNames.has(item.layer.toUpperCase()))?.layer
  const circles = drawing.entities.filter(item => item.type === 'circle').length
  const arcs = drawing.entities.some(item => item.type === 'arc')
  const candidate = label ?? (circles > 0 ? `圆形零件-${circles}圆` : arcs ? '弧形结构图' : '平面结构图')
  const safe = Array.from(candidate.normalize('NFKC').replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_')
    .replace(/\s+/gu, '_').replace(/[. ]+$/gu, '').replace(/^\.+/u, '').trim()).slice(0, 80).join('')
  if (!safe || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(safe)) return `_${safe || 'CAD图纸'}`
  return safe
}

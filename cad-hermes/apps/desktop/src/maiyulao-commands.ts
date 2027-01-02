import { z } from 'zod'

const value = z.union([z.string().min(1).max(8000), z.number(), z.boolean(), z.array(z.string().min(1)).max(256)])
const options = z.record(z.string(), value)
const direct = z.enum(['inspect', 'stats', 'query', 'measure', 'render', 'audit', 'diff', 'annotate', 'doctor'])
const pdfImport = z.strictObject({
  format: z.enum(['dwg', 'dxf']).default('dxf'),
  page: z.int().positive().default(1),
  mode: z.enum(['recover', 'visual']).default('recover'),
  scale: z.union([z.enum(['auto', 'paper']), z.number().positive()]).default('auto'),
})
export const requestSchema = z.discriminatedUnion('operation', [
  z.object({ operation: direct, optionsJson: z.string().max(24000).default('{}').transform(text => options.parse(JSON.parse(text))) }),
  z.object({ operation: z.literal('import-pdf'), optionsJson: z.string().max(24000).default('{}').transform(text => pdfImport.parse(JSON.parse(text))) }),
  z.object({ operation: z.literal('dts') }),
  z.object({ operation: z.literal('cad_eval'), code: z.string().trim().min(1).max(128_000),
    files: z.enum(['none', 'single', 'pair', 'multiple']).default('single') }),
])
export type CadRequest = z.infer<typeof requestSchema>

/** Fixed output for single-layout measurement workbooks. */
export const measurementWorkbook = 'output.xlsx'

// File arguments and destinations are owned by Main, never passed through from model text.
const switches = new Set(('no-rotate grid full include-entities include-occluded include-hidden include-points ' +
  'regex instances include-blocks include-properties count-only allow-scale allow-mirror with-axes origin-index ' +
  'rooms symbols loops line-faces mixed-faces no-vertices include-nonplot-layers auto-align include-audit ' +
  'plot split-frames tiles preview strict-lossless allow-lossy-dwg save-context').split(' '))
const parameters = new Set(('layout theme max-px max-kb fields max-texts budget-tokens max-files source bbox norm ' +
  'layer type block text group-by suggest-links dependencies like-bbox min-score offset limit snapshot-version ' +
  'only min-area unit scale gap-tol domain tol note chord-tol cad-format min-zoom max-zoom tile-size epsg gcp renderer').split(' '))
const destinations = new Map([
  ['csv-dir', 'tables'], ['labels-json', 'labels.json'], ['export-cad-dir', 'sheets'],
  ['pdf', 'redline.pdf'], ['jpg', 'redline.jpg'],
])

export function command(request: CadRequest, inputs: string[]) {
  const op = request.operation
  if (op === 'cad_eval') return ['eval', '-', '--workspace', '.', '--json']
  if (op === 'dts') return ['eval', '--dts']
  if (op === 'import-pdf') {
    const { page, format, mode, scale } = request.optionsJson
    const file = inputs[0]
    if (!file || !/\.pdf$/iu.test(file)) throw new Error('请选择 PDF 图纸。')
    return [op, '--json', file, '--out', 'output.' + format, '--page', String(page), '--mode', mode, '--scale', String(scale)]
  }
  const opts = { ...request.optionsJson }
  const args: string[] = [op === 'stats' ? 'measure' : op, '--json']
  if (op === 'doctor') return args
  if (!inputs[0]) throw new Error('缺少图纸。')
  if (op === 'diff') args.push(...inputs)
  else args.push(inputs[0])
  if (op === 'render' || op === 'annotate') {
    const renderFormat = opts.tiles ? 'png' : 'pdf'
    const format = opts.format ?? (op === 'render' ? renderFormat : 'dxf')
    const formats = op === 'render' ? ['pdf', 'jpg', 'jpeg', 'png', 'svg', 'glb', 'geojson'] : ['dwg', 'dxf']
    if (typeof format !== 'string' || !formats.includes(format)) throw new Error('不支持该导出格式。')
    if (format === 'geojson') opts.tiles = true
    if (opts.tiles || opts['split-frames']) args.push('--out', 'export', '--format', format)
    else args.push('--out', 'output.' + format)
    delete opts.format
  }
  for (const [key, option] of Object.entries(opts)) {
    const destination = destinations.get(key)
    if (key === 'spec' && op === 'audit' && typeof option === 'boolean') {
      if (option) args.push('--spec')
    } else if (key === 'xlsx' && op === 'measure' && typeof option === 'boolean') {
      if (option) args.push('--xlsx', measurementWorkbook)
    } else if (key === 'preview' && op === 'inspect' && option === true) {
      args.push('--preview', 'preview.jpg')
    } else if (key === 'context' && typeof option === 'string' && option.trim().startsWith('{')) {
      args.push('--context=' + JSON.stringify(JSON.parse(option)))
    } else if (key === 'standards' && op === 'audit' && option === true) {
      if (!inputs[1]) throw new Error('请选择校验标准文件。')
      args.push('--standards', inputs[1])
    } else if (destination && option === true) {
      args.push('--' + key, destination)
    } else if (switches.has(key) && typeof option === 'boolean' && !(key === 'preview' && op === 'inspect')) {
      if (option) args.push('--' + key)
    } else if (parameters.has(key) && typeof option !== 'boolean') {
      for (const item of Array.isArray(option) ? option : [option]) args.push('--' + key + '=' + String(item))
    } else {
      throw new Error('不支持的 CAD 参数或参数类型：' + key)
    }
  }
  return args
}

import { z } from 'zod'

const symbols = z.enum([
  'straightness', 'flatness', 'circularity', 'cylindricity', 'profile_line', 'profile_surface',
  'parallelism', 'perpendicularity', 'angularity', 'position', 'concentricity', 'symmetry',
  'circular_runout', 'total_runout',
])

/** Recognition uses source pixels, while the drawing writer receives millimetres. */
export function frameCells(width: z.ZodNumber, strict: boolean) {
  const symbol = z.object({ symbol: symbols, width })
  const value = z.object({ value: z.string().trim().min(1).max(32), width })
  const datum = z.object({ datum: z.string().trim().min(1).max(8), width })
  return z.tuple([strict ? symbol.strict() : symbol, strict ? value.strict() : value])
    .rest(strict ? datum.strict() : datum)
    .superRefine((cells, context) => {
      if (cells.length > 5) context.addIssue({ code: 'custom', message: '形位公差框最多支持三个基准格。' })
      if (cells.length === 2 && cells[0].symbol !== 'flatness') {
        context.addIssue({ code: 'custom', message: '请核对形位公差框的基准和原始标注。' })
      }
    })
}

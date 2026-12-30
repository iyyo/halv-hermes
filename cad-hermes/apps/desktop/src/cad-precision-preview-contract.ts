import { z } from 'zod'
import { precisionItem, sourcePath, sourcePathOf, viewportHandle } from './cad-precision-contract.ts'

const viewportOption = z.strictObject({
  handle: viewportHandle, layout: z.string().trim().min(1).max(2048),
  scale: z.number().positive(), rotation: z.literal([0, 90, 180, 270]),
  clip: z.enum(['circle', 'polygon', 'arc', 'ellipse']).optional(),
})
const viewportChoice = z.strictObject({
  path: sourcePath, options: z.array(viewportOption).max(200),
}).refine(({ options }) => new Set(options.map(option => option.handle)).size === options.length)

const target = z.strictObject({
  id: precisionItem.shape.id, number: z.int().min(1).max(999999),
  x: z.number().positive(), y: z.number().positive(), r: z.number().positive(),
  cx: z.number().nonnegative(), cy: z.number().nonnegative(), radius: z.number().positive(),
  top: z.number().nonnegative(), bottom: z.number().positive(),
  labelTop: z.number().nonnegative().optional(),
  issue: z.enum(['bounds', 'overlap', 'leader', 'annotation', 'frame', 'viewport', 'outsideFrame', 'leaderFrame']).optional(),
})

/** Coordinates are in the original sheet's viewBox, independent of zoom and display density. */
export const sheetPreview = z.strictObject({
  svg: z.string().max(8 * 1024 * 1024).startsWith('<svg ').endsWith('</svg>'),
  width: z.number().positive(), height: z.number().positive(),
  targets: z.array(target).min(1).max(200),
  viewportWarning: z.string().trim().min(1).max(512).optional(),
  viewportChoices: z.array(viewportChoice).max(200).optional(),
}).refine(({ viewportChoices = [], targets }) => {
  const paths = new Set(targets.map(item => sourcePathOf(item.id)))
  return viewportChoices.every(choice => paths.delete(choice.path))
}).refine(({ width, height, targets }) =>
  new Set(targets.map(item => item.id)).size === targets.length &&
  new Set(targets.map(item => item.number)).size === targets.length &&
  targets.every(({ x, y, r, cx, cy, radius, top, bottom }) =>
    bottom <= height && x >= r && x + r <= width && y >= top + r && y + r <= bottom &&
    cx >= radius && cx + radius <= width && cy >= top + radius && cy + radius <= bottom))

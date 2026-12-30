/** Measurements are observations on one workpiece. The drawing snapshot comes from Main. */
import { z } from 'zod'
import type { InspectionItem, InspectionPosition, InspectionSheet } from './cad-inspection-contract.ts'

const code = z.string().trim().min(1).max(64)
const label = z.string().trim().min(1).max(512)
const pageNumber = z.int().min(1).max(2147483647)

export const measurementScope = z.strictObject({ operation: code, batch: code, piece: code })
export const measurementTarget = z.strictObject({
  jobId: z.uuid(), itemId: label, positionId: label, scope: measurementScope,
})

export const measurementInput = z.strictObject({
  instrument: code,
  gaugeId: code,
  validUntil: z.iso.date().nullable(),
  environment: z.string().trim().min(1).max(256).nullable(),
  reading: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('NUMBER'), value: z.string().regex(/^[+-]?\d{1,12}(?:\.\d{1,12})?$/u) }),
    z.strictObject({ kind: z.literal('GAUGE'), go: z.boolean(), noGo: z.boolean() }),
  ]),
})

export const measurementDesign = z.strictObject({
  drawingId: z.uuid(),
  part: z.enum(['stem', 'flange']),
  ruleVersion: label,
  featureId: label,
  dimensionId: label,
  name: label,
  positionLabel: label,
  statement: z.string().trim().min(1).max(2000),
  unit: label,
  nominal: z.number(),
  lowerLimit: z.number().nullable(),
  upperLimit: z.number().nullable(),
  cadValue: z.number().nullable(),
  handle: label.nullable(),
})

export const measurementSubmission = measurementTarget.extend({
  requestId: z.uuid(), previousId: z.uuid().nullable(), input: measurementInput,
})
export const measurementRecord = measurementSubmission.extend({
  id: z.uuid(),
  design: measurementDesign,
  operatorId: z.string().regex(/^[1-9]\d*$/u),
  createdAt: z.iso.datetime(),
  reason: z.enum(['EXPIRED', 'UNKNOWN_CALIBRATION', 'RULE_PENDING']),
})
export const measurementPage = measurementTarget.extend({
  page: pageNumber, total: z.int().nonnegative(), rows: z.array(measurementRecord).max(10),
})
const sessionId = z.string().min(1).max(256)
export const measurementRequest = z.discriminatedUnion('action', [
  measurementSubmission.extend({ action: z.literal('measurement-save'), sessionId }),
  measurementTarget.extend({ action: z.literal('measurement-history'), sessionId, page: pageNumber }),
])

export type MeasurementScope = z.infer<typeof measurementScope>
export type MeasurementTarget = z.infer<typeof measurementTarget>
export type MeasurementInput = z.infer<typeof measurementInput>
export type MeasurementDesign = z.infer<typeof measurementDesign>
export type MeasurementSubmission = z.infer<typeof measurementSubmission>
export type MeasurementRecord = z.infer<typeof measurementRecord>
export type MeasurementPage = z.infer<typeof measurementPage>

/**
 * Capture design and observed CAD values independently for the selected measurement.
 * @param sheet Saved, version-checked inspection.
 * @param item Characteristic belonging to the sheet.
 * @param position Exact measurement point on this characteristic.
 * @returns Design snapshot attached to the submitted reading.
 */
export function measurementDesignOf(sheet: InspectionSheet, item: InspectionItem, position: InspectionPosition): MeasurementDesign {
  return measurementDesign.parse({
    drawingId: sheet.drawingId, part: sheet.part, ruleVersion: sheet.ruleVersion,
    featureId: item.featureId, dimensionId: item.dimensionId, name: item.name, positionLabel: position.label,
    statement: item.statement, unit: item.unit, nominal: item.nominal,
    lowerLimit: item.lowerLimit, upperLimit: item.upperLimit,
    cadValue: item.readback?.value ?? null, handle: item.readback?.handle ?? null,
  })
}

/** Local view coordinates are in millimetres. Main-view entities use the stem's global axis. */
import type { stemModel } from './cad-stem-model.ts'

export type StemPoint = [number, number]
export type StemDetailContext = {
  segment: ReturnType<typeof stemModel>['segments'][number]
  left: boolean
  cx: number
  cy: number
  gap: number
  maxRadius: number
}

export type StemDetailEntity = { id: string; layer: string } & (
  | { type: 'line'; start: StemPoint; end: StemPoint }
  | { type: 'circle'; center: StemPoint; radius: number }
  | { type: 'arc'; center: StemPoint; radius: number; start_angle: number; end_angle: number }
  | { type: 'polyline'; points: StemPoint[]; closed: boolean }
  | { type: 'hatch'; points: StemPoint[] }
  | { type: 'text'; insert: StemPoint; text: string; height: number }
)

export type StemDetailDimension = {
  parameter: string
  name: string
  nominal: number
  start: StemPoint
  end: StemPoint
  base: StemPoint
  angle: number
}

export type StemDetail = {
  main: StemDetailEntity[]
  detail: StemDetailEntity[]
  dimensions: StemDetailDimension[]
  notes: string[]
  profileTop?: StemPoint[]
}

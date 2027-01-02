import { ballValveSchematic } from './cad-ball-valve.ts'
import { globeValveSchematic } from './cad-globe-valve.ts'

export const valveSchematics = {
  'ball-valve': {
    draw: ballValveSchematic,
    name: '球阀',
    summary: '手动法兰球阀开启状态，纵剖及端视示意，模型尺寸未校准。',
    instructions: '若无先前指定的尺寸或特殊要求，立即调用 halv_cad_draft({"kind":"ball-valve"})，由本机生成示意图。说明尺寸未校准。',
  },
  'globe-valve': {
    draw: globeValveSchematic,
    name: '截止阀',
    summary: '手动法兰截止阀开启状态，纵剖示意，模型尺寸未校准。',
    instructions: '本次请求为截止阀。未指定尺寸或特殊要求时，直接调用 halv_cad_draft({"kind":"globe-valve"})，省略 input。说明尺寸未校准。已有明确制图要求时使用 manifest。',
  },
}

export type ValveSchematicKind = keyof typeof valveSchematics

export function valveRouteViolation(route: ValveSchematicKind, kind: unknown): string | undefined {
  const invalid = route === 'globe-valve' ? kind !== route && kind !== 'manifest' : kind === 'globe-valve'
  return invalid ? valveSchematics[route].instructions : undefined
}

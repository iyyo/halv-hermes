/** Exercise the desktop drawing channel with native geometry and dimensions. */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createLocalCadChannel } from '../apps/desktop/src/cad-local-drawing.ts'

const localTools = join(process.env.LOCALAPPDATA!, 'OmniCAD')
process.env.HALV_CAD_DXF2DWG = join(localTools, 'libredwg', 'dxf2dwg.exe')
process.env.HALV_CAD_DWGREAD = join(localTools, 'libredwg', 'dwgread.exe')
const channel = createLocalCadChannel(join(homedir(), 'Documents'),
  join(import.meta.dirname, '../skills/omnicad-drafting/scripts/deliver_drawing.py'),
  (_session, _request, message) => console.log(message), () => {})
const result = await channel.draw(JSON.stringify({
  version: 1, units: 'mm', title: '功能测试图', sheet: { bounds: [-30, -30, 130, 100] },
  entities: [
    { type: 'line', start: [0, 0], end: [100, 0] },
    { type: 'line', start: [100, 0], end: [100, 60] },
    { type: 'line', start: [100, 60], end: [0, 60] },
    { type: 'line', start: [0, 60], end: [0, 0] },
    { type: 'circle', center: [50, 30], radius: 10 },
    { type: 'linear_dimension', start: [0, 0], end: [100, 0], base: [50, -15], angle: 0, expected: 100 },
    { type: 'linear_dimension', start: [100, 0], end: [100, 60], base: [115, 30], angle: 90, expected: 60 },
  ],
}), 'e2e-test', 'eb584607-3333-4444-8555-3dd936680abd')
console.log(JSON.stringify(result))

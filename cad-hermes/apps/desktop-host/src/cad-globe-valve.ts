type Point = [number, number]

/** Open, manually operated flanged globe valve. Coordinates are illustrative. */
export function globeValveSchematic(): string {
  const entities: object[] = []
  const line = (layer: string, start: Point, end: Point) => entities.push({ type: 'line', layer, start, end })
  const outline = (layer: string, points: Point[], closed = false) => entities.push({ type: 'polyline', layer, points, closed })
  const box = (layer: string, left: number, bottom: number, right: number, top: number) => {
    outline(layer, [[left, bottom], [right, bottom], [right, top], [left, top]], true)
  }
  const label = (x: number, y: number, text: string, height = 4) => {
    entities.push({ type: 'text', layer: 'NOTES', insert: [x, y], height, text })
  }

  box('FRAME', -126, -70, 126, 136)
  label(-114, 121, '手动法兰截止阀 · 纵剖示意', 6)
  label(-114, -60, '开启状态 · 模型尺寸未校准，仅供结构说明')

  outline('BODY', [[-94, 19], [-62, 19], [-42, 37], [-26, 42], [26, 42], [42, 37], [62, 19], [94, 19]])
  outline('BODY', [[-94, -19], [-63, -19], [-45, -34], [-26, -42], [26, -42], [45, -34], [63, -19], [94, -19]])
  // The partition takes flow from below the seat on the inlet side to above it on the outlet side.
  outline('PASSAGE', [[-104, 12], [-65, 12], [-39, -1], [-12, -1], [-12, -9], [-40, -9], [-65, 8], [-94, 8]])
  outline('PASSAGE', [[104, -12], [65, -12], [41, -9], [12, -9], [12, -1], [40, -1], [65, -8], [94, -8]])
  outline('PASSAGE', [[-104, -12], [-65, -12], [-42, -29], [-24, -33], [24, -33], [40, -26], [48, -10]])
  outline('PASSAGE', [[104, 12], [65, 12], [45, 28], [27, 34], [-27, 34], [-39, 29], [-51, 5]])
  for (const [left, right] of [[-104, -94], [94, 104]] as const) {
    box('FLANGE', left, 12, right, 28)
    box('FLANGE', left, -28, right, -12)
  }

  box('BONNET', -28, 42, 28, 48)
  outline('BONNET', [[-21, 48], [-15, 71], [-8, 76], [8, 76], [15, 71], [21, 48]])
  box('STEM', -3, 13, 3, 91)
  outline('DISC', [[-10, 8], [10, 8], [14, 13], [-14, 13]], true)
  box('HANDWHEEL', -32, 91, 32, 97)
  box('HANDWHEEL', -5, 97, 5, 102)
  line('SEAT', [-17, -1], [-12, -1])
  line('SEAT', [12, -1], [17, -1])

  label(-102, -42, '入口')
  label(87, -49, '出口')
  for (const [y, name, target] of [[96, '手轮', [32, 94]], [77, '阀盖', [16, 67]],
    [59, '阀杆', [3, 56]], [37, '阀瓣', [14, 13]], [-37, '阀座', [12, -5]]] as const) {
    label(89, y + 2, name)
    outline('NOTES', [[107, y], [74, y], [...target]])
  }
  return JSON.stringify({ version: 1, units: 'mm', title: '手动法兰截止阀纵剖示意图（模型尺寸未校准）',
    sheet: { bounds: [-130, -74, 130, 140] }, entities })
}

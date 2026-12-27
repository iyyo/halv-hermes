type Point = [number, number]

/** Open, manually operated flanged valve. Coordinates describe the illustration only. */
export function ballValveSchematic(): string {
  const entities: object[] = []
  function line(layer: string, start: Point, end: Point) {
    entities.push({ type: 'line', layer, start, end })
  }
  function outline(layer: string, points: Point[]) {
    entities.push({ type: 'polyline', layer, points, closed: true })
  }
  function box(layer: string, left: number, bottom: number, right: number, top: number) {
    outline(layer, [[left, bottom], [right, bottom], [right, top], [left, top]])
  }
  function label(x: number, y: number, text: string, height = 3.6) {
    entities.push({ type: 'text', layer: 'NOTES', insert: [x, y], height, text })
  }
  function axis(x: number, y: number, length: number, vertical = false) {
    const point = (n: number): Point => vertical ? [x, y + n] : [x + n, y]
    for (let i = 0; i < length; i += 16) {
      line('CENTER', point(i), point(Math.min(i + 10, length)))
      if (i + 12 < length) line('CENTER', point(i + 12), point(Math.min(i + 14, length)))
    }
  }

  box('FRAME', -110, -84, 220, 132)
  line('FRAME', [-110, -63], [220, -63])
  line('FRAME', [-110, 113], [220, 113])
  label(-102, 119, '手动法兰球阀   /   结构示意图', 5.5)
  label(148, 120, '开启状态', 4)
  label(-102, -76, '纵向剖视', 4)
  label(-44, -76, '模型尺寸未校准，仅供结构说明')
  label(137, -76, '法兰端视', 4)

  const radius = 33
  const bore = 14
  const chord = Math.sqrt(radius ** 2 - bore ** 2)
  const angle = Math.asin(bore / radius) * 180 / Math.PI
  for (const offset of [0, 180]) {
    entities.push({ type: 'arc', layer: 'BALL', center: [0, 0], radius,
      start_angle: offset + angle, end_angle: offset + 180 - angle })
  }
  for (const y of [-1, 1]) {
    line('BALL', [-chord, y * bore], [chord, y * bore])
    for (const x of [-1, 1]) {
      const at = (a: number, b: number): Point => [x * a, y * b]
      const inner = y > 0 ? 9 : 0
      outline('BODY', [
        at(inner, 39), at(33, 39), at(43, 29), at(43, 22), at(38, 22), at(38, bore),
        at(87, bore), at(87, 34), at(74, 34), at(74, 25), at(53, 25),
        at(53, 35), at(39, 49), at(inner, 49),
      ])
      box('FLANGE', x * 74, y * 44, x * 87, y * 50)
      outline('SEAT', [at(chord, bore), at(38, bore), at(38, 22), at(Math.sqrt(radius ** 2 - 22 ** 2), 22),
        ...[20, 18, 16].map(h => at(Math.sqrt(radius ** 2 - h ** 2), h))])
      for (let i = 0; i <= 3; i++) line('HATCH', at(45 + i * 6, 14), at(56 + i * 6, 25))
      for (let i = 0; i < 3; i++) line('HATCH', at(12 + i * 5, 39), at(22 + i * 5, 49))
      line('HATCH', at(77, 25), at(86, 34))
      line('HATCH', at(75, 44), at(81, 50))
      line('HATCH', at(81, 44), at(87, 50))
    }
  }
  for (const side of [-1, 1]) {
    box('BONNET', side * 9, 49, side * 18, 70)
    box('PACKING', side * 6, 51, side * 9, 67)
    box('GLAND', side * 6, 70, side * 21, 76)
  }
  box('STEM', -6, 33, 6, 86)
  outline('HANDLE', [[-12, 86], [36, 86], [47, 93], [93, 93], [93, 101], [44, 101], [33, 94], [-12, 94]])
  box('HANDLE', -9, 94, 9, 101)
  box('GRIP', 51, 91, 95, 103)
  axis(-97, 0, 194)
  axis(0, -57, 164, true)

  const endX = 153
  for (const r of [50, 30, bore]) entities.push({ type: 'circle', layer: 'FLANGE', center: [endX, 0], radius: r })
  for (let i = 0; i < 8; i++) {
    const theta = i * Math.PI / 4
    const center = [endX + 39 * Math.cos(theta), 39 * Math.sin(theta)]
    entities.push({ type: 'circle', layer: 'HOLES', center, radius: 5 })
  }
  box('BONNET', 139, 50, 167, 70)
  box('GLAND', 133, 70, 173, 76)
  box('STEM', 147, 76, 159, 86)
  box('HANDLE', 141, 86, 165, 94)
  box('GRIP', 143, 91, 163, 103)
  axis(97, 0, 112)
  axis(endX, -57, 164, true)

  for (const [y, name, target] of [
    [103, '手柄', [-11, 90]], [92, '阀杆', [-4, 80]], [81, '球体', [-13, 24]],
    [70, '阀体', [-35, 44]], [59, '阀座', [-34, 18]],
  ] as const) {
    label(-101, y, name)
    line('NOTES', [-88, y + 1], [-63, y + 1])
    line('NOTES', [-63, y + 1], [...target])
    entities.push({ type: 'circle', layer: 'NOTES', center: target, radius: 0.9 })
  }
  return JSON.stringify({ version: 1, units: 'mm', title: '手动法兰球阀结构示意图（模型尺寸未校准）',
    sheet: { bounds: [-115, -89, 225, 137] }, entities })
}

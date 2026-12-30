/** CAD 剖面在翻转 Y 轴前定义图案，法兰与阀杆共用。 */
export function SectionHatch({ id, spacing }: { id: string; spacing: number }) {
  return <defs>
    <pattern id={id} patternUnits="userSpaceOnUse" width={spacing} height={spacing} patternTransform="rotate(-45)">
      <line x1={spacing / 2} x2={spacing / 2} y1={0} y2={spacing}
        stroke="currentColor" strokeWidth={0.75} vectorEffect="non-scaling-stroke" />
    </pattern>
  </defs>
}

/** Paired reviews append the PDF name after the original CAD filename. */
export function sourceFormat(name: string) {
  const source = name.match(/\.(dxf|dwg)(?=$| · .+\.pdf$)/iu)
  return source?.[1]?.toLowerCase() === 'dxf' ? 'DXF' : 'DWG'
}

/** Prefer the existing 2019 automation target. Busy editors must be retried, never switched. */
export const cadRunningInstanceScript = String.raw`
function GetRunningAutoCad {
  try { return [Runtime.InteropServices.Marshal]::GetActiveObject('AutoCAD.Application.23') }
  catch {
    if ($_.Exception.GetBaseException().HResult -notin @(-2147221021, -2147221005, -2147221164)) { throw }
  }
  return [Runtime.InteropServices.Marshal]::GetActiveObject('AutoCAD.Application.26')
}
`

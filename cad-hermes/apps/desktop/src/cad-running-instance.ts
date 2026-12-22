/** The version-independent COM registration can point to a different release. */
export const cadRunningInstanceScript = String.raw`
function GetRunningAutoCad {
  try { return [Runtime.InteropServices.Marshal]::GetActiveObject('AutoCAD.Application') }
  catch {
    if ($_.Exception.GetBaseException().HResult -notin @(-2147221021, -2147221005)) { throw }
    return [Runtime.InteropServices.Marshal]::GetActiveObject('AutoCAD.Application.23.1')
  }
}
`

/** Attach exclusively to the running AutoCAD 2019 instance in the current session. */
export const cadRunningInstanceScript = String.raw`
function GetRunningAutoCad {
  return [Runtime.InteropServices.Marshal]::GetActiveObject('AutoCAD.Application.23')
}
`

const dimensionChange = /^(?:(?:从|由)?(\d+(?:\.\d+)?)(毫米|mm|°|度)?)?(?:改为|改成|改到|改至|调整为|换成|换为|→)(\d+(?:\.\d+)?)(毫米|mm|°|度)?$/iu

export function checkValue(text: string, current: number | undefined, angular = false) {
  const match = dimensionChange.exec(text)
  if (!match || current === undefined) return
  if ([match[2], match[4]].some(unit => unit && angular !== (unit === '°' || unit === '度'))) return
  if (match[1] && Number(match[1]) !== current) return
  return Number(match[3])
}

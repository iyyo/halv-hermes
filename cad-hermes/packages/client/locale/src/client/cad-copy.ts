/** Brand translation templates only. Interpolated filenames, IDs and user text stay literal. */
export function cadCopy(namespace: string, entries: Record<string, string>): Record<string, string> {
  // The search settings name the actual third-party API used for billing.
  if (namespace === 'settings.webSearch') return entries
  const product = document.documentElement.dataset.halvProduct
  if (!product) return entries
  const copy = { ...entries }
  for (const [key, template] of Object.entries(entries)) {
    copy[key] = template
      .replaceAll(/\b(?:HALV CAD|DeepSeek Harness|Harness|DSH)\b/gu, product)
      .replaceAll(/\bDeepSeek\b/gu, 'HALV')
      .replaceAll(/\bdsh(?=\s)/gu, 'halv')
  }
  return copy
}

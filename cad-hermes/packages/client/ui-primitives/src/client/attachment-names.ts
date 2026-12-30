/** Keep file positions consistent between draft and message, including intervening images. */
export function attachmentNames(names: readonly (string | undefined)[]) {
  const counts = new Map<string, number>()
  for (const name of names) {
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return names.map((name, index) => name && (counts.get(name) ?? 0) > 1
    ? `[${String(index + 1)}] ${name}` : name)
}

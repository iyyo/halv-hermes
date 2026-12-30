import type { Stem } from './cad-draft-stem-input.ts'

const roles = { 设计: 'design', 测量: 'measurement', 装配: 'assembly' } as const
type Role = keyof typeof roles
const roleName = /^(设计|测量|装配)基准/u
const clear = /^(?:取消|删除|去掉|移除|清除|清空)/u
const change = /^(?:修改|更改|改|调整|设|换)(?:为|成|到|至)/u
const named = /^(?:新增|增加|添加|设置|指定|取消|删除|去掉|移除|清除|清空)?(设计|测量|装配)基准/u
const all = /^(?:取消|删除|去掉|移除|清除|清空)(?:所有|全部)(?:阀杆)?基准$/u

/** Keep the original spelling and punctuation of the other machining clauses. */
export function splitDatums(text: string) {
  const entries: string[] = []
  const rest: string[] = []
  const body = text.trim().replace(/[。！!]+$/u, '')
    .replace(/(?:并且|以及|并|和|及)(?=\s*(?:取消|去掉|删除|新增|添加)?(?:设计|测量|装配)基准)/gu, '，')
  for (const raw of body.split(/(?=[，,、；;。])/u)) {
    const clause = raw.replace(/\s+/gu, '').replace(/^[，,、；;。]/u, '')
    if (!clause.includes('基准')) rest.push(raw)
    else entries.push(...clause.split(/(?<=端面|轴肩|\d)(?=(?:设计|测量|装配)基准)/u))
  }
  return { entries, rest: rest.join('').replace(/^[，,、；;。]/u, '') }
}

function location(text: string, count: number) {
  if (text === '左端面') return 'left'
  if (text === '右端面') return 'right'
  const match = /^(?:轴肩([1-9]\d{0,2})|第([1-9]\d{0,2})个?轴肩)$/u.exec(text)
  const index = Number(match?.[1] ?? match?.[2])
  if (index < count) return 'shoulder-' + String(index)
}

type Result = { datums?: Stem['datums'] } | { issue: string; fields: string[] }

/** An edit replaces the entire datum object, including unchanged roles. */
export function resolveDatums(entries: string[], count: number, parent?: Stem): Result {
  if (!entries.length) return {}
  let datums = { ...parent?.datums }
  const seen = new Set<Role>()
  const choices = '左端面、右端面或从左起轴肩编号（1 至 ' + String(count - 1) + '）'
  for (const entry of entries) {
    if (all.test(entry)) {
      if (entries.length === 1 && parent?.datums) return { datums: null }
      return { issue: '要清空的已有基准，清空全部不能同时指定其他基准', fields: [] }
    }
    const role = named.exec(entry)?.[1] as Role | undefined
    if (!role) return { issue: '基准用途（设计、测量或装配）和位置，' + choices, fields: ['基准'] }
    const label = role + '基准'
    if (seen.has(role)) return { issue: label + '的唯一位置，' + choices, fields: [label] }
    seen.add(role)
    const key = roles[role]
    const suffix = entry.replace(named, '')
    if (clear.test(entry) || clear.test(suffix)) {
      if (!parent?.datums?.[key] || (clear.test(entry) ? suffix : suffix.replace(clear, ''))) {
        return { issue: '要取消的已有' + label, fields: [] }
      }
      const { [key]: _removed, ...remaining } = datums
      datums = remaining
      continue
    }
    const detail = suffix.replace(change, '').replace(/^(?:为|是|选用|采用|[:：=])/u, '')
    const value = location(detail, count)
    if (!value) return { issue: label + '的位置，' + choices, fields: [label] }
    datums[key] = value
  }
  return { datums: Object.keys(datums).length ? datums : null }
}

/** Replace only the outstanding role, keeping other confirmed clauses and the parent intact. */
export function datumAnswer(entries: string[], field: string, reply: string) {
  if (field === '基准') {
    const index = entries.findIndex(entry => !named.test(entry))
    const original = entries[index]
    if (!original) return
    const replacement = reply.replace(/^(设计|测量|装配)(?:基准)?$/u, '$1' + original)
    if (!roleName.test(replacement)) return
    return entries.map((entry, i) => i === index ? replacement : entry)
  }
  const related = (entry: string) => named.exec(entry)?.[1] === field.replace(/基准$/u, '')
  const prior = entries.find(related)
  if (!prior || (reply.includes('基准') && !reply.startsWith(field))) return
  const value = prior.endsWith('轴肩') && /^[1-9]\d*$/u.test(reply) ? '轴肩' + reply : reply
  const replacement = reply.startsWith(field) ? reply : field + value
  return [...entries.filter(entry => !related(entry)), replacement]
}

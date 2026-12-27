/** Order determines the real package used for the command and its usage event. */
export const cadSkillGroups = [
  { ids: ['cad', 'parametric-modeling', 'implicits'], name: '三维建模与检查',
    description: '设计和检查零件、装配体、二维轮廓与隐式曲面。' },
  { ids: ['omnicad-drafting', 'engineering-drawing', 'maiyulao-cad'], name: '工程制图与识读',
    bundledFallback: 'omnicad-drafting',
    description: '绘制、编辑和还原 CAD 图纸，查询算量、审图批注、版本比对与批量导出。' },
  { ids: ['fea', 'robot-simulation'], name: '分析与仿真',
    description: '分析零件应力和变形，编写与检查机器人仿真场景。' },
  { ids: ['pcb'], name: '电子设计', description: '' },
  { ids: ['print3d', 'sendcutsend'], name: '制造与加工',
    description: '生成三维打印切片，检查钣金切割与加工要求。' },
  { ids: ['render'], name: '渲染与展示', description: '' },
]

export function skillMembers(id: string): string[] {
  return cadSkillGroups.find(group => group.ids.includes(id))?.ids ?? [id]
}

export interface SkillRow {
  skillId: string
  name: string
  description: string
  enabled: boolean
  version?: string
  builtin?: boolean
  aliases?: string[]
  inactive?: string[]
  warning?: string
  error?: string | undefined
}

/** Keep legacy mixed preferences until the user explicitly chooses all or none. */
export function skillCatalog(rows: SkillRow[]): SkillRow[] {
  const remaining = new Map(rows.map(row => [row.skillId, row]))
  const result = []
  for (const group of cadSkillGroups) {
    const members = group.ids.flatMap(id => {
      const row = remaining.get(id)
      remaining.delete(id)
      return row ? [row] : []
    })
    const enabled = members.filter(row => row.enabled && !row.error)
    const primary = enabled[0] ?? members[0]
    if (!primary) continue
    const errors = members.flatMap(row => row.error ? [`${row.name}：${row.error}`] : [])
    const problem = errors.join('；')
    result.push({
      ...primary,
      enabled: enabled.length > 0,
      ...members.length > 1 ? { name: group.name, description: group.description } : {},
      aliases: enabled.slice(1).map(row => row.skillId),
      inactive: enabled.length ? members.filter(row => !row.enabled || row.error).map(row =>
        row.skillId === 'parametric-modeling' && row.name === '三维建模' ? '本机参数化建模' : row.name) : [],
      error: enabled.length ? undefined : problem || undefined,
      ...(enabled.length && problem ? { warning: problem } : {}),
    })
  }
  return [...result, ...remaining.values()]
}

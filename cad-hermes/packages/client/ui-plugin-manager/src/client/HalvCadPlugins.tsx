import { useEffect, useState, type ReactNode } from 'react'
import {
  Button, IconLayersOutlineRegular, IconPlanOutlineRegular, IconGaugeOutlineRegular,
  IconSlidersTwoOutlineRegular, IconEditOutlineRegular, IconBranchOutlineRegular,
  IconDownloadOutlineRegular, IconScreenshotOutlineRegular, IconPlayOutlineRegular,
  IconInspectOutlineRegular, IconSkillOutlineRegular, Switch,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { CardHead } from './CardHead.tsx'
import type { Translate } from './presentation.ts'
import css from './PluginManagerPage.module.css'

type Skill = { skillId: string; name: string; description: string; enabled: boolean; version?: string; builtin?: boolean; error?: string }

const skillIcons = new Map([
  ['cad', IconLayersOutlineRegular],
  ['engineering-drawing', IconPlanOutlineRegular],
  ['fea', IconGaugeOutlineRegular],
  ['implicits', IconSlidersTwoOutlineRegular],
  ['omnicad-drafting', IconEditOutlineRegular],
  ['pcb', IconBranchOutlineRegular],
  ['print3d', IconDownloadOutlineRegular],
  ['render', IconScreenshotOutlineRegular],
  ['robot-simulation', IconPlayOutlineRegular],
  ['sendcutsend', IconInspectOutlineRegular],
])

const skillCategories = [
  { title: '建模与曲面', ids: ['cad', 'parametric-modeling', 'implicits'] },
  { title: '制图与识读', ids: ['engineering-drawing', 'omnicad-drafting', 'maiyulao-cad'] },
  { title: '分析与仿真', ids: ['fea', 'robot-simulation'] },
  { title: '电子设计', ids: ['pcb'] },
  { title: '制造与加工', ids: ['print3d', 'sendcutsend'] },
  { title: '渲染与展示', ids: ['render'] },
]
const categorizedIds = new Set(skillCategories.flatMap(category => category.ids))

export function HalvCadPlugins({ t }: { readonly t: Translate }): ReactNode {
  const desktop = (window as Window & { dshDesktop?: { cadDrawing(request: unknown): Promise<unknown> } }).dshDesktop
  const [skills, setSkills] = useState<Skill[]>([])
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function load(skill?: Skill, enabled?: boolean): Promise<void> {
    if (!desktop || busy) return
    setBusy(true)
    setFailed(false)
    try {
      const rows = await desktop.cadDrawing(skill
        ? { action: 'skill-toggle', id: skill.skillId, builtin: skill.builtin, enabled }
        : { action: 'skill-list' })
      if (Array.isArray(rows)) setSkills(rows)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => { void load() }, [desktop])

  const groups = [
    ...skillCategories.map(({ title, ids }) => ({ title, items: skills.filter(skill => ids.includes(skill.skillId)) })),
    { title: '其他技能', items: skills.filter(skill => !categorizedIds.has(skill.skillId)) },
  ]

  return <section className={css.page} data-plugin-panel aria-busy={busy}>
    <div className={css.pageBody} data-plugin-body>
      <div className={css.group}>
        <div className={css.groupHead}>
          <h3 className={css.groupTitle}>技能</h3>
          <Button size="sm" disabled={busy} onClick={() => { void load() }}>刷新</Button>
        </div>
        {failed && <p className={css.reason} role="alert">无法同步技能，请刷新重试。</p>}
      </div>
        {groups.filter(group => group.items.length > 0).map(({ title, items }) => (
          <section className={css.group} key={title} aria-label={title}>
            <div className={css.groupHead}>
              <h4 className={css.groupTitle}>{title}</h4>
            </div>
            <ul className={css.cards}>
              {items.map(skill => {
                const Icon = skillIcons.get(skill.skillId) ?? IconSkillOutlineRegular
                return <li className={css.card} key={skill.skillId}>
                  <CardHead title={skill.name} t={t} icon={<Icon size={24} />}
                    description={skill.description}
                    end={<Switch label={`启用 ${skill.name}`} checked={skill.enabled} disabled={busy}
                      onChange={next => { void load(skill, next) }} />} />
                  {skill.error && <p className={css.reason} role="alert">{skill.error}</p>}
                </li>
              })}
            </ul>
          </section>
        ))}
    </div>
  </section>
}

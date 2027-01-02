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

type Skill = {
  skillId: string
  name: string
  description: string
  enabled: boolean
  inactive?: string[]
  error?: string
  warning?: string
}

const skillIcons = new Map([
  ['cad', IconLayersOutlineRegular],
  ['parametric-modeling', IconLayersOutlineRegular],
  ['engineering-drawing', IconPlanOutlineRegular],
  ['fea', IconGaugeOutlineRegular],
  ['implicits', IconSlidersTwoOutlineRegular],
  ['omnicad-drafting', IconEditOutlineRegular],
  ['maiyulao-cad', IconInspectOutlineRegular],
  ['pcb', IconBranchOutlineRegular],
  ['print3d', IconDownloadOutlineRegular],
  ['render', IconScreenshotOutlineRegular],
  ['robot-simulation', IconPlayOutlineRegular],
  ['sendcutsend', IconInspectOutlineRegular],
])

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
        ? { action: 'skill-toggle', id: skill.skillId, enabled }
        : { action: 'skill-list' })
      if (Array.isArray(rows)) {
        setSkills(rows)
        window.dispatchEvent(new Event('halv:skills-changed'))
      }
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => { void load() }, [desktop])

  return <section className={`${css.page} ${css.cadSkills}`} data-plugin-panel aria-busy={busy}>
    <div className={css.pageBody} data-plugin-body>
      <div className={css.group}>
        <div className={css.groupHead}>
          <h3 className={css.groupTitle}>技能</h3>
          <Button size="sm" disabled={busy} onClick={() => { void load() }}>刷新</Button>
        </div>
        {failed && <p className={css.reason} role="alert">无法同步技能，请刷新重试。</p>}
        <ul className={css.cards}>
          {skills.map(skill => {
            const Icon = skillIcons.get(skill.skillId) ?? IconSkillOutlineRegular
            return <li className={css.card} key={skill.skillId}>
              <CardHead title={skill.name} t={t} icon={<Icon size={24} />}
                description={skill.inactive?.length ? `${skill.description} 未启用：${skill.inactive.join('、')}` : skill.description}
                end={<>
                  {!!skill.inactive?.length && <Button size="sm" disabled={busy}
                    onClick={() => { void load(skill, true) }}>启用全部</Button>}
                  <Switch label={`启用 ${skill.name}`} checked={skill.enabled} disabled={busy}
                    onChange={next => { void load(skill, next) }} />
                </>} />
              {(skill.error || skill.warning) && <p className={css.reason} role="alert">{skill.error || skill.warning}</p>}
            </li>
          })}
        </ul>
      </div>
    </div>
  </section>
}

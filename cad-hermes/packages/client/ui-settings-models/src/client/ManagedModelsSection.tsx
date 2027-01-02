/** Read-only view of the model catalog supplied to HALV CAD by the desktop Host. */
import { useEffect, useState } from 'react'
import type { InjectFace } from '@deepseek-ai/dsh-client-ui-slots/client'
import { DesktopSettingsButton, IconLayersOutlineRegular, IconLoadingOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ModelsSectionInjected } from './ModelsSection.tsx'
import styles from './ModelsSection.module.css'

/** Render only the administered provider's base catalog. */
export function ManagedModelsSection({ injected }: {
  injected: Omit<InjectFace<ModelsSectionInjected>, 'operations'>
}) {
  const { controller, t } = injected
  const [attempt, setAttempt] = useState(0)
  const [models, setModels] = useState<readonly { id: string; name: string }[]>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    void controller.readModelCatalog().then(result => {
      if (!active) return
      if (!result.ok || result.value.failures.some(failure => ['halv-managed', 'halv-responses'].includes(failure.id))) {
        setFailed(true)
        return
      }
      setModels(result.value.groups.filter(group => ['halv-managed', 'halv-responses'].includes(group.id)).flatMap(group => group.models))
    }).catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [controller, attempt])
  return (
    <div className={`${styles['section']} ${styles['managedSection']}`} aria-busy={!failed && models === undefined}>
      <div className={styles['sectionHeader']}>
        <h2 className={styles['title']}>{t('title')}</h2>
        <p className={styles['intro']}>{t('managedIntro')}</p>
      </div>
      {!failed && models === undefined && <div role="status" aria-label={t('title')}><IconLoadingOutlineRegular size={16} /></div>}
      {failed && <div className={styles['managedError']}>
        <p className={styles['error']} role="alert">{t('loadFailed')}</p>
        <DesktopSettingsButton onClick={() => {
          setFailed(false)
          setAttempt(value => value + 1)
        }}>{t('retry')}</DesktopSettingsButton>
      </div>}
      {models?.length === 0 && <p className={styles['intro']}>{t('managedEmpty')}</p>}
      {models && models.length > 0 && <ul className={styles['managedRows']}>
        {models.map(model => <li className={styles['managedRow']} key={model.id}>
          <span className={styles['managedIcon']} aria-hidden="true"><IconLayersOutlineRegular size={16} /></span>
          <span className={styles['rowName']}>{model.name}</span>
        </li>)}
      </ul>}
    </div>
  )
}

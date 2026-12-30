/** Fit both projections in model space while retaining the end view's square pointer surface. */
import type { ReactNode } from 'react'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { annotationTransform } from '../cad-balloon-render.ts'
import type { FlangeRecipe } from '../cad-flange.ts'
import { positionDescription } from './cad-flange-position-draft.ts'
import { FlangeSectionPreview, type FlangeSectionView } from './cad-flange-section-preview.tsx'

/**
 * @param props Actual drawing annotations, section and interactive or read-only end view.
 * @returns A shared viewport for the parent and current drawings including all datum symbols.
 */
export function PositionPreview({ recipe, view, feature, selected, children }: {
  recipe: FlangeRecipe
  view: FlangeSectionView
  feature?: string | string[] | undefined
  selected: string
  children: ReactNode
}) {
  const { viewport, position } = view
  if (!viewport) return null
  const size = recipe.outerDiameter
  const offset = -size / 2
  const active = Array.isArray(feature) ? feature.includes('position') : feature === 'position'
  const description = position && recipe.position && positionDescription(recipe.position)
  return <svg className={fields.label} width="100%" viewBox={viewport.viewBox} aria-label={description} role="group">
    <foreignObject x={offset} y={offset} width={size} height={size} overflow="visible">{children}</foreignObject>
    <FlangeSectionPreview nested recipe={recipe} view={view} feature={feature} holeId={selected} />
    <g pointerEvents="none" aria-hidden="true">
      {position?.marks.map(({ id, d, labels, targetId }) => {
        const ink = active && id.startsWith('position-') ? 'var(--dsw-alias-state-business-primary)' : 'currentColor'
        return <g key={id} data-entity-id={id} data-target-id={targetId} stroke={ink} fill="none">
          {d && <path d={d} transform="scale(1 -1)" vectorEffect="non-scaling-stroke" />}
          {labels?.map(label => <text key={label.text} transform={annotationTransform(label)} fontSize={label.height * 1.3}
            textAnchor="middle" dominantBaseline="central" stroke="none" fill={ink}>{label.text}</text>)}
        </g>
      })}
    </g>
  </svg>
}

import { CAD_PRODUCT } from '../cad-brand.ts'

/** Identify the product in inspection views that cover the application rail. */
export function CadInspectionBrand() {
  return <span className="halv-inspection-brand">
    <span data-halv-brand-mark="" aria-hidden="true" />
    {CAD_PRODUCT}
  </span>
}

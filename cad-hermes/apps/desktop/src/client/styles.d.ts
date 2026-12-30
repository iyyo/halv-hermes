/** Stylesheets bundled by the standalone Welcome renderer. */
declare module '*.module.css' {
  const classes: Record<string, string>
  export default classes
}

declare module '*.css'

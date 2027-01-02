export const zoomLabels = { controls: '图纸缩放', out: '缩小', into: '放大', menu: '缩放比例', value: (value: number) => String(value) + '%' }
export function keepVisible() { /* Keyboard-accessible zoom stays visible. */ }

// The end view of a flange is centred at model origin. Keep the whole bolt pattern in sight
// when the selected mark fits there. Detail views and closer inspection follow the selection.
export function frameSelection(viewport: HTMLDivElement, mark: Element, overview: boolean) {
  const svg = viewport.querySelector('svg')
  if (typeof svg?.getScreenCTM !== 'function') return
  const matrix = svg.getScreenCTM()
  if (!matrix) return
  const frame = viewport.getBoundingClientRect()
  const target = mark.getBoundingClientRect()
  // Dialog entry scales screen rectangles, but scroll offsets stay in layout pixels.
  const scaleX = viewport.offsetWidth && frame.width ? frame.width / viewport.offsetWidth : 1
  const scaleY = viewport.offsetHeight && frame.height ? frame.height / viewport.offsetHeight : 1
  const fits = overview && Math.abs(target.left + target.width / 2 - matrix.e) + target.width < viewport.clientWidth * scaleX / 2 &&
    Math.abs(target.top + target.height / 2 - matrix.f) + target.height < viewport.clientHeight * scaleY / 2
  const x = fits ? matrix.e : target.left + target.width / 2
  const y = fits ? matrix.f : target.top + target.height / 2
  viewport.scrollLeft += (x - frame.left) / scaleX - viewport.clientWidth / 2
  viewport.scrollTop += (y - frame.top) / scaleY - viewport.clientHeight / 2
}

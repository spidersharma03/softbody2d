/** Tiny declarative control panel — no dependencies, just DOM. */

export function group(parent: HTMLElement, title: string): HTMLElement {
  const el = document.createElement('div')
  el.className = 'group'
  const h = document.createElement('h3')
  h.textContent = title
  el.appendChild(h)
  parent.appendChild(el)
  return el
}

export interface SliderOptions {
  min: number
  max: number
  step: number
  value: number
  format?: (v: number) => string
}

export function slider(
  parent: HTMLElement,
  label: string,
  opts: SliderOptions,
  onChange: (v: number) => void,
): { set: (v: number) => void } {
  const row = document.createElement('label')
  row.className = 'row'
  const name = document.createElement('span')
  name.className = 'name'
  name.textContent = label
  const value = document.createElement('span')
  value.className = 'value'
  const input = document.createElement('input')
  input.type = 'range'
  input.min = String(opts.min)
  input.max = String(opts.max)
  input.step = String(opts.step)
  input.value = String(opts.value)

  const fmt = opts.format ?? ((v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(2)))
  const show = (v: number) => { value.textContent = fmt(v) }
  show(opts.value)

  input.addEventListener('input', () => {
    const v = parseFloat(input.value)
    show(v)
    onChange(v)
  })

  const head = document.createElement('div')
  head.className = 'head'
  head.append(name, value)
  row.append(head, input)
  parent.appendChild(row)

  return {
    set(v: number) {
      input.value = String(v)
      show(v)
    },
  }
}

export function toggle(
  parent: HTMLElement,
  label: string,
  value: boolean,
  onChange: (v: boolean) => void,
): void {
  const row = document.createElement('label')
  row.className = 'row check'
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.checked = value
  const name = document.createElement('span')
  name.textContent = label
  input.addEventListener('change', () => onChange(input.checked))
  row.append(input, name)
  parent.appendChild(row)
}

export function buttons(
  parent: HTMLElement,
  items: { label: string; onClick: () => void }[],
): HTMLButtonElement[] {
  const bar = document.createElement('div')
  bar.className = 'buttons'
  const made = items.map(({ label, onClick }) => {
    const b = document.createElement('button')
    b.textContent = label
    b.addEventListener('click', onClick)
    bar.appendChild(b)
    return b
  })
  parent.appendChild(bar)
  return made
}

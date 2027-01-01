// Small DOM toolkit for the lesson panel: sliders, choices, switches, readouts, text.
import { Chart } from './charts.js'

export const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v
    else if (k === 'html') node.innerHTML = v
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v)
    else if (v !== undefined && v !== null) node.setAttribute(k, v)
  }
  for (const c of children.flat()) if (c !== null && c !== undefined) node.append(c)
  return node
}
const SOURCE = 'https://github.com/MahmoodMahmood/Motion-Planning-Demos/blob/master/js/three/caravan/'

export class Panel {
  constructor(host) { this.host = host; this.stack = [host]; this.charts = [] }
  get at() { return this.stack[this.stack.length - 1] }
  add(node) { this.at.append(node); return node }

  clear() { this.charts.forEach((c) => c.dispose()); this.charts = []; this.host.replaceChildren(); this.stack = [this.host]; this.host.scrollTop = 0 }

  text(html, className = '') { return this.add(el('p', { html, class: className })) }
  heading(text) { return this.add(el('h3', {}, text)) }
  formula(html, note = '') { return this.add(el('div', { class: 'formula', html: html + (note ? `<small>${note}</small>` : '') })) }

  /** Everything built inside `fn` lands in one tinted block. */
  controls(fn) { const box = el('div', { class: 'controls' }); this.add(box); this.stack.push(box); fn(); this.stack.pop(); return box }

  slider({ label, min, max, step = 1, value, format = (v) => v, onInput }) {
    const input = el('input', { type: 'range', min, max, step, value, 'aria-label': label }), out = el('output', {}, format(+value))
    const paint = () => { const v = +input.value; out.textContent = format(v); input.setAttribute('aria-valuetext', format(v)); input.style.setProperty('--fill', `${(v - min) / (max - min) * 100}%`) }
    input.addEventListener('input', () => { paint(); onInput?.(+input.value) })
    paint()
    this.add(el('label', { class: 'slider' }, el('span', {}, label), out, input))
    return { get value() { return +input.value }, set value(v) { input.value = v; paint() }, input }
  }

  choice({ label, options, value, onChange }) {
    const buttons = options.map((o) => el('button', { type: 'button', role: 'radio', 'aria-checked': o.value === value, tabindex: o.value === value ? 0 : -1 }, o.label))
    const pick = (i, tell = true) => {
      buttons.forEach((b, j) => { b.setAttribute('aria-checked', j === i); b.tabIndex = j === i ? 0 : -1 })
      api.current = options[i].value
      if (tell) onChange?.(options[i].value)
    }
    buttons.forEach((b, i) => {
      b.addEventListener('click', () => pick(i))
      b.addEventListener('keydown', (ev) => {
        const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[ev.key]
        if (!d) return
        ev.preventDefault(); ev.stopPropagation()
        const j = (i + d + buttons.length) % buttons.length; pick(j); buttons[j].focus()
      })
    })
    this.add(el('fieldset', { class: 'choice' }, el('legend', {}, label), el('div', { class: 'options', role: 'radiogroup', 'aria-label': label }, buttons)))
    const api = { current: value, set: (v) => pick(options.findIndex((o) => o.value === v), false) }
    return api
  }

  toggle({ label, value = false, onChange }) {
    const input = el('input', { type: 'checkbox', role: 'switch' })
    input.checked = value
    input.addEventListener('change', () => onChange?.(input.checked))
    this.add(el('label', { class: 'switch' }, el('span', {}, label), input))
    return { get value() { return input.checked }, set value(v) { input.checked = v } }
  }

  buttons(list) {
    const nodes = list.map((b) => el('button', { type: 'button', class: `button ${b.kind || ''}`, onclick: b.onClick }, b.label))
    this.add(el('div', { class: 'buttons' }, nodes))
    return nodes
  }

  readouts(items) {
    const cells = {}
    this.add(el('dl', { class: 'readouts' }, items.map(([key, label]) => { cells[key] = el('dd', {}, '–'); return el('div', {}, el('dt', {}, label), cells[key]) })))
    return (key, text, tone = '') => { const c = cells[key]; if (c.textContent !== text) c.textContent = text; if (c.className !== tone) c.className = tone }
  }

  verdict() {
    const node = this.add(el('div', { class: 'verdict', role: 'status' }))
    return (text, tone = '') => { if (node.textContent !== text) node.textContent = text; node.className = `verdict ${tone}`; node.hidden = !text }
  }

  table(head, numeric = []) {
    const body = el('tbody')
    this.add(el('div', { class: 'table-wrap' }, el('table', {}, el('thead', {}, el('tr', {}, head.map((h, i) => el('th', { class: numeric.includes(i) ? 'num' : '', scope: 'col' }, h)))), body)))
    /** rows: arrays of strings, or { cells, color, on } */
    return (rows) => body.replaceChildren(...rows.map((r) => {
      const cells = r.cells || r
      return el('tr', { class: r.on ? 'on' : '' }, cells.map((c, i) => el('td', { class: numeric.includes(i) ? 'num' : '' }, i === 0 && r.color ? el('i', { class: 'key', style: `background:${r.color}` }) : null, c)))
    }))
  }

  chart(options) { const c = new Chart(this.at, options); this.charts.push(c); return c }

  rules(items) { this.heading('In practice'); return this.add(el('ul', { class: 'rules' }, items.map((html) => el('li', { html })))) }

  code(title, source, file) {
    const html = source.trim().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/(\/\/.*)$/gm, '<span class="c">$1</span>')
    return this.add(el('details', { class: 'code' }, el('summary', {}, title), el('pre', { html, tabindex: 0 }), el('a', { href: SOURCE + file, target: '_blank', rel: 'noopener' }, `Full source: ${file}`)))
  }
}

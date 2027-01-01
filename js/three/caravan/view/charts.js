// Two canvas charts: a general line or scatter chart, and the vertical profile under the 3D view.
import { FT, clamp } from '../sim/aircraft.js'

const INK = '#1a2940', INK2 = '#4a586c', GRID = '#dfe6eb', AXIS = '#a9b7c3', RED = '#c4302b', MAGENTA = '#b4236e'
const FONT = '12px "B612", system-ui, sans-serif'

function fit(canvas, width, height) {
  const r = Math.min(window.devicePixelRatio || 1, 2)
  if (canvas.width !== Math.round(width * r) || canvas.height !== Math.round(height * r)) { canvas.width = Math.round(width * r); canvas.height = Math.round(height * r) }
  const g = canvas.getContext('2d')
  g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, width, height); g.font = FONT; g.lineJoin = g.lineCap = 'round'
  return g
}
export function ticks(lo, hi, count = 4) {
  const span = hi - lo || 1, raw = span / count, mag = 10 ** Math.floor(Math.log10(raw)), k = raw / mag
  const step = (k < 1.5 ? 1 : k < 3.5 ? 2 : k < 7.5 ? 5 : 10) * mag, out = []
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-6; v += step) out.push(Math.abs(v) < step * 1e-6 ? 0 : v)
  return out
}
const plain = (v) => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en-US') : String(+v.toFixed(2))).replace('-', '−')

export class Chart {
  /** options: { title, x, y, height, series: [{ name, color, dots, dashed, width }], format, xFormat } */
  constructor(host, options) {
    this.o = { height: 170, ...options }
    this.figure = document.createElement('figure'); this.figure.className = 'chart'
    const cap = document.createElement('figcaption'); cap.textContent = options.title; this.figure.append(cap)
    this.legend = document.createElement('div'); this.legend.className = 'legend'
    if (options.series.length > 1) {
      this.legend.append(...options.series.filter((s) => s.name).map((s) => { const n = document.createElement('span'), i = document.createElement('i'); i.style.background = s.color; if (s.dots) i.className = 'dot'; else if (s.dashed) { i.className = 'dash'; i.style.background = `repeating-linear-gradient(90deg, ${s.color} 0 5px, transparent 5px 8px)` } n.append(i, s.name); return n }))
      this.figure.append(this.legend)
    }
    this.plot = document.createElement('div'); this.plot.className = 'plot'; this.canvas = document.createElement('canvas'); this.canvas.style.height = `${this.o.height}px`
    this.canvas.setAttribute('role', 'img'); this.canvas.setAttribute('aria-label', options.title)
    this.tip = document.createElement('div'); this.tip.className = 'tip'; this.tip.hidden = true
    this.plot.append(this.canvas, this.tip); this.figure.append(this.plot); host.append(this.figure)
    this.data = options.series.map(() => []); this.view = {}
    this.canvas.addEventListener('pointermove', (ev) => { const r = this.canvas.getBoundingClientRect(); this.hover = [ev.clientX - r.left, ev.clientY - r.top]; this.draw() })
    this.canvas.addEventListener('pointerleave', () => { this.hover = null; this.tip.hidden = true; this.draw() })
    this.observer = new ResizeObserver(() => this.draw()); this.observer.observe(this.plot)
    document.fonts?.ready.then(() => this.draw())
  }
  dispose() { this.observer.disconnect() }

  /** data: one array of [x, y] per series. view: { x: [lo, hi], y: [lo, hi], refs: [{ y | x, label, color }], shade: [{ x0, x1, label }] } */
  set(data, view = {}) { this.data = data; this.view = view; this.draw() }

  draw() {
    const W = this.plot.clientWidth, H = this.o.height
    if (!W) return
    const g = fit(this.canvas, W, H), { refs = [], shade = [] } = this.view, all = this.data.flat()
    let [x0, x1] = this.view.x || [Math.min(...all.map((p) => p[0])), Math.max(...all.map((p) => p[0]))]
    let [y0, y1] = this.view.y || [Math.min(...all.map((p) => p[1])), Math.max(...all.map((p) => p[1]))]
    if (![x0, x1, y0, y1].every(Number.isFinite)) { x0 = 0; x1 = 1; y0 = 0; y1 = 1 }
    if (x1 - x0 < 1e-9) x1 = x0 + 1
    if (y1 - y0 < 1e-9) { y0 -= 1; y1 += 1 }
    const yt = ticks(y0, y1, this.o.yTicks || 4), fy = this.o.format || plain, fx = this.o.xFormat || plain
    const left = Math.max(...yt.map((v) => g.measureText(fy(v)).width), 14) + 12, right = 12, top = 24, bottom = 34
    const X = (x) => left + (x - x0) / (x1 - x0) * (W - left - right), Y = (y) => H - bottom - (y - y0) / (y1 - y0) * (H - top - bottom)
    g.textBaseline = 'middle'
    for (const s of shade) { g.fillStyle = s.color || 'rgba(196,48,43,.09)'; const a = X(clamp(s.x0 ?? x0, x0, x1)), b = X(clamp(s.x1 ?? x1, x0, x1)); g.fillRect(a, top, b - a, H - top - bottom); if (s.label && b - a > 30) { g.fillStyle = s.ink || RED; g.textAlign = 'left'; g.fillText(s.label, a + 5, top + 9) } }
    g.lineWidth = 1; g.strokeStyle = GRID; g.fillStyle = INK2; g.textAlign = 'right'
    for (const v of yt) { const y = Math.round(Y(v)) + 0.5; g.beginPath(); g.moveTo(left, y); g.lineTo(W - right, y); g.stroke(); g.fillText(fy(v), left - 7, y) }
    g.strokeStyle = AXIS; g.beginPath(); g.moveTo(left, H - bottom + 0.5); g.lineTo(W - right, H - bottom + 0.5); g.stroke()
    g.textAlign = 'center'
    for (const v of ticks(x0, x1, Math.max(3, Math.min(6, W / 75)))) g.fillText(fx(v), clamp(X(v), left, W - right - 8), H - bottom + 11)
    g.textAlign = 'right'; if (this.o.x) g.fillText(this.o.x, W - right, H - 6)
    g.textAlign = 'left'; if (this.o.y) g.fillText(this.o.y, 0, 7)

    g.save(); g.beginPath(); g.rect(left - 1, top - 4, W - left - right + 6, H - top - bottom + 8); g.clip()
    for (const r of refs) {
      g.strokeStyle = r.color || INK2; g.lineWidth = 1.5; g.setLineDash([6, 4]); g.beginPath()
      if (r.y !== undefined) { g.moveTo(left, Y(r.y)); g.lineTo(W - right, Y(r.y)) } else { g.moveTo(X(r.x), top); g.lineTo(X(r.x), H - bottom) }
      g.stroke(); g.setLineDash([])
    }
    this.data.forEach((points, i) => {
      const s = this.o.series[i]
      if (!s || !points.length) return
      g.strokeStyle = g.fillStyle = s.color
      if (s.dots) { for (const p of points) { g.beginPath(); g.arc(X(p[0]), Y(p[1]), s.size || 4.5, 0, 7); g.fillStyle = p[2] || s.color; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.stroke() } return }
      g.lineWidth = s.width || 2; if (s.dashed) g.setLineDash([5, 4])
      g.beginPath(); let pen = false
      for (const p of points) { if (!Number.isFinite(p[1])) { pen = false; continue } if (pen) g.lineTo(X(p[0]), Y(p[1])); else g.moveTo(X(p[0]), Y(p[1])); pen = true }
      g.stroke(); g.setLineDash([])
    })
    g.restore()
    // Reference labels go on last, over a white plate, so lines never strike through them
    for (const r of refs) if (r.label) {
      const w = g.measureText(r.label).width
      const y = r.y !== undefined ? clamp(Y(r.y) + (r.below ? 9 : -9), top - 6, H - bottom - 8) : top + 2, x = r.y !== undefined ? W - right - w - 2 : clamp(X(r.x) + 5, left, W - right - w)
      g.fillStyle = 'rgba(255,255,255,.82)'; g.fillRect(x - 3, y - 8, w + 6, 16); g.fillStyle = r.color === RED ? RED : INK2; g.textAlign = 'left'; g.fillText(r.label, x, y)
    }
    if (this.hover && !this.o.noHover) this.drawHover(g, { X, Y, x0, x1, left, right, top, bottom, W, H, fx, fy })
  }

  drawHover(g, { X, Y, x0, x1, left, right, top, bottom, W, H, fx, fy }) {
    const [mx, my] = this.hover, rows = []
    let x = x0 + (mx - left) / (W - left - right) * (x1 - x0)
    if (x < x0 || x > x1) { this.tip.hidden = true; return }
    this.data.forEach((points, i) => {
      const s = this.o.series[i]
      if (!s || !points.length) return
      let best = null, d = Infinity
      for (const p of points) { const q = s.dots ? Math.hypot(X(p[0]) - mx, Y(p[1]) - my) : Math.abs(p[0] - x); if (q < d) { d = q; best = p } }
      if (s.dots && d > 22) return
      if (!Number.isFinite(best[1])) return
      rows.push([s, best])
    })
    if (!rows.length) { this.tip.hidden = true; return }
    const px = X(rows[0][1][0])
    if (!rows[0][0].dots) { g.strokeStyle = INK2; g.lineWidth = 1; g.beginPath(); g.moveTo(px, top); g.lineTo(px, H - bottom); g.stroke() }
    for (const [s, p] of rows) { g.fillStyle = s.color; g.beginPath(); g.arc(X(p[0]), Y(p[1]), 4, 0, 7); g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke() }
    this.tip.replaceChildren(...[`${fx(rows[0][1][0])} ${this.o.x || ''}`, ...rows].map((r) => {
      const n = document.createElement('div')
      if (typeof r === 'string') { n.textContent = r; return n }
      const i = document.createElement('i'); i.style.background = r[0].color; n.append(i, `${r[0].name ? `${r[0].name} ` : ''}${fy(r[1][1])}`); return n
    }))
    this.tip.hidden = false
    const w = this.tip.offsetWidth; this.tip.style.left = `${px + 12 + w > W ? px - w - 12 : px + 12}px`; this.tip.style.top = `${top}px`
  }
}

const TINTS = [[0, '#bcd09e'], [460, '#d6dba8'], [800, '#ecd9a7'], [1250, '#d9b484'], [1800, '#b88962'], [2400, '#976b50']]

/** Height against distance, like the profile view on an approach plate. */
export class Profile {
  constructor(host) {
    this.host = host; this.canvas = document.createElement('canvas'); this.canvas.setAttribute('role', 'img'); this.canvas.setAttribute('aria-label', 'Vertical profile: terrain, planned altitude and flown altitude against distance')
    host.append(this.canvas)
    new ResizeObserver(() => this.draw()).observe(host)
    document.fonts?.ready.then(() => this.draw())
    this.clear()
  }
  /** ground: [{ s, ground, floor, plan }], flown: [[s, h]], at: [s, h], marks: [{ s, label }], title */
  clear() { this.state = { ground: null }; this.host.parentElement?.classList.add('no-profile') }
  set(patch) { Object.assign(this.state, patch); this.host.parentElement?.classList.remove('no-profile'); this.draw() }

  draw() {
    const W = this.host.clientWidth, H = this.host.clientHeight
    if (!W || !H) return
    const g = fit(this.canvas, W, H), { ground, flown = [], at, marks = [], top: ceiling, floor = true, planned = true } = this.state
    if (!ground) return
    const small = H < 130, left = 62, right = 18, top = small ? 10 : 26, bottom = small ? 16 : 34, L = ground[ground.length - 1].s
    const hi = ceiling || Math.max(1500, ...ground.map((p) => Math.max(p.plan || 0, Math.min(p.ground, 3200)))) * 1.12
    const X = (s) => left + clamp(s / L, 0, 1.02) * (W - left - right), Y = (h) => H - bottom - clamp(h, 0, hi) / hi * (H - top - bottom)
    g.textBaseline = 'middle'
    // Altitude scale in feet
    g.textAlign = 'right'; g.lineWidth = 1
    for (const ft of ticks(0, hi / FT, small ? 2 : 3)) { const y = Math.round(Y(ft * FT)) + 0.5; g.strokeStyle = GRID; g.beginPath(); g.moveTo(left, y); g.lineTo(W - right, y); g.stroke(); g.fillStyle = INK2; g.fillText(ft.toLocaleString('en-US'), left - 8, y) }
    if (!small) { g.textAlign = 'left'; g.fillStyle = INK2; g.fillText('Altitude, ft', 10, 11) }
    // Terrain silhouette in the same elevation tints as the map
    const shape = new Path2D(); shape.moveTo(X(0), H - bottom)
    for (const p of ground) shape.lineTo(X(p.s), Y(p.ground))
    shape.lineTo(X(L), H - bottom); shape.closePath()
    g.save(); g.clip(shape)
    TINTS.forEach(([h, c], i) => { const y = Y(h), up = i + 1 < TINTS.length ? Y(TINTS[i + 1][0]) : 0; g.fillStyle = c; g.fillRect(left, up, W - left - right, y - up + 1) })
    g.restore()
    g.strokeStyle = '#7d5a40'; g.lineWidth = 1; g.beginPath(); ground.forEach((p, i) => (i ? g.lineTo(X(p.s), Y(p.ground)) : g.moveTo(X(p.s), Y(p.ground)))); g.stroke()
    const line = (pts, color, width, dash = []) => { if (pts.length < 2) return; g.strokeStyle = color; g.lineWidth = width; g.setLineDash(dash); g.beginPath(); pts.forEach(([s, h], i) => (i ? g.lineTo(X(s), Y(h)) : g.moveTo(X(s), Y(h)))); g.stroke(); g.setLineDash([]) }
    if (floor && ground[0].floor !== null) line(ground.filter((p) => p.floor < hi).map((p) => [p.s, p.floor]), RED, 1.3, [5, 4])
    if (planned) line(ground.map((p) => [p.s, p.plan]), MAGENTA, 2.5)
    line(flown, INK, 2)
    // Phase boundaries along the bottom
    g.textAlign = 'center'; g.fillStyle = INK2
    let lastX = -100
    if (!small) for (const m of marks) {
      const x = X(m.s), w = g.measureText(m.label).width
      g.strokeStyle = AXIS; g.lineWidth = 1; g.beginPath(); g.moveTo(x, H - bottom); g.lineTo(x, H - bottom + 6); g.stroke()
      const c = clamp(x, left + w / 2, W - right - w / 2)
      if (c - w / 2 > lastX + 10) { g.fillText(m.label, c, H - bottom + 16); lastX = c + w / 2 }
    }
    if (!small) {
      // Key, right-aligned above the plot
      const items = [planned && ['Planned', MAGENTA], flown.length > 1 && ['Flown', INK], floor && ground[0].floor !== null && ['Lowest safe altitude', RED]].filter(Boolean)
      let x = W - right
      g.textAlign = 'right'
      for (const [name, color] of items.reverse()) { g.fillStyle = INK2; g.fillText(name, x, 11); x -= g.measureText(name).width + 6; g.strokeStyle = color; g.lineWidth = 2.5; g.beginPath(); g.moveTo(x - 16, 11); g.lineTo(x, 11); g.stroke(); x -= 30 }
    }
    if (at) { const x = X(at[0]), y = Y(at[1]); g.fillStyle = INK; g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.moveTo(x + 9, y); g.lineTo(x - 7, y - 6); g.lineTo(x - 4, y); g.lineTo(x - 7, y + 6); g.closePath(); g.stroke(); g.fill() }
  }
}

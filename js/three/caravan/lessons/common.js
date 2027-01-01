// Pieces several chapters share: formatting, comparison colours, and a player for recorded flights.
import * as THREE from 'three'
import { DEG, FT, KT, FPM } from '../sim/aircraft.js'
import { buildAirplane } from '../view/airplane.js'
import { COLORS, dispose } from '../view/stage.js'
import { Line } from '../view/overlays.js'
import { el } from '../view/ui.js'
import { at } from './rig.js'

export { DEG, FT, KT, FPM }
export const NM = 1852
export const minus = (s) => String(s).replace('-', '−')
export const ft = (m) => `${minus(Math.round(m / FT).toLocaleString('en-US'))} ft`
export const km = (m, d = 1) => `${(m / 1000).toFixed(d)} km`
export const deg = (rad, d = 0) => `${minus((rad / DEG).toFixed(d))}°`
export const side = (rad) => { const d = Math.round(Math.abs(rad) / DEG); return d ? `${d}° ${rad > 0 ? 'right' : 'left'}` : 'level' }
export const compass = (deg) => `${String(Math.round(deg) % 360 || 360).padStart(3, '0')}°`

// Methods being compared. Three hues that survive colour blindness, then a dashed ink line.
export const COMPARE = [
  { color: '#1f63b5', hex: COLORS.blue }, { color: '#d9730d', hex: COLORS.orange },
  { color: '#0e8a6a', hex: COLORS.green }, { color: '#1a2940', hex: COLORS.ink, dashed: true },
]

/** Plays back recorded airplanes together, with a scrubber on the transport bar. */
export class Replay {
  constructor(ctx, { camera = { distance: 46, from: 24, pitch: 12 }, loop = true, speed = 1, trails = true, onTime = null, scale = 0.0021, map = null, centre = false } = {}) {
    Object.assign(this, { ctx, loop, speed, onTime, trails, scale, centre, time: 0, playing: true, tracks: [], planes: [], lines: [] })
    this.group = new THREE.Group(); ctx.group.add(this.group)
    this.subject = { position: new THREE.Vector3(), heading: 0 }
    this.views = { chase: camera, map }; this.view = 'chase'; this.first = true
    const b = (text, fn) => el('button', { type: 'button', onclick: fn }, text)
    this.button = b('Pause', () => this.play())
    this.scrub = el('input', { type: 'range', min: 0, max: 1000, value: 0, 'aria-label': 'Time', style: 'width:190px;margin:0 12px;accent-color:#1a2940' })
    this.clock = el('span', { style: 'padding:8px 12px 0 0;font-size:13px;font-variant-numeric:tabular-nums;min-width:58px' }, '0 s')
    this.scrub.addEventListener('input', () => { this.time = this.scrub.value / 1000 * this.length; this.playing = false; this.sync() })
    const speeds = [0.5, 1, 4].map((v) => { const n = b(`${v}×`, () => { this.speed = v; this.sync() }); n.v = v; return n })
    this.speeds = speeds
    ctx.transport.replaceChildren(el('div', { class: 'group', role: 'group', 'aria-label': 'Playback' }, this.button, this.scrub, this.clock), el('div', { class: 'group', role: 'group', 'aria-label': 'Speed' }, speeds))
    if (map) {
      this.viewButtons = [['Chase', 'chase'], ['Map', 'map']].map(([t, v]) => { const n = b(t, () => this.look(v)); n.v = v; return n })
      ctx.transport.append(el('div', { class: 'group', role: 'group', 'aria-label': 'Camera' }, this.viewButtons))
    }
    ctx.transport.hidden = false
    ctx.active = this
    ctx.every((dt) => this.update(dt)); ctx.onClose(() => dispose(this.group))
  }
  get length() { return this.tracks.length ? Math.max(...this.tracks.map((t) => t.frames[t.frames.length - 1].t)) : 1 }

  look(view, instant = false) {
    this.view = view
    if (view === 'map') { const m = this.views.map; this.ctx.stage.look(m.target, m.distance, m.from ?? 180, m.pitch ?? 60, instant) } else this.ctx.stage.follow(this.subject, this.views.chase, instant)
    this.sync()
  }
  play(on = !this.playing) { if (on && this.time >= this.length) this.time = 0; this.playing = on; this.sync() }
  sync() {
    this.button.textContent = this.playing ? 'Pause' : 'Play'
    for (const n of this.speeds) n.setAttribute('aria-pressed', n.v === this.speed)
    for (const n of this.viewButtons || []) n.setAttribute('aria-pressed', n.v === this.view)
  }

  /** tracks: [{ frames, color, name }] */
  set(tracks, { restart = false } = {}) {
    const same = tracks.length === this.tracks.length && tracks.every((t, i) => t.color === this.tracks[i].color && t.name === this.tracks[i].name)
    this.tracks = tracks
    if (!same) {
      for (const o of [...this.group.children]) dispose(o)
      this.planes = tracks.map((t) => { const p = buildAirplane({ tint: t.color ?? null }); if (t.name) { const tag = this.ctx.stage.label(t.name); tag.position.y = 6.5; p.add(tag) } this.group.add(p); return p })
      this.lines = tracks.map((t) => { const l = new Line(t.color ?? COLORS.ink, 3); this.group.add(l.object); return l })
    }
    if (this.trails) tracks.forEach((t, i) => this.lines[i].set(t.frames))
    if (restart) { this.time = 0; this.playing = true }
    this.update(0)
    if (this.first) { this.first = false; this.look(this.view, true) }
    this.sync()
  }

  update(dt) {
    if (!this.tracks.length) return
    if (this.playing) {
      this.time += dt * this.speed
      if (this.time > this.length) { if (this.loop) this.time = 0; else { this.time = this.length; this.playing = false; this.sync() } }
    }
    this.tracks.forEach((t, i) => {
      const f = at(t.frames, this.time), p = this.planes[i], d = this.ctx.stage.camera.position.distanceTo(p.position)
      p.pose(f, Math.max(1, d * this.scale - 0.6)); p.animate(f, this.playing ? dt * this.speed : 0)
      if (i === 0) { if (!this.centre) this.subject.position.copy(p.position); this.subject.heading = this.steady ?? f.psi; this.ctx.stage.aimSun(p.position, 600, p.scale.x) }
    })
    if (this.centre) { const c = this.subject.position.set(0, 0, 0); for (const p of this.planes) c.addScaledVector(p.position, 1 / this.planes.length) }
    this.scrub.value = this.time / this.length * 1000; this.clock.textContent = `${this.time.toFixed(0)} s`
    this.onTime?.(this.time)
  }
}

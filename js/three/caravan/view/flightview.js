// Shows one Flight: the airplane, its route and trail, whatever it is avoiding, and the instruments.
import * as THREE from 'three'
import { Flight, PHASES, PHASE_ORDER } from '../mission.js'
import { DT } from '../sim/dynamics.js'
import { DEG, FT, KT, FPM, wrap2Pi } from '../sim/aircraft.js'
import { groundUnder } from '../plan/trajectory.js'
import { PROTECTED } from '../plan/avoid.js'
import { footprint } from '../plan/glide.js'
import { buildAirplane } from './airplane.js'
import { COLORS, v3, dispose } from './stage.js'
import { Line, RouteView, Segments, StormView } from './overlays.js'
import { el } from './ui.js'

const VIEWS = {
  chase: { distance: 40, from: 24, pitch: 13 },
  side: { distance: 42, from: 88, pitch: 4 },
}
// Real time where hands are full, faster where a flight is mostly waiting
const PACE = { hold: 1, takeoff: 1, rotate: 1, departure: 1.5, climb: 10, cruise: 12, descent: 10, approach: 6, final: 3, flare: 1, rollout: 2, abort: 1, goaround: 3, glide: 5 }
const minus = (text) => text.replace('-', '−')

export class Instruments {
  constructor(host) {
    this.host = host; this.cells = {}
    const cell = (key, name, cls = '') => {
      const value = el('div', { class: 'value' }, '–'), target = el('div', { class: 'target' })
      const box = el('div', { class: cls }, el('div', { class: 'name' }, name), value, target)
      this.cells[key] = { box, value, target }
      return box
    }
    host.replaceChildren(
      cell('phase', 'Phase', 'phase'), cell('ias', 'Airspeed'), cell('alt', 'Altitude'), cell('vs', 'Climb rate'),
      cell('hdg', 'Heading', 'optional'), cell('bank', 'Bank', 'optional'), cell('power', 'Power', 'optional'), cell('flap', 'Flaps', 'optional'))
    host.hidden = false
  }
  put(key, value, unit = '', target = '', warn = false) {
    const c = this.cells[key], text = `${value}|${unit}`
    if (c.text !== text) { c.text = text; c.value.textContent = value; if (unit) c.value.append(el('small', {}, unit)) }
    if (c.target.textContent !== target) c.target.textContent = target
    c.box.classList.toggle('warn', warn)
  }
  show(f) {
    const { s, ap } = f, air = !s.onGround && !['hold', 'takeoff', 'rotate', 'flare', 'rollout', 'abort', 'stopped', 'crashed'].includes(f.phase)
    this.put('phase', PHASES[f.phase], '', f.phase === 'hold' ? '' : `${Math.floor(s.t / 60)}:${String(Math.floor(s.t % 60)).padStart(2, '0')} elapsed`, f.phase === 'crashed')
    this.put('ias', (s.ias * Math.max(0, Math.cos(s.beta)) / KT).toFixed(0), 'kt', air ? `target ${f.targetKt}` : f.phase === 'takeoff' ? 'rotate 72' : '', s.stalled && !s.onGround)
    this.put('alt', (Math.round(s.h / FT / 10) * 10).toLocaleString('en-US'), 'ft', air && f.phase !== 'departure' && f.phase !== 'goaround' && f.phase !== 'glide' ? `target ${(Math.round(f.hRef / FT / 10) * 10).toLocaleString('en-US')}` : '')
    const vs = Math.round(s.vu / FPM / 10) * 10 || 0
    this.put('vs', minus(vs.toLocaleString('en-US')), 'fpm', air ? minus(`target ${(Math.round(ap.gammaCmd * s.tas / FPM / 10) * 10 || 0).toLocaleString('en-US')}`) : '')
    this.put('hdg', String(Math.round(s.psi / DEG) % 360 || 360).padStart(3, '0'), '°', `track ${String(Math.round(wrap2Pi(s.track) / DEG) % 360 || 360).padStart(3, '0')}`)
    const side = (x) => { const d = Math.round(Math.abs(x) / DEG); return d ? `${d}° ${x > 0 ? 'R' : 'L'}` : '0°' }
    this.put('bank', side(s.phi), '', air ? `target ${side(f.phiCmd ?? 0)}` : '')
    this.put('power', s.engineOn ? (s.power * 100).toFixed(0) : 'Off', s.engineOn ? '%' : '', s.engineOn && !f.done && f.phase !== 'hold' ? `target ${(ap.out.throttle * 100).toFixed(0)}` : '', !s.engineOn)
    this.put('flap', s.flap.toFixed(0), '°', f.done || f.phase === 'hold' ? '' : `target ${ap.out.flap}`)
  }
}

export class FlightView {
  /**
   * options: { flight: options for Flight, plan, prepare(flight), camera: chase|side|map, speed: auto|number,
   *   playing, onStep(flight), onReset(flight), bare: no transport or instruments }
   */
  constructor(ctx, options = {}) {
    this.ctx = ctx; this.o = { flight: {}, plan: null, camera: 'chase', speed: 'auto', playing: false, target: true, map: { distance: 47000, from: 180, pitch: 54 }, ...options }
    this.group = new THREE.Group(); ctx.group.add(this.group)
    this.airplane = buildAirplane(); this.route = new RouteView(COLORS.magenta, 4); this.trail = new Line(COLORS.ink, 3.2)
    this.reach = new Line(COLORS.green, 3.5); this.storms = new StormView(ctx.space, ctx.terrain)
    this.fanFree = new Segments(COLORS.ink, 1.6, 0.4); this.fanHit = new Segments(COLORS.red, 1.8, 0.55); this.fanPick = new Line(COLORS.magenta, 5)
    this.aim = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), new THREE.MeshBasicMaterial({ color: COLORS.magenta, fog: false })); this.aim.visible = false
    this.aimLine = new Line(COLORS.magenta, 1.6, { opacity: 0.75 })
    for (const o of [this.airplane, this.route.object, this.trail.object, this.reach.object, this.storms.object, this.fanFree.object, this.fanHit.object, this.fanPick.object, this.aim, this.aimLine.object]) this.group.add(o)
    this.subject = { position: new THREE.Vector3(), heading: 0 }
    this.clock = 0; this.speed = this.o.speed; this.playing = this.o.playing; this.rate = 1; this.camera = this.o.camera
    if (!this.o.bare) { this.instruments = new Instruments(ctx.instruments); this.buildTransport(ctx.transport) }
    this.restart()
    this.view(this.camera, true)
    this.ready = true // callbacks wait until the chapter holds a reference to this view
  }

  restart(changes = {}) {
    const { ctx } = this
    Object.assign(this.o.flight, changes)
    const plan = this.o.plan || (this.o.flight.plan || ctx.space.storms.length || this.o.flight.destination ? null : ctx.basePlan())
    this.flight = new Flight({ terrain: ctx.terrain, space: ctx.space, options: this.o.flight, plan })
    this.o.prepare?.(this.flight)
    ctx.airports.setWind(this.flight.wind)
    this.acc = 0; this.seen = this.flight.events.length; this.version = -1; this.reported = false; this.steps = 0
    this.setTraffic(null)
    ctx.hint('')
    if (this.ready) this.o.onReset?.(this.flight)
    this.pose(0); this.refresh(true)
    return this
  }

  get done() { return this.flight.done }

  play(on = !this.playing) {
    if (on && this.flight.done) this.restart()
    if (on && this.flight.phase === 'hold') this.flight.start()
    this.playing = on
    this.syncTransport()
  }

  stepOnce() { this.flight.step(); this.steps++; this.o.onStep?.(this.flight) }

  /** Fast-forward without drawing until a condition holds. */
  skip(until, limit = 1500) {
    if (this.flight.phase === 'hold') this.flight.start()
    const end = this.flight.s.t + limit
    while (!this.flight.done && this.flight.s.t < end && !until(this.flight)) this.stepOnce()
    this.pose(0); this.refresh(true)
  }
  nextPhase() { const now = this.flight.phase; this.skip((f) => f.phase !== now && f.phase !== 'hold'); this.playing = !this.flight.done; this.syncTransport() }

  view(name, instant = false) {
    this.camera = name
    const { stage } = this.ctx
    if (name === 'map') { const m = this.o.map; stage.look(m.target || v3(0, -1200, 400), m.distance, m.from, m.pitch, instant) } else stage.follow(this.subject, VIEWS[name], instant)
    this.syncTransport()
  }

  buildTransport(host) {
    const group = (label, items) => el('div', { class: 'group', role: 'group', 'aria-label': label }, items)
    const b = (text, fn, attrs = {}) => el('button', { type: 'button', onclick: fn, ...attrs }, text)
    this.playButton = b('Play', () => this.play())
    this.speedButtons = [['Auto speed', 'auto'], ['1×', 1], ['4×', 4], ['16×', 16]].map(([t, v]) => { const n = b(t, () => { this.speed = v; this.syncTransport() }); n.value = v; return n })
    this.viewButtons = [['Chase', 'chase'], ['Side', 'side'], ['Map', 'map']].map(([t, v]) => { const n = b(t, () => this.view(v)); n.value = v; return n })
    host.replaceChildren(
      group('Playback', [this.playButton, b('Next phase', () => this.nextPhase()), b('Restart', () => { this.restart(); this.play(true) })]),
      group('Speed', this.speedButtons), group('Camera', this.viewButtons))
    host.hidden = false
  }
  syncTransport() {
    if (!this.playButton) return
    this.playButton.textContent = this.flight?.done ? 'Fly again' : this.playing ? 'Pause' : this.flight?.phase === 'hold' ? 'Take off' : 'Play'
    for (const n of this.speedButtons) n.setAttribute('aria-pressed', n.value === String(this.speed))
    for (const n of this.viewButtons) n.setAttribute('aria-pressed', n.value === this.camera)
  }

  pace() {
    if (this.speed !== 'auto') return this.speed
    const f = this.flight
    if (f.traffic && !f.trafficPassed) return 3
    if (f.phase === 'final' && f.s.agl < 120) return 1
    if (f.phase === 'glide' && f.s.agl < 150) return 1.5
    if (f.phase === 'climb' && f.phaseTime < 4) return 2
    return PACE[f.phase] || 1
  }

  update(dt) {
    const f = this.flight
    if (this.playing && !f.done) {
      const goal = this.pace()
      this.rate = this.speed === 'auto' ? this.rate + (goal - this.rate) * Math.min(1, dt * 1.6) : goal
      this.acc += dt * this.rate
      const budget = performance.now() + 24
      while (this.acc >= DT && !f.done) { this.stepOnce(); this.acc -= DT; if ((this.steps & 63) === 0 && performance.now() > budget) { this.acc = 0; break } }
    }
    this.pose(this.playing && !f.done ? this.acc : 0, this.playing ? dt * this.rate : 0)
    this.clock += dt
    if (this.clock > 0.1) { this.refresh(false); this.clock = 0 }
    if (f.done && !this.reported) { this.reported = true; this.playing = false; this.syncTransport(); this.o.onDone?.(f) }
  }

  /** Place everything that moves every frame. */
  pose(lead, dt = 0) {
    const f = this.flight, { s } = f, { stage, airports } = this.ctx
    const at = { ...s, n: s.n + s.vn * lead, e: s.e + s.ve * lead, h: s.h + s.vu * lead }
    v3(at.n, at.e, at.h, this.subject.position); this.subject.heading = s.psi
    const scale = this.scale = Math.max(1, stage.camera.position.distanceTo(this.subject.position) * 0.0021 - 0.6)
    this.airplane.pose(at, scale); this.airplane.animate(s, dt, f.ap.out.steer)
    stage.aimSun(this.subject.position, s.agl, scale)
    airports.updateLights(stage.camera, s)
    const g = f.guidance, showAim = this.o.target && g.target && !s.onGround && !f.done && f.phase !== 'flare'
    this.aim.visible = this.aimLine.object.visible = !!showAim
    if (showAim) {
      const h = ['descent', 'approach', 'final'].includes(f.phase) ? g.target.h : s.h
      v3(g.target.n, g.target.e, h, this.aim.position); this.aim.scale.setScalar(Math.max(3, 2.2 * scale * 1.6))
      this.aimLine.set([at, { n: g.target.n, e: g.target.e, h }])
    }
    if (this.other && f.traffic) {
      const x = f.traffic, psi = Math.atan2(x.ve, x.vn), k = Math.max(1, stage.camera.position.distanceTo(this.other.position) * 0.0021 - 0.6)
      this.other.pose({ n: x.n + x.vn * lead, e: x.e + x.ve * lead, h: x.h, q: [Math.cos(psi / 2), 0, 0, Math.sin(psi / 2)] }, k)
      this.other.animate({ da: 0, de: 0, dr: 0, flap: 0, engineOn: true, power: 0.6, tas: 62, gs: 0, t: s.t, wheelsDown: 0 }, dt)
      this.zone.position.copy(this.other.position)
    }
  }

  setTraffic(on) {
    if (!on) { if (this.other) { dispose(this.zone); this.other.removeFromParent(); this.course.object.removeFromParent(); this.other = null } return }
    if (this.other) return
    this.other = buildAirplane({ tint: COLORS.red })
    this.zone = new THREE.Mesh(new THREE.CylinderGeometry(PROTECTED.lateral, PROTECTED.lateral, PROTECTED.vertical * 2, 64, 1), new THREE.MeshBasicMaterial({ color: COLORS.red, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide }))
    this.course = new Line(COLORS.red, 2.5, { dashed: true })
    this.group.add(this.other, this.zone, this.course.object)
  }

  /** Slower drawing: instruments, trail, profile, messages. Ten times a second. */
  refresh(all) {
    const f = this.flight, { ctx } = this, { s } = f
    this.instruments?.show(f)
    this.storms.update()
    // Close to the airplane the curtain is just a pink wall; it earns its place on the map
    this.route.curtain.object.visible = this.camera === 'map'
    if (f.planVersion !== this.version) {
      this.version = f.planVersion
      this.route.set(f.plan.path, ctx.terrain)
      this.ground = groundUnder(f.plan.path, ctx.terrain, f.glide ? null : ctx.space, f.plan.marks, f.plan.margin)
      const m = f.plan.marks
      this.marks = f.glide ? [{ s: 0, label: 'Glide' }, { s: m.threshold, label: 'Threshold' }]
        : [m.departure > 100 && { s: 0, label: 'Takeoff' }, { s: m.departure, label: 'Climb' }, m.topOfDescent - m.topOfClimb > 800 && { s: m.topOfClimb, label: 'Cruise' }, { s: m.topOfDescent, label: 'Descent' }, { s: m.fix, label: 'Final' }, { s: m.threshold, label: 'Land' }].filter(Boolean)
    }
    const trail = f.log.map((r) => ({ n: r.n, e: r.e, h: r.h })); trail.push({ n: s.n, e: s.e, h: s.h })
    this.trail.set(trail)
    if (ctx.profile && !this.o.noProfile) ctx.profile.set({
      ground: this.ground, marks: this.marks, at: [f.guidance.s ?? 0, s.h],
      flown: [...f.log.filter((r) => r.version === f.planVersion).map((r) => [r.s, r.h]), [f.guidance.s ?? 0, s.h]],
    })
    if (f.traffic) {
      this.setTraffic(true)
      const x = f.traffic
      this.course.set([x, { n: x.n + x.vn * 70, e: x.e + x.ve * 70, h: x.h }])
      if (f.avoidance) f.wasAvoiding = true
      if (f.wasAvoiding && !f.avoidance) f.trafficPassed = true
    }
    const a = f.avoidance
    this.fanFree.object.visible = this.fanHit.object.visible = this.fanPick.object.visible = false
    if (a && !f.done) {
      const pairs = (list) => list.flatMap((q) => q.pts.slice(1).flatMap((p, i) => [q.pts[i], p]))
      this.fanFree.set(pairs(a.options.filter((q) => !q.conflict && !q.blocked))); this.fanHit.set(pairs(a.options.filter((q) => q.conflict || q.blocked)))
      this.fanPick.set(a.options.find((q) => q.bank === a.bank && q.climb === a.climb).pts)
    }
    this.reach.object.visible = false
    if (f.glide && !s.onGround && !f.done) { const ring = footprint(f.nav, ctx.terrain, f.estimator.w).map((p) => ({ ...p, h: ctx.terrain.height(p.n, p.e) + 25 })); this.reach.set([...ring, ring[0]]) }
    while (this.seen < f.events.length) { const ev = f.events[this.seen++]; if (ev.tone && !all) ctx.hint(ev.text, ev.tone, 5) }
    if (all) this.seen = f.events.length
    this.syncTransport()
    if (this.ready) this.o.onRefresh?.(f)
  }

  dispose() { this.setTraffic(null); dispose(this.group) }
}

export { PHASES, PHASE_ORDER }

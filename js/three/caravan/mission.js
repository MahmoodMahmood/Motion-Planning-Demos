// One complete flight. This file is the flight software's top level: it decides which phase the
// airplane is in, and gives each layer below its orders.
//
//   navigation 120 Hz  ->  guidance 20 Hz  ->  attitude and energy control 60 Hz  ->  airframe 120 Hz
import { KT, DEG, FT, SPEEDS, clamp, iasToTas, stallSpeed, wrapPi, loadFactor } from './sim/aircraft.js'
import { createState, step, DT, GEAR_HEIGHT } from './sim/dynamics.js'
import { AIRPORTS, Wind, runwayPoint } from './sim/world.js'
import { Sensors } from './nav/sensors.js'
import { Estimator } from './nav/estimator.js'
import { createGuidance, guide } from './control/guidance.js'
import { createAutopilot, attitude, totalEnergy, separateLoops, bankLimit, GAINS, LIMITS } from './control/autopilot.js'
import { planFlight, planRoute, AIM_POINT, GLIDESLOPE } from './plan/trajectory.js'
import { sample, project } from './plan/path.js'
import { closestApproach, rollouts, separation } from './plan/avoid.js'
import { landingOptions, plan as glidePlan } from './plan/glide.js'

export const PHASES = {
  hold: 'Holding short', takeoff: 'Takeoff roll', rotate: 'Rotate', departure: 'Initial climb', climb: 'Climb',
  cruise: 'Cruise', descent: 'Descent', approach: 'Approach', final: 'Final', flare: 'Flare', rollout: 'Rollout',
  stopped: 'Stopped', goaround: 'Go-around', abort: 'Rejected takeoff', glide: 'Glide', crashed: 'Impact',
}
export const PHASE_ORDER = ['takeoff', 'rotate', 'departure', 'climb', 'cruise', 'descent', 'approach', 'final', 'flare', 'rollout', 'stopped']

export const DEFAULT_OPTIONS = {
  law: 'l1', responseTime: 6, energy: 'total', navigation: 'fused', // or 'truth'
  gates: true, // stabilised-approach checks
  replan: true, avoid: true,
  from: 130 * DEG, wind: 10 * KT, gust: 0.8, seed: 5, plan: {},
}

export class Flight {
  constructor({ terrain, space, options = {}, plan = null }) {
    this.terrain = terrain; this.space = space
    this.options = { ...DEFAULT_OPTIONS, ...options }
    const o = this.options
    this.wind = new Wind({ from: o.from, speed: o.wind, gust: o.gust, seed: o.seed })
    this.env = { wind: [0, 0, 0], ground: (n, e) => terrain.height(n, e) }
    this.destination = o.destination || AIRPORTS.loon
    this.setPlan(plan || planFlight(space, o.plan, { to: this.destination }))
    const p = runwayPoint(AIRPORTS.kestrel, 40)
    this.s = createState({ n: p.n, e: p.e, h: p.h + GEAR_HEIGHT, psi: p.psi, flap: 20 })
    this.begin('hold')
  }

  /** Start in the air, for example on the approach, instead of on the runway. */
  startAt(s, phase, { ias, flap = 0, power = 0.5, right = 0, up = 0 }) {
    const p = sample(this.plan.path, s), layer = this.wind.update(300, 60, 0)
    const tas = iasToTas(ias * KT, p.h)
    const track = p.psi, across = -layer[0] * Math.sin(track) + layer[1] * Math.cos(track)
    const psi = track - Math.asin(clamp(across / tas, -0.5, 0.5))
    this.s = createState({ n: p.n - right * Math.sin(p.psi), e: p.e + right * Math.cos(p.psi), h: p.h + up, psi, tas, gamma: p.slope * 0.95, theta: 0.03, power, flap, wind: [layer[0], layer[1]] })
    this.begin(phase)
    this.guidance.s = s
    return this
  }

  begin(phase) {
    const o = this.options
    this.sensors = new Sensors({ seed: o.seed * 7 + 1, scale: o.sensorScale ?? 1 })
    this.estimator = new Estimator(this.s, { wind: [this.wind.north, this.wind.east] })
    this.guidance = createGuidance(); this.guidance.s = 0
    this.ap = createAutopilot()
    this.phase = null; this.events = []; this.log = []; this.tick = 0
    this.vRef = null; this.bank = 0; this.theta = 0; this.traffic = null; this.avoidance = null; this.glide = null
    this.report = { maxCrossTrack: 0, sumXte2: 0, countXte: 0, minClearance: Infinity, minStallMargin: Infinity, maxBank: 0, navError: 0, touchdown: null, replans: 0, goArounds: 0 }
    this.runwayBlocked = false; this.nextCheck = 0; this.outcome = null
    this.cut = { navigation: false, guidance: false, control: false } // a lesson can freeze a layer to show what it does
    this.divert(this.destination)
    this.enter(phase)
    this.navigate(DT)
  }

  setPlan(plan) {
    if (!plan.path) { this.planFailed = plan.note; return false }
    this.plan = plan; this.planFailed = null; this.planVersion = (this.planVersion || 0) + 1
    // Every plan starts where the airplane is. Searching the whole path for the nearest point would
    // jump ahead whenever a later leg passes overhead.
    if (this.guidance) { this.guidance.s = 0; this.guidance.integral = 0 }
    return true
  }

  /** Choose the destination and tune its landing beams. */
  divert(airport) {
    this.destination = airport
    const aim = runwayPoint(airport, AIM_POINT)
    if (this.options.ils !== false) this.sensors.ils = { n: aim.n, e: aim.e, h: aim.h, psi: aim.psi }
  }

  enter(phase) {
    if (phase === this.phase) return
    this.phase = phase; this.phaseTime = 0
    this.events.push({ t: this.s?.t ?? 0, phase, text: PHASES[phase] })
  }
  note(text, tone = 'info') { this.events.push({ t: this.s.t, text, tone, phase: this.phase }) }

  start() { if (this.phase === 'hold') this.enter('takeoff') }
  get done() { return this.phase === 'stopped' || this.phase === 'crashed' }
  get airport() { return this.glide ? this.glide.airport : this.destination }

  navigate(dt) {
    const { s, sensors, estimator } = this
    this.imu = sensors.imu(s)
    estimator.predict(this.imu, dt)
    estimator.update(sensors.sample(s, dt))
    if (this.options.navigation === 'truth') {
      this.nav = { ...s, agl: s.agl }
    } else this.nav = estimator.solution(s)
  }

  step(dt = DT) {
    if (this.done) return
    const { s } = this
    this.env.wind = this.wind.update(s.agl, s.tas, dt)
    // A frozen layer keeps handing its last answer to the layer below
    if (!this.cut.navigation) this.navigate(dt)
    if (this.tick % 6 === 0 && !this.cut.guidance) this.manage(dt * 6)
    if (this.tick % 2 === 0 && !this.cut.control) this.control(dt * 2)
    step(s, this.ap.out, this.env, dt)
    if (this.traffic) { const x = this.traffic; x.n += x.vn * dt; x.e += x.ve * dt; x.h += x.vu * dt }
    if (this.traffic) { const x = this.traffic; x.separation = separation(x.n - s.n, x.e - s.e, x.h - s.h); x.closest = Math.min(x.closest, x.separation) }
    this.phaseTime += dt
    if (this.tick % 60 === 0) this.record()
    this.monitor()
    this.tick++
  }

  /** Fast-forward. Stops early when `until` returns true. */
  run(seconds, until = null) {
    const end = this.s.t + seconds
    while (this.s.t < end && !this.done && !(until && until(this))) this.step()
    return this
  }

  // ---- Phase logic and guidance, 20 Hz -------------------------------------------------------
  manage(dt) {
    const { nav, plan, phase, options: o } = this, { path, marks } = plan
    const height = nav.h - (phase === 'takeoff' || phase === 'rotate' || phase === 'departure' ? AIRPORTS.kestrel.elev : this.airport.elev)
    const g = this.guidance
    const ground = phase === 'takeoff' || phase === 'rollout' || phase === 'abort'
    const T = ground ? 1.6 : phase === 'final' || phase === 'flare' ? Math.min(o.responseTime, 5) : o.responseTime
    this.bank = guide(nav, path, g, { law: ground ? 'l1' : o.law, T, limit: bankLimit(nav, LIMITS.bank, phase === 'glide' ? 1.08 : 1.25), useHeading: o.useHeading }, dt)
    const s = g.s, here = g.p

    if (s > marks.departure && !this.glide && phase !== 'goaround') {
      const r = this.report
      if (phase !== 'final' && phase !== 'flare' && phase !== 'rollout' && !this.avoidance) {
        r.maxCrossTrack = Math.max(r.maxCrossTrack, Math.abs(g.xte)); r.sumXte2 += g.xte ** 2; r.countXte++
      }
    }

    // Look for trouble once a second
    if (this.s.t >= this.nextCheck && !this.nav.onGround) { this.nextCheck = this.s.t + 1; this.lookAhead() }

    switch (phase) {
      case 'takeoff':
        if (nav.ias >= SPEEDS.rotate * KT) this.enter('rotate')
        break
      case 'rotate':
        if (!nav.onGround && nav.h - AIRPORTS.kestrel.elev > 14) this.enter('departure')
        break
      case 'departure':
        if (height > 130) this.enter('climb')
        break
      case 'climb':
        if (s > marks.topOfDescent) this.enter('descent')
        else if (nav.h > this.cruiseAltitude() - 25) this.enter('cruise')
        break
      case 'cruise':
        // Start down a few seconds early so the pushover is gentle
        if (s > marks.topOfDescent - nav.gs * 4) this.enter('descent')
        break
      case 'descent':
        if (s > marks.fix - 4200) this.enter('approach')
        break
      case 'approach':
        if (s > marks.fix - 500) this.enter('final')
        break
      case 'final': {
        if (this.runwayBlocked && height < 220) { this.goAround('Runway not clear'); break }
        // Stabilised-approach gate: on speed, on path and on slope by 500 ft, or go around
        if (o.gates && !this.gatePassed && height < 500 * FT) {
          const why = this.unstable(here)
          if (why) { this.goAround(why); break }
          this.gatePassed = true
          this.note('Stable at 500 ft', 'good')
        }
        if (nav.agl < 7.5 + GEAR_HEIGHT && nav.agl > 0) this.enter('flare')
        break
      }
      case 'flare':
        if (nav.wheelsDown >= 2 || (nav.onGround && this.phaseTime > 6)) this.touchdown()
        break
      case 'rollout': case 'abort':
        if (nav.gs < 1.2) this.finish()
        break
      case 'goaround':
        if (height > 270) {
          this.gatePassed = false
          this.rejoin()
        }
        break
      case 'glide':
        this.manageGlide(dt)
        break
    }
  }

  cruiseAltitude() { return this.levelOff ?? this.plan.options?.cruise ?? this.plan.path.h[0] }

  unstable(here) {
    const { nav } = this, v = nav.ias / KT
    if (Math.abs(here.xte) > 22) return `${Math.abs(here.xte).toFixed(0)} m off the centreline at 500 ft`
    if (Math.abs(nav.h - GEAR_HEIGHT - here.h) > 22) return `${Math.abs(nav.h - here.h).toFixed(0)} m off the glideslope at 500 ft`
    if (v > SPEEDS.final + 14 || v < SPEEDS.final - 7) return `${v.toFixed(0)} kt at 500 ft, target ${SPEEDS.final}`
    if (Math.abs(nav.phi) > 14 * DEG) return 'Too much bank at 500 ft'
    return null
  }

  goAround(why) {
    this.report.goArounds++
    this.note(`Go around: ${why}`, 'warn')
    this.runwayBlocked = false
    this.enter('goaround')
  }

  /** After a go-around, plan a fresh approach from wherever the airplane is. */
  rejoin() {
    const { nav } = this
    this.levelOff = this.destination.elev + 440
    const plan = planRoute({
      space: this.space, to: this.destination,
      from: { n: nav.n, e: nav.e, h: nav.h, psi: nav.track }, options: { ...this.plan.options, cruise: this.levelOff },
    })
    if (this.setPlan(plan)) this.enter('climb')
  }

  touchdown() {
    const { s } = this, ap = this.airport, rev = this.glide?.reverse || false
    const p = runwayPoint(ap, 0, 0, rev), dn = s.n - p.n, de = s.e - p.e
    const along = dn * Math.cos(p.psi) + de * Math.sin(p.psi), right = -dn * Math.sin(p.psi) + de * Math.cos(p.psi)
    this.report.touchdown = { along, right, sink: this.lastSink, ias: s.ias / KT, crab: wrapPi(s.psi - p.psi) / DEG, onRunway: along > 0 && along < ap.length && Math.abs(right) < ap.width / 2 }
    this.note(`Touchdown ${along.toFixed(0)} m past the threshold at ${(this.lastSink / FT * 60).toFixed(0)} fpm`, 'good')
    this.enter('rollout')
  }

  finish() {
    if (this.phase === 'abort') this.outcome = 'Stopped on the runway after a rejected takeoff'
    else if (this.airport.surface === 'field') this.outcome = 'Forced landing in an open field'
    else this.outcome = this.report.touchdown?.onRunway ? `Landed at ${this.airport.name}` : 'Stopped off the runway'
    this.enter('stopped')
  }

  // ---- Contingencies --------------------------------------------------------------------------
  /** Distance to the first storm on the route ahead, or null. */
  conflictAhead(range = 14000) {
    const { path } = this.plan, s0 = this.guidance.s ?? 0
    for (let s = s0; s < Math.min(path.length, s0 + range); s += 150) {
      const p = sample(path, s)
      if (this.space.inStorm(p.n, p.e, -this.space.lateral * 0.5)) return s - s0
    }
    return null
  }

  lookAhead() {
    const { nav, options: o } = this
    const enroute = ['departure', 'climb', 'cruise', 'descent', 'approach'].includes(this.phase)
    if (enroute && o.replan && this.space.storms.length && this.s.t > (this.noReplanUntil || 0)) {
      const d = this.conflictAhead()
      if (d !== null) this.replan()
    }
    if (this.traffic && o.avoid && !this.glide) {
      const cpa = closestApproach(nav, this.traffic, 50), x = this.traffic
      const receding = (x.n - nav.n) * (x.vn - nav.vn) + (x.e - nav.e) * (x.ve - nav.ve) > 0
      // Would simply going back to the route be safe now?
      const q = this.guidance.p, home = { ...nav, vn: nav.gs * Math.cos(q.psi), ve: nav.gs * Math.sin(q.psi) }
      const release = this.avoidance && closestApproach(home, x, 50).distance > 1.5 && cpa.distance > 1.3
      if (!receding && !release && (cpa.distance < 1.25 || this.avoidance)) {
        const options = rollouts(nav, x, { path: this.plan.path, s: this.guidance.s, space: this.space, wind: this.estimator.w })
        if (!this.avoidance) this.note('Traffic conflict: flying an avoidance manoeuvre', 'warn')
        // Keep the current manoeuvre unless another is clearly better, so the airplane does not dither
        const same = this.avoidance && options.find((q) => q.bank === this.avoidance.bank && q.climb === this.avoidance.climb)
        const pick = same && same.cost < options[0].cost + 1.5 ? same : options[0]
        this.avoidance = { ...pick, options, h0: this.avoidance?.h0 ?? nav.h }
      } else if (this.avoidance) {
        this.avoidance = null
        this.note('Clear of traffic, rejoining the route', 'good')
        // Far from the route, the direct way back may cross high ground. Ask the planner instead.
        if (Math.abs(this.guidance.xte) > 400) this.replan('Rejoining by a new route')
      }
    }
  }

  replan(why = 'Route blocked: new route planned') {
    const { nav } = this
    // Plan from a point a few seconds ahead: the airplane keeps moving while the planner thinks
    const ahead = 5 * nav.gs
    const from = { n: nav.n + ahead * Math.cos(nav.track), e: nav.e + ahead * Math.sin(nav.track), h: nav.h, psi: nav.track }
    // Same altitude first. If the way is shut there, look for one higher up before giving up.
    const margin = this.space.marginAt(nav.n, nav.e, nav.h)
    let plan, climb = 0
    for (climb of [0, 1000, 2000]) {
      plan = planRoute({ space: this.space, to: this.destination, from, margin, prefix: [], options: { ...this.plan.options, cruise: this.plan.options.cruise + climb * FT } })
      if (plan.path) break
    }
    if (!plan.path) {
      // Still nothing. The next-best answer is another airport.
      for (const to of Object.values(AIRPORTS)) {
        if (to === this.destination) continue
        plan = planRoute({ space: this.space, to, from, margin, prefix: [], options: this.plan.options })
        if (!plan.path) continue
        why = `No way through to ${this.destination.name}: diverting to ${to.name}`
        this.divert(to)
        break
      }
    }
    if (!plan.path) {
      this.noReplanUntil = this.s.t + 30
      const text = 'No way around, and nowhere to divert to'
      if (!this.events.some((e) => e.text === text)) this.note(text, 'bad')
      return false
    }
    if (climb && plan.to === this.destination && !why.startsWith('No way')) why = `Route blocked: climbing ${climb.toLocaleString('en-US')} ft higher to get around`
    this.setPlan(plan)
    this.report.replans++
    this.note(why, why.startsWith('Rejoining') ? 'good' : 'warn')
    if (this.phase === 'descent' || this.phase === 'approach') {
      if (nav.h < plan.options.cruise - 60 && plan.marks.topOfDescent > 1500) this.enter('climb')
    } else if (this.phase === 'cruise') this.enter('climb')
    return true
  }

  failEngine() {
    if (this.done) return
    this.s.engineOn = false
    if (this.phase === 'hold') return
    if (this.phase === 'takeoff' || (this.phase === 'rotate' && this.nav.onGround)) { this.note('Engine failure: stop on the runway', 'warn'); this.enter('abort'); return }
    if (this.nav.onGround || this.phase === 'flare') return
    this.note('Engine failure', 'warn')
    this.levelOff = null; this.avoidance = null
    this.planGlide(true)
    this.enter('glide')
  }

  planGlide(choose = false) {
    const { nav } = this, wind = this.estimator.w
    const all = landingOptions(nav, this.terrain, wind)
    let pick = all[0]
    if (!choose && this.glide) {
      // Refine the runway or field already chosen
      const g = this.glide
      pick = g.airport.surface === 'field' ? glidePlan(nav, g.airport, false, this.terrain, wind, g.shortFinal) : all.find((o) => o.airport === g.airport && o.reverse === g.reverse) || pick
    }
    // Change your mind only if the chosen runway has become unreachable and another has not
    if (!choose && !pick.reachable && all[0].reachable) pick = all[0]
    const changed = !this.glide || this.glide.airport !== pick.airport || this.glide.reverse !== pick.reverse
    this.glide = { ...pick, options: all, flap: this.glide?.flap ?? (pick.ahead ? nav.flap : 0) }
    if (changed && pick.ahead) this.note('Too low to turn back: landing straight ahead', 'warn')
    else if (changed) this.note(pick.reachable ? `Gliding to ${pick.airport.name}` : `No runway in reach. Closest: ${pick.airport.name}`, pick.reachable ? 'good' : 'bad')
    this.setPlan({ path: pick.path, marks: pick.marks, options: this.plan.options, to: pick.airport })
    this.glidePlanned = this.s.t
  }

  manageGlide() {
    const { nav, glide, guidance } = this, { marks } = this.plan, s = guidance.s
    const toGo = marks.aim - s
    // Replan while there is still room to change the pattern; after that, fly it
    if (this.s.t - this.glidePlanned > 6 && toGo > 4200) { this.planGlide(); return }
    const high = nav.h - GEAR_HEIGHT - guidance.p.h
    if (s > marks.gate - 300) {
      // Flaps only ever go down: retracting them close to the ground trades lift for a sink
      const want = high > 45 ? 30 : high > 18 ? 20 : high > 0 ? 10 : 0
      glide.flap = Math.max(glide.flap, want)
    }
    if (nav.agl < (glide.ahead ? 13 : 9) + GEAR_HEIGHT && nav.agl > 0) { this.enter('flare') }
  }

  /** Put another airplane on a collision course, `seconds` away. */
  addTraffic(seconds = 45, angle = 100 * DEG) {
    const { path } = this.plan, g = this.guidance, { nav } = this
    const p = sample(path, (g.s ?? 0) + nav.gs * seconds), v = 62, psi = p.psi + angle
    const x = { vn: v * Math.cos(psi), ve: v * Math.sin(psi), vu: 0 }
    const h = this.phase === 'climb' ? nav.h + 2.5 * seconds : this.phase === 'descent' ? p.h : nav.h
    this.traffic = { ...x, n: p.n - x.vn * seconds, e: p.e - x.ve * seconds, h: Math.max(h, this.terrain.height(p.n, p.e) + 200), closest: Infinity }
    this.avoidance = null
  }

  // ---- Control, 60 Hz -------------------------------------------------------------------------
  control(dt) {
    const { nav, ap, phase, options: o, guidance: g, plan } = this, u = ap.out, { path } = plan
    const opts = { gains: o.gains || GAINS, scheduled: o.scheduled !== false, damping: o.damping !== false, align: null }
    u.brake = 0; u.steer = 0
    const p = g.p || project(path, nav.n, nav.e, g.s)

    if (phase === 'hold') { u.throttle = 0; u.brake = 1; u.flap = 20; u.de = u.da = u.dr = 0; return }

    if (phase === 'takeoff' || phase === 'abort' || phase === 'rollout') {
      // Nosewheel at low speed, rudder as it comes alive
      const psiRwy = p.psi, err = wrapPi(psiRwy - nav.psi) - clamp(g.xte * 0.012, -0.12, 0.12)
      const soft = 9 / Math.max(9, nav.gs)
      u.steer = clamp((1.4 * err - 0.5 * nav.r) * soft, -0.5, 0.5)
      attitude(ap, nav, { phi: 0, theta: nav.theta }, opts, dt)
      u.dr = clamp(1.8 * err - 1.2 * nav.r, -22 * DEG, 22 * DEG)
      // Hold the upwind wing down with aileron against a crosswind
      u.da = clamp(-1.6 * nav.phi - 0.5 * nav.p, -0.3, 0.3)
      if (phase === 'takeoff') { u.throttle = 1; u.flap = 20; u.de = 0.01; ap.iPitch = 0 } else {
        u.throttle = 0; ap.throttle = 0; u.flap = phase === 'rollout' ? 30 : 20
        u.de = clamp(-0.6 * (1 * DEG - nav.theta) + 0.5 * nav.qr, -0.12, 0.12)
        u.brake = this.phaseTime > 1.2 && nav.wheelsDown === 3 ? 0.65 : 0
      }
      this.theta = nav.theta; this.vRef = nav.tas
      return
    }

    const V = (kt) => iasToTas(kt * KT, nav.h)
    let phi = this.bank, theta, target = SPEEDS.climb, flap = 0, hRef = nav.h, ff = 0, minThrottle = 0.02
    const height = nav.h - AIRPORTS.kestrel.elev
    switch (phase) {
      case 'rotate':
        // Raise the nose at 3 degrees a second and keep the wings level
        this.theta = Math.min(9 * DEG, Math.max(this.theta, nav.theta - 1 * DEG) + 3 * DEG * dt)
        attitude(ap, nav, { phi: 0, theta: this.theta }, { ...opts, align: nav.onGround ? p.psi : null }, dt)
        u.throttle = ap.throttle = 1; u.flap = 20
        if (nav.onGround) u.steer = clamp(0.5 * wrapPi(p.psi - nav.psi), -0.1, 0.1)
        this.vRef = nav.tas
        return
      case 'departure': target = SPEEDS.initialClimb; hRef = nav.h + 400; flap = 20; phi = height > 45 ? clamp(phi, -15 * DEG, 15 * DEG) : 0; break
      case 'climb': target = SPEEDS.climb; hRef = this.cruiseAltitude(); flap = nav.ias > 95 * KT ? 0 : nav.ias > 88 * KT ? 10 : 20; break
      case 'cruise': target = SPEEDS.cruise; hRef = this.cruiseAltitude(); break
      case 'descent': target = SPEEDS.descent; hRef = p.h; ff = p.slope * nav.gs; break
      case 'approach': target = SPEEDS.approach; hRef = p.h; ff = p.slope * nav.gs; flap = nav.ias < 140 * KT ? 10 : 0; break
      case 'final': target = SPEEDS.final; hRef = p.h + GEAR_HEIGHT; ff = p.slope * nav.gs; flap = nav.ias < 105 * KT ? 30 : nav.ias < 130 * KT ? 20 : 10; break
      case 'goaround': target = SPEEDS.initialClimb; hRef = nav.h + 400; flap = nav.ias > 75 * KT ? 20 : 30; phi = clamp(phi, -10 * DEG, 10 * DEG); break
      case 'glide': {
        const s = g.s, short = s > plan.marks.gate
        target = this.glide.ahead ? SPEEDS.rotate : short ? SPEEDS.glide - 10 : SPEEDS.glide; hRef = nav.h; flap = this.glide.flap
        break
      }
      case 'flare': {
        // Exponential flare: sink rate proportional to height, so the wheels arrive gently
        const wheel = Math.max(0, nav.agl - GEAR_HEIGHT)
        const sink = -(wheel / 3.2 + 0.45)
        const glide = !nav.engineOn
        flap = glide ? this.glide.flap : 30
        this.flareI = clamp((this.flareI || 0) + 0.018 * (sink - nav.vu) * dt, -0.04, 0.12)
        this.theta = clamp((this.flareBase ??= nav.theta) + this.flareI + 0.045 * (sink - nav.vu), -2 * DEG, 11 * DEG)
        // Swing the nose onto the centreline and hold position with a small bank into the wind
        const rate = nav.gs * Math.sin(wrapPi(nav.track - p.psi))
        phi = clamp(-(0.012 * g.xte + 0.05 * rate), -5 * DEG, 5 * DEG)
        attitude(ap, nav, { phi, theta: this.theta }, { ...opts, align: wheel < 5 ? p.psi : null }, dt)
        ap.throttle = Math.max(0, ap.throttle - 0.35 * dt); u.throttle = ap.throttle; u.flap = flap
        this.lastSink = Math.max(0, -this.s.vu)
        return
      }
    }
    this.flareBase = undefined; this.flareI = 0

    if (this.avoidance) { phi = this.avoidance.bank; hRef = nav.h + this.avoidance.climb * 7; ff = this.avoidance.climb }
    // Speed targets ramp instead of jumping, and never run away from an airplane that is still
    // accelerating: a reference it cannot reach would look like a speed emergency downstream
    const goal = V(target)
    this.vRef = this.vRef === null ? nav.tas : goal > this.vRef
      ? Math.max(this.vRef, Math.min(goal, this.vRef + 0.8 * dt, nav.tas * 1.04))
      : Math.max(goal, this.vRef - 0.5 * dt)
    this.targetKt = target; this.hRef = hRef; this.flapCmd = flap
    const energy = o.energy === 'separate' ? separateLoops : totalEnergy
    theta = energy(ap, nav, { hRef, climbFF: ff, vRef: this.vRef, flap: nav.flap, minThrottle, protection: o.protection !== false }, dt)
    if (phase === 'departure' && nav.agl < 60) theta = Math.max(theta, 4 * DEG)
    // Rate-limit attitude commands so passengers, and the elevator, do not feel mode changes
    this.theta += clamp(theta - this.theta, -4 * DEG * dt, 4 * DEG * dt)
    this.phiCmd = (this.phiCmd ?? nav.phi) + clamp(phi - (this.phiCmd ?? nav.phi), -10 * DEG * dt, 10 * DEG * dt)
    attitude(ap, nav, { phi: this.phiCmd, theta: this.theta }, opts, dt)
    u.flap = flap
  }

  // ---- Bookkeeping ----------------------------------------------------------------------------
  monitor() {
    const { s, report: r, phase } = this
    if (!s.onGround && s.agl > 5) {
      // Terrain clearance counts en route, outside the departure and approach corridors
      const g = this.guidance.s ?? 0, m = this.plan.marks
      if (!this.glide && ['climb', 'cruise', 'descent'].includes(phase) && Math.hypot(s.n - AIRPORTS.kestrel.n, s.e - AIRPORTS.kestrel.e) > 8000 && g < m.fix - 5000) r.minClearance = Math.min(r.minClearance, s.agl)
      r.minStallMargin = Math.min(r.minStallMargin, s.ias / stallSpeed(s.flap, Math.max(0.5, loadFactor(s.phi))))
      r.maxBank = Math.max(r.maxBank, Math.abs(s.phi))
    } else if (s.onGround && !['hold', 'takeoff', 'rotate', 'rollout', 'abort', 'flare', 'stopped'].includes(phase)) {
      if (phase === 'glide' || phase === 'final') {
        const field = this.glide && Math.abs(s.vu) < 4
        this.outcome = field ? 'Forced landing away from a runway' : 'Hit the ground short of the runway'
      } else this.outcome = 'Flew into terrain'
      this.enter('crashed')
    }
    if (!s.onGround && s.agl < 0.5) { this.outcome = 'Flew into terrain'; this.enter('crashed') }
    r.navError = Math.max(r.navError, Math.hypot(this.nav.n - s.n, this.nav.e - s.e))
  }

  record() {
    const { s, nav, guidance: g } = this
    this.log.push({
      t: s.t, s: g.s ?? 0, n: s.n, e: s.e, h: s.h, ias: s.ias / KT, gs: s.gs, phi: s.phi, theta: s.theta, xte: g.xte || 0,
      vu: s.vu, power: s.power, flap: s.flap, phase: this.phase, version: this.planVersion,
      navN: nav.n - s.n, navE: nav.e - s.e, navH: nav.h - s.h, agl: s.agl, target: this.targetKt ?? 0,
    })
  }

  summary() {
    const r = this.report
    return { ...r, rmsCrossTrack: Math.sqrt(r.sumXte2 / Math.max(1, r.countXte)), time: this.s.t, outcome: this.outcome, phase: this.phase }
  }
}

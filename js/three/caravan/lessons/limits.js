import { SPEEDS, stallSpeed, loadFactor, turnRadius, iasToTas, climbGradient, trimAlpha, G } from '../sim/aircraft.js'
import { eulerToQuat } from '../sim/dynamics.js'
import { buildAirplane } from '../view/airplane.js'
import { Line, Curtain } from '../view/overlays.js'
import { COLORS, v3 } from '../view/stage.js'
import { DEG, KT, FT, FPM, minus, km } from './common.js'

export default {
  id: 'limits', part: 'The airplane', name: 'Flight limits', title: 'What a Caravan can and cannot do',
  setup(ctx) {
    const { panel, stage, group, terrain } = ctx, centre = { n: 3200, e: -10800 }
    const state = { ias: 110, bank: 25, h: 4500, flap: 0 }
    const plane = buildAirplane(), circle = new Line(COLORS.magenta, 4), wall = new Curtain(COLORS.magenta, 0.1); group.add(plane, circle.object, wall.object)
    let read, verdict, radius = 500, angle = 0, tas = 60, stalled = false, gradient = 0, turnChart, climbChart

    panel.text('A planner that ignores the airplane draws lines nobody can fly. Before any search, write down the limits: how tight, how steep, how slow.', 'lead')
    panel.controls(() => {
      panel.slider({ label: 'Airspeed', min: 50, max: 175, value: state.ias, format: (v) => `${v} kt`, onInput: (v) => { state.ias = v; draw() } })
      panel.slider({ label: 'Bank', min: 5, max: 60, value: state.bank, format: (v) => `${v}°`, onInput: (v) => { state.bank = v; draw() } })
      panel.slider({ label: 'Altitude', min: 2000, max: 14000, step: 500, value: state.h, format: (v) => `${v.toLocaleString('en-US')} ft`, onInput: (v) => { state.h = v; draw(true) } })
      panel.choice({ label: 'Flaps', value: 0, options: [0, 10, 20, 30].map((v) => ({ value: v, label: v ? `${v}°` : 'Up' })), onChange: (v) => { state.flap = v; draw() } })
      read = panel.readouts([['radius', 'Turn radius'], ['n', 'Load factor'], ['stall', 'Stall speed in this turn'], ['margin', 'Margin over stall'], ['climb', 'Best climb rate'], ['grad', 'Climb gradient']])
      verdict = panel.verdict()
    })
    turnChart = panel.chart({ title: 'Turn radius at this airspeed', x: 'bank, degrees', y: 'km', height: 160, series: [{ color: '#1a2940' }, { color: '#b4236e', dots: true }] })
    climbChart = panel.chart({ title: 'Climb left over at full power, at this bank', x: 'airspeed, kt', y: 'gradient, %', height: 170, series: [{ color: '#1a2940' }, { color: '#b4236e', dots: true }] })

    function draw(moved = false) {
      const h = state.h * FT, bank = state.bank * DEG, n = loadFactor(bank); tas = iasToTas(state.ias * KT, h); radius = turnRadius(tas, bank)
      const vs = stallSpeed(state.flap, n) / KT, margin = state.ias / vs, vfe = state.flap ? SPEEDS.vfe[state.flap] : SPEEDS.vmo
      stalled = margin < 1; gradient = climbGradient(tas, h, state.flap, 1, n)
      read('radius', km(radius, 2), 'plan'); read('n', `${n.toFixed(2)} g`); read('stall', `${vs.toFixed(0)} kt`); read('margin', stalled ? 'Stalled' : `${((margin - 1) * 100).toFixed(0)}%`, margin < 1.2 ? 'bad' : '')
      read('climb', `${minus((Math.round(gradient * tas / FPM / 10) * 10).toLocaleString('en-US'))} fpm`, gradient < 0 ? 'bad' : ''); read('grad', `${minus((gradient * 100).toFixed(1))}%`, gradient < 0 ? 'bad' : '')
      if (stalled) verdict(`At ${state.bank}° of bank the wing has to carry ${n.toFixed(1)} times the weight. It stalls at ${vs.toFixed(0)} kt, faster than you are flying.`, 'bad')
      else if (state.ias > vfe) verdict(`Too fast for flaps ${state.flap}°. The limit is ${vfe} kt.`, 'bad')
      else if (margin < 1.25) verdict('Flying, but with less than a 25% margin over the stall. The bank limiter in this software would not allow it.', 'warn')
      else if (gradient < 0) verdict('The airplane cannot hold altitude here. All of the power, and more, is going into drag.', 'warn')
      else verdict('Inside the envelope, with margin. A planner may use this.', 'good')
      const pts = []; for (let i = 0; i <= 96; i++) { const a = i / 96 * 2 * Math.PI; pts.push({ n: centre.n + radius * Math.sin(a), e: centre.e - radius * Math.cos(a), h }) }
      circle.material.color.set(stalled || state.ias > vfe ? COLORS.red : COLORS.magenta); wall.material.color.copy(circle.material.color); circle.set(pts); wall.set(pts, terrain)
      const r = []; for (let b = 8; b <= 60; b += 1) r.push([b, turnRadius(tas, b * DEG) / 1000])
      const vsq = stallSpeed(state.flap) / KT, edge = Math.acos(Math.min(1, (vsq / state.ias) ** 2)) / DEG
      turnChart.set([r, [[state.bank, radius / 1000]]], { x: [5, 60], y: [0, Math.min(6, r[0][1])], shade: edge < 60 ? [{ x0: Math.max(5, edge), x1: 60, label: 'Stall' }] : [] })
      const c = []; for (let v = 50; v <= 175; v += 2.5) c.push([v, climbGradient(iasToTas(v * KT, h), h, state.flap, 1, n) * 100])
      climbChart.set([c, [[state.ias, gradient * 100]]], { x: [50, 175], y: [-10, 15], refs: [{ y: 0 }], shade: [{ x0: 50, x1: vs, label: 'Stall' }, { x0: vfe, x1: 175, label: vfe < 160 ? 'Flap limit' : '' }] })
      if (moved !== null) look(moved)
    }
    let shown = 0
    function look(force) { if (force || !shown || radius / shown > 1.7 || shown / radius > 1.7) { shown = radius; stage.look(v3(centre.n, centre.e, state.h * FT * 0.75), 1900 + radius * 4, 200, 34) } }
    ctx.every((dt) => {
      angle += dt * tas / radius * 6
      const psi = angle, h = state.h * FT, d = stage.camera.position.distanceTo(plane.position), k = Math.max(1, d * 0.0034)
      const alpha = stalled ? 0.3 : trimAlpha(tas, h, state.flap, loadFactor(state.bank * DEG))
      plane.pose({ n: centre.n + radius * Math.sin(angle), e: centre.e - radius * Math.cos(angle), h, q: eulerToQuat(state.bank * DEG, alpha, psi) }, k)
      plane.animate({ da: 0, de: -0.03, dr: 0, flap: state.flap, engineOn: true, power: 0.8, tas, gs: tas, t: angle, wheelsDown: 0 }, dt); stage.aimSun(plane.position, h, k)
    })
    draw(true)

    panel.heading('Why bank costs so much')
    panel.text('Banking tilts the lift vector. The wing must lift harder to keep holding the weight up, so stall speed rises, drag rises and climb shrinks, all at once.')
    panel.formula('<var>R</var> = <var>V</var><sup>2</sup> / (<var>g</var> tan φ)', 'Turn radius grows with the square of true airspeed. The same knots on the dial are faster through thin air, so turns widen as you climb.')
    panel.formula('<var>V</var><sub>stall</sub>(φ) = <var>V</var><sub>stall</sub> √(1 / cos φ)', 'At 60° of bank the load doubles and the stall speed rises by 41%.')
    panel.rules([
      '<b>Plan below the limit, control up to it.</b> Routes here use 25° of bank. The autopilot may use 30°. The difference is what corrects for wind and error.',
      '<b>Plan turns at the fastest ground speed you expect.</b> Cruise speed plus a tailwind sets the radius, not approach speed.',
      '<b>Derate the climb.</b> The planner assumes a 6.5% gradient although the airplane can beat 8% at climb speed. Hot days and turns use up the rest.',
      '<b>Protect margins in the inner loop as well.</b> Any command that would bring the wing near the stall gets clipped, whoever sent it.',
    ])
    panel.code('Limits as code', `
turnRadius  = (tas, bank) => tas * tas / (G * Math.tan(bank))
loadFactor  = (bank) => 1 / Math.cos(bank)

// Largest bank that keeps a 25 % margin over the stall
bankLimit(nav, limit, margin = 1.25) {
  const n = (nav.ias / (margin * stallSpeed(nav.flap))) ** 2
  return Math.min(limit, Math.acos(1 / n))
}`, 'sim/aircraft.js')
  },
}

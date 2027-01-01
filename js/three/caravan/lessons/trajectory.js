import { AIRPORTS } from '../sim/world.js'
import { SPEEDS, climbGradient, iasToTas } from '../sim/aircraft.js'
import { eulerToQuat } from '../sim/dynamics.js'
import { planFlight, speedProfile, groundUnder } from '../plan/trajectory.js'
import { sample } from '../plan/path.js'
import { buildAirplane } from '../view/airplane.js'
import { RouteView } from '../view/overlays.js'
import { v3 } from '../view/stage.js'
import { DEG, FT, KT, FPM, NM, km } from './common.js'

export default {
  id: 'trajectory', part: 'Guidance', name: 'Trajectory', title: 'Adding height, speed and time',
  setup(ctx) {
    const { panel, stage, group, space, terrain, profile } = ctx
    const state = { cruise: 4500, climb: 6.5, descent: 4, wind: 0 }
    const route = new RouteView(), plane = buildAirplane(); group.add(route.object, plane)
    const tags = ['Top of climb', 'Top of descent', 'Glideslope'].map((t) => { const o = stage.label(t, 'plan'); group.add(o); return o })
    let read, verdict, chart, plan = null, speed = [], times = [], travel = 0, wait = null
    panel.text('A path says where. A trajectory also says how high, how fast and when. For an airplane most of that follows from two moments: when to stop climbing and when to start down.', 'lead')
    panel.controls(() => {
      const s = (label, key, min, max, step, format) => panel.slider({ label, min, max, step, value: state[key], format, onInput: (v) => { state[key] = v; clearTimeout(wait); wait = setTimeout(draw, 40) } })
      s('Cruise altitude', 'cruise', 3000, 9000, 250, (v) => `${v.toLocaleString('en-US')} ft`)
      s('Planned climb gradient', 'climb', 3, 11, 0.5, (v) => `${v.toFixed(1)}%`)
      s('Descent angle', 'descent', 2, 7, 0.5, (v) => `${v.toFixed(1)}°`)
      s('Wind along the route', 'wind', -40, 40, 5, (v) => (v ? `${Math.abs(v)} kt ${v > 0 ? 'tailwind' : 'headwind'}` : 'Calm'))
      read = panel.readouts([['time', 'Time to touchdown'], ['length', 'Distance'], ['tod', 'Start down, before the runway'], ['down', 'Descent rate'], ['up', 'Climb rate'], ['cap', 'Steepest climb available']])
      verdict = panel.verdict()
    })
    ctx.onClose(() => clearTimeout(wait))
    chart = panel.chart({ title: 'Speed schedule', x: 'km along the route', y: 'kt, true airspeed', height: 180, series: [{ name: 'Wanted', color: '#d9730d', dashed: true }, { name: 'After acceleration limits', color: '#1a2940' }] })

    function draw() {
      const cruise = state.cruise * FT, available = climbGradient(iasToTas(SPEEDS.climb * KT, cruise * 0.6), cruise * 0.6, 0, 1, 1)
      read('cap', `${(available * 100).toFixed(1)}%`)
      plan = planFlight(space, { cruise, climb: state.climb / 100, descent: Math.tan(state.descent * DEG) })
      const ok = !!plan.path
      route.object.visible = plane.visible = ok; tags.forEach((t) => { t.visible = ok })
      if (!ok) { for (const k of ['time', 'length', 'tod', 'down', 'up']) read(k, '–'); profile.clear(); chart.set([[], []]); verdict('No route. At this altitude, or with this climb, the airplane cannot get over or around the terrain with its clearance intact.', 'bad'); return }
      const { path, marks } = plan
      route.set(path, terrain)
      ;[marks.topOfClimb, marks.topOfDescent, marks.fix].forEach((s, i) => { const p = sample(path, s); v3(p.n, p.e, p.h + 420, tags[i].position) })
      const count = Math.ceil(marks.aim / path.ds) + 1 // the schedule ends at touchdown
      const wanted = Array.from({ length: count }, (_, i) => {
        const s = i * path.ds, h = path.h[i]
        const ias = s < marks.departure ? SPEEDS.initialClimb : s < marks.topOfClimb ? SPEEDS.climb : s < marks.topOfDescent ? SPEEDS.cruise : s < marks.fix - 2500 ? SPEEDS.descent : s < marks.fix ? SPEEDS.approach : SPEEDS.final
        return iasToTas(ias * KT, h)
      })
      speed = speedProfile(wanted, path.ds, { accel: 0.7, decel: 0.45, v0: 2 })
      let t = 0; times = [0]
      // Wind blows along the line joining the two airports, so turns feel it differently
      const a = AIRPORTS.kestrel, b = AIRPORTS.loon, dir = Math.atan2(b.e - a.e, b.n - a.n), gs = (i) => Math.max(2, speed[i] + (i * path.ds > marks.departure ? state.wind * KT * Math.cos(path.psi[i] - dir) : 0))
      for (let i = 1; i < count; i++) times.push(t += path.ds / ((gs(i) + gs(i - 1)) / 2))
      const mid = Math.round((marks.topOfDescent + marks.fix) / 2 / path.ds), climbAt = Math.round((marks.departure + marks.topOfClimb) / 2 / path.ds)
      const down = gs(mid) * Math.tan(state.descent * DEG) / FPM, up = gs(climbAt) * state.climb / 100 / FPM, fpm = (v) => `${(Math.round(v / 10) * 10).toLocaleString('en-US')} fpm`
      read('time', `${Math.floor(t / 60)} min ${String(Math.round(t % 60)).padStart(2, '0')} s`, 'plan'); read('length', km(path.length)); read('tod', `${((marks.threshold - marks.topOfDescent) / NM).toFixed(1)} NM`); read('down', fpm(down), down > 1200 ? 'bad' : ''); read('up', fpm(up), state.climb / 100 > available ? 'bad' : '')
      const level = marks.topOfDescent - marks.topOfClimb, top = Math.max(...path.h)
      if (state.climb / 100 > available) verdict(`The plan climbs at ${state.climb.toFixed(1)}%, but the engine can only give ${(available * 100).toFixed(1)}%. The airplane would fall below this path, towards the ridge.`, 'bad')
      else if (top < cruise - 40) verdict(`The route is too short for this altitude. The airplane has to start down at ${(Math.round(top / FT / 50) * 50).toLocaleString('en-US')} ft, before it gets there.`, 'warn')
      else if (level < 1500) verdict('There is hardly any level cruise. The airplane reaches the top and starts straight down, so it never gets to cruise speed.', 'warn')
      else if (down > 1200) verdict('That is a steep ride down. Unpressurised cabins and passengers’ ears prefer less than about 1,000 feet per minute.', 'warn')
      else verdict('A plan the airplane can keep, with climb performance in reserve.', 'good')
      const step = Math.max(1, Math.floor(count / 350)), pick = (v) => Array.from(v, (x, i) => [i * path.ds / 1000, x / KT]).filter((_, i) => i % step === 0)
      chart.set([pick(wanted), pick(speed)], { x: [0, path.length / 1000], y: [0, 180] })
      profile.set({ ground: groundUnder(path, terrain, space, marks), flown: [], planned: true, floor: true, marks: [{ s: marks.departure, label: 'Departure' }, { s: marks.topOfClimb, label: 'Top of climb' }, { s: marks.topOfDescent, label: 'Top of descent' }, { s: marks.fix, label: 'Glideslope' }] })
    }
    ctx.every((dt) => {
      if (!plan?.path) return
      const { path } = plan, total = times[times.length - 1]
      travel = (travel + dt * 28) % (total + 25)
      let i = Math.min(times.length - 2, plan.at || 0); if (times[i] > travel) i = 0
      while (i < times.length - 2 && times[i + 1] < travel) i++
      plan.at = i
      const u = Math.min(1, (travel - times[i]) / (times[i + 1] - times[i])), p = sample(path, (i + u) * path.ds), d = stage.camera.position.distanceTo(plane.position)
      plane.pose({ n: p.n, e: p.e, h: p.h + 2, q: eulerToQuat(Math.atan(speed[i] ** 2 * p.kappa / 9.81), Math.atan(p.slope), p.psi) }, Math.max(1, d * 0.0034))
      plane.animate({ da: 0, de: 0, dr: 0, flap: p.s > plan.marks.fix ? 30 : 0, engineOn: true, power: 0.7, tas: speed[i], gs: speed[i], t: travel / 28, wheelsDown: 0 }, dt); stage.aimSun(plane.position, p.h, plane.scale.x)
      profile.set({ at: [p.s, p.h] })
    })
    draw(); stage.look(v3(2200, 500, 700), 37000, 205, 27)

    panel.heading('Planning the descent backwards')
    panel.text('Nobody guesses when to start down. Start at the runway and work backwards: up the 3° glideslope to the final approach fix, then up the descent angle until the line meets cruise altitude. That crossing is the top of descent.')
    panel.formula('<var>d</var> = (<var>h</var><sub>cruise</sub> − <var>h</var><sub>fix</sub>) / tan γ', 'At 3° this is roughly 3 nautical miles for every 1,000 feet, the rule pilots do in their heads.')
    panel.heading('Speed, in two passes')
    panel.text('The wanted speed jumps at every phase change, and airplanes do not jump. Sweep forward, limiting how fast speed may rise. Then sweep backward, limiting how fast it may fall. What survives obeys both limits and starts slowing down before it has to.')
    panel.formula('<var>v</var><sub>i</sub> ≤ √(<var>v</var><sub>i−1</sub><sup>2</sup> + 2 <var>a</var> Δ<var>s</var>)', 'The same trick plans speed for robot arms, racing cars and machine tools.')
    panel.rules([
      '<b>Anchor vertical plans at the runway.</b> Errors then pile up in cruise, where there is room for them, and not on short final.',
      '<b>Follow descents by position, not by time.</b> If the wind changes, a path tied to distance still ends at the runway.',
      '<b>Slow down and go down are different jobs.</b> An airplane in a steep descent will not decelerate. Leave a level stretch before the glideslope. This plan leaves 700 m.',
      '<b>Plan performance you can lose.</b> Climb at less than the maximum, so that heat, weight or a tired engine does not break the plan.',
    ])
    panel.code('Speed in two passes', `
for (let i = 1; i < n; i++)          // cannot speed up faster than this
  v[i] = Math.min(v[i], Math.sqrt(v[i-1] ** 2 + 2 * accel * ds))

for (let i = n - 2; i >= 0; i--)     // must start braking early enough
  v[i] = Math.min(v[i], Math.sqrt(v[i+1] ** 2 + 2 * decel * ds))`, 'plan/trajectory.js')
  },
}

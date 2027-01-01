import * as THREE from 'three'
import { AIRPORTS, rng, runwayPoint } from '../sim/world.js'
import { Flight } from '../mission.js'
import { Segments } from '../view/overlays.js'
import { COLORS, v3 } from '../view/stage.js'
import { el } from '../view/ui.js'
import { DEG, KT } from './common.js'

const RUNS = 120, FPM = 196.85
const NEED = { near: 60, far: 600, side: 7, sink: 400 } // metres along, metres along, metres from the centreline, feet per minute

/** One approach with everything uncertain drawn at random. The same number always gives the same flight. */
export function trial(i, { wind = 25, gust = 1, sensors = 1, ils = true }, { terrain, space, plan }) {
  const r = rng(1000 + i * 17); r(); r()
  const normal = () => Math.sqrt(-2 * Math.log(r() + 1e-9)) * Math.cos(2 * Math.PI * r())
  const speed = r() * wind, from = AIRPORTS.loon.heading + (r() - 0.5) * Math.PI
  const f = new Flight({ terrain, space, plan, options: { wind: speed * KT, from, gust: speed * KT * 0.12 * gust, seed: i + 1, sensorScale: sensors, ils } })
  return f.startAt(plan.marks.fix - 300, 'approach', { ias: 100 + 4 * normal(), flap: 10, power: 0.35, right: 40 * normal(), up: 15 * normal() })
}
export const finished = (f) => f.done || ['rollout', 'goaround'].includes(f.phase) || f.s.t > 300
export function judge(f) {
  const t = f.report.touchdown
  if (f.phase === 'goaround') return { result: 'around' }
  if (!t) return { result: 'fail', along: null }
  const ok = t.along > NEED.near && t.along < NEED.far && Math.abs(t.right) < NEED.side && t.sink * FPM < NEED.sink
  return { result: ok ? 'good' : 'fail', along: t.along, right: t.right, sink: t.sink * FPM }
}

export default {
  id: 'prove', part: 'Operations', name: 'Prove it', title: 'One good landing proves nothing',
  setup(ctx) {
    const { panel, stage, group, terrain, space } = ctx, state = { wind: 25, gust: 1, sensors: 1, ils: true }
    const env = { terrain, space, plan: ctx.basePlan() }
    let i = 0, current = null, results = [], tracks = { good: [], fail: [], around: [] }, read, verdict, chart, hist, table, running = true, wait = null, dirty = true, button
    const lines = { good: new Segments(COLORS.ink, 1.2, 0.35), around: new Segments(COLORS.orange, 1.6, 0.7), fail: new Segments(COLORS.red, 2, 0.9) }
    const dots = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.8, 0.8, 0.3, 20), new THREE.MeshBasicMaterial({ color: 0xffffff }), RUNS); dots.count = 0; dots.frustumCulled = false
    group.add(dots, ...Object.values(lines).map((l) => l.object))
    const m = new THREE.Matrix4(), paint = { good: new THREE.Color(0x5fe3b5), fail: new THREE.Color(0xff7a6b) } // lighter than elsewhere, to show on asphalt

    panel.text('It worked when you tried it. Now try it in every wind, with every sensor a little wrong and every approach starting a little off. Then count.', 'lead')
    panel.controls(() => {
      const s = (label, key, min, max, step, format) => panel.slider({ label, min, max, step, value: state[key], format, onInput: (v) => { state[key] = v; clearTimeout(wait); wait = setTimeout(begin, 250) } })
      s('Strongest wind', 'wind', 0, 45, 5, (v) => `${v} kt`); s('Gusts', 'gust', 0, 4, 0.5, (v) => `${v}×`); s('Sensor errors', 'sensors', 0.5, 10, 0.5, (v) => `${v}×`)
      panel.toggle({ label: 'Landing beams (ILS)', value: true, onChange: (v) => { state.ils = v; begin() } })
      button = panel.buttons([{ label: 'Pause', onClick: () => { if (results.length >= RUNS) begin(); else { running = !running; dirty = true } } }])[0]
      read = panel.readouts([['n', 'Approaches flown'], ['good', 'Within requirements'], ['around', 'Went around'], ['fail', 'Outside requirements']])
      verdict = panel.verdict()
    })
    ctx.onClose(() => clearTimeout(wait))
    chart = panel.chart({ title: 'Where the wheels touched', x: 'm past the threshold', y: 'm right of the centreline', height: 200, series: [{ name: 'Within requirements', color: '#0e8a6a', dots: true, size: 3 }, { name: 'Outside', color: '#c4302b', dots: true, size: 4 }] })
    hist = panel.chart({ title: 'How hard they touched', x: 'sink rate, ft per minute', y: 'share of landings, %', height: 160, series: [{ color: '#1a2940' }] })
    table = panel.table(['Measure', 'Typical', '95% within', 'Worst', 'Allowed'], [1, 2, 3, 4])

    function begin() { i = 0; current = null; results = []; tracks = { good: [], fail: [], around: [] }; dots.count = 0; running = true; dirty = true }
    function keep(f) {
      const j = judge(f), pts = f.log.filter((_, k) => k % 4 === 0).concat({ n: f.s.n, e: f.s.e, h: f.s.h }), list = tracks[j.result]
      for (let k = 1; k < pts.length; k++) list.push(pts[k - 1], pts[k])
      if (j.along !== null && j.along !== undefined) { const p = runwayPoint(AIRPORTS.loon, j.along, j.right); m.setPosition(p.e, p.h + 0.25, -p.n); dots.setMatrixAt(dots.count, m); dots.setColorAt(dots.count++, paint[j.result]); dots.instanceMatrix.needsUpdate = true; dots.instanceColor.needsUpdate = true }
      results.push(j); dirty = true
    }
    ctx.every(() => {
      if (running && results.length < RUNS) {
        const until = performance.now() + 11 // leave time to draw
        while (performance.now() < until && results.length < RUNS) {
          current ??= trial(i, state, env)
          for (let k = 0; k < 240 && !finished(current); k++) current.step()
          if (finished(current)) { keep(current); current = null; i++ }
        }
      }
      if (dirty) { dirty = false; show() }
    })
    const spread = (v) => { const a = [...v].sort((x, y) => x - y), q = (p) => a[Math.round(p * (a.length - 1))]; return { mid: q(0.5), most: q(0.95), worst: a[a.length - 1] } }
    function show() {
      const n = results.length, count = (k) => results.filter((r) => r.result === k).length, good = count('good'), fail = count('fail'), around = count('around'), landed = results.filter((r) => Number.isFinite(r.along))
      for (const k in lines) lines[k].set(tracks[k])
      button.textContent = n >= RUNS ? 'Run again' : running ? 'Pause' : 'Continue'
      read('n', `${n} of ${RUNS}`); read('good', String(good), good ? 'good' : ''); read('around', String(around)); read('fail', String(fail), fail ? 'bad' : '')
      const at = (k) => landed.filter((r) => r.result === k).map((r) => [Math.max(0, Math.min(700, r.along)), Math.max(-15, Math.min(15, r.right))])
      chart.set([at('good'), at('fail')], { x: [0, 700], y: [-15, 15], refs: [{ y: NEED.side, label: 'Limit', color: '#c4302b' }, { y: -NEED.side, color: '#c4302b' }, { y: 0 }] })
      if (landed.length > 4) {
        const bins = Array(16).fill(0); for (const r of landed) bins[Math.min(15, Math.floor(r.sink / 40))]++
        hist.set([bins.flatMap((b, k) => [[k * 40, b / landed.length * 100], [(k + 1) * 40, b / landed.length * 100]])], { x: [0, 640], y: [0, Math.max(...bins) / landed.length * 110], refs: [{ x: NEED.sink, label: 'Limit', color: '#c4302b' }] })
        const a = spread(landed.map((r) => r.along)), b = spread(landed.map((r) => Math.abs(r.right))), c = spread(landed.map((r) => r.sink))
        table([['Past the threshold', `${a.mid.toFixed(0)} m`, `${a.most.toFixed(0)} m`, `${a.worst.toFixed(0)} m`, `${NEED.far} m`], ['From the centreline', `${b.mid.toFixed(1)} m`, `${b.most.toFixed(1)} m`, `${b.worst.toFixed(1)} m`, `${NEED.side} m`], ['Sink rate', `${c.mid.toFixed(0)} fpm`, `${c.most.toFixed(0)} fpm`, `${c.worst.toFixed(0)} fpm`, `${NEED.sink} fpm`]])
      } else { hist.set([[]]); table([]) }
      if (!n) verdict('Flying the first approach.')
      else if (n < RUNS) verdict(fail ? `${fail} outside requirements so far.` : 'Nothing outside requirements so far.', fail ? 'bad' : '')
      else if (fail) verdict(`${fail} of ${RUNS} missed the requirements. Each one can be replayed exactly, because every random number comes from a seed. That is where the debugging starts.`, 'bad')
      else verdict(`${RUNS} approaches, none outside requirements${around ? `, ${around} of them safely abandoned` : ''}. By the rule of three, that only shows the failure rate is probably below ${(3 / RUNS * 100).toFixed(1)}%.`, 'good')
    }
    ctx.active = { play: () => button.click() }
    const p = runwayPoint(AIRPORTS.loon, 215); stage.look(v3(p.n, p.e, p.h), 210, AIRPORTS.loon.heading / DEG + 180, 26); show()
    ctx.prove = { state, begin, finish: () => { while (results.length < RUNS) { const f = trial(i++, state, env); while (!finished(f)) f.step(); keep(f) } show() }, results: () => results } // for the smoke test

    panel.text('Each thin line is one approach and each dot is one touchdown. Push the sliders until something breaks. Knowing where it breaks is the result.')
    panel.heading('What the number means')
    panel.formula('0 failures in <var>n</var> tries &nbsp; ⇒ &nbsp; rate < 3 / <var>n</var>', 'With 95% confidence. Showing one failure in a million this way takes three million flawless runs, which is why simulation is combined with analysis, bench tests and flight tests.')
    panel.heading('What to take with you')
    panel.rules([
      '<b>Navigation, guidance, control.</b> Keep them separate, run each at its own rate, and give all of them the same state estimate.',
      '<b>Write the limits down first.</b> Stall, bank, climb, clearance. Every layer should respect them, and the innermost should enforce them.',
      '<b>Search, smooth, schedule, follow.</b> Four small problems beat one big one. Check for collisions again after every step that moves the route.',
      '<b>Plan inside the limits, control up to them.</b> The gap between the two is what absorbs wind and error.',
      '<b>Track uncertainty, and use it.</b> Reject what cannot be true. Add margin when you know less.',
      '<b>Always have a next-best answer.</b> New route, avoidance, go-around, glide. Decide the order in advance.',
      '<b>Test with noise, wind, delay and failures from the first day.</b> Make every run repeatable.',
    ])
    panel.heading('Read next')
    panel.table(['For', 'Look at'])([
      ['The whole stack', el('span', {}, 'Beard and McLain, ', el('i', {}, 'Small Unmanned Aircraft'), '')],
      ['Planning', el('span', {}, 'LaValle, ', el('i', {}, 'Planning Algorithms'), ', free online')],
      ['Navigation', el('span', {}, 'Groves, ', el('i', {}, 'Principles of GNSS, Inertial, and Multisensor Integrated Navigation Systems'), '')],
      ['Flight dynamics', el('span', {}, 'Stevens, Lewis and Johnson, ', el('i', {}, 'Aircraft Control and Simulation'), '')],
      ['L1 guidance', 'Park, Deyst and How, 2004'],
      ['Energy control', 'Lambregts, 1983'],
    ])
    panel.text('This is a teaching model. The airplane has the size, weight, power and speeds of a Cessna 208B, but its stability numbers are estimates and the scenery is invented. Do not use any of it to fly.')
    panel.code('A repeatable random test', `
for (let i = 0; i < runs; i++) {
  const random = rng(1000 + i * 17)       // same i, same flight
  const flight = approach({
    wind:   random() * strongest,
    from:   runway + (random() - 0.5) * PI,
    offset: 40 * normal(random),          // metres
    sensors: { seed: i, scale },
  })
  results.push(judge(flight.run()))
}`, 'lessons/prove.js')
  },
}

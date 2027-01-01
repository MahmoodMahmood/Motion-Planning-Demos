import * as THREE from 'three'
import { dubinsAll, sampleDubins, WORDS } from '../plan/dubins.js'
import { turnRadius, iasToTas, SPEEDS } from '../sim/aircraft.js'
import { eulerToQuat } from '../sim/dynamics.js'
import { buildAirplane } from '../view/airplane.js'
import { Curtain, Handle, Line, dragHandles, Arrow } from '../view/overlays.js'
import { COLORS, v3 } from '../view/stage.js'
import { DEG, FT, KT, compass, km } from './common.js'

const SPOKEN = { L: 'left', R: 'right', S: 'straight' }

export default {
  id: 'dubins', part: 'Guidance', name: 'Dubins paths', title: 'The shortest way to arrive pointing the right way',
  setup(ctx) {
    const { panel, stage, group, terrain } = ctx, H = 1100, middle = { n: 4000, e: -10500 }
    const A = { n: middle.n - 1500, e: middle.e - 2600, psi: 60 * DEG }, B = { n: middle.n + 900, e: middle.e + 2600, psi: 200 * DEG }
    const state = { bank: 25, ias: 120, lose: 0 }
    let table, verdict, read, best = null, path = [], length = 1, travel = 0
    const lines = WORDS.map(() => new Line(COLORS.ink, 1.6, { opacity: 0.35 })), route = new Line(COLORS.magenta, 5), wall = new Curtain(COLORS.magenta, 0.12), plane = buildAirplane()
    const ha = new Handle(stage, { size: 95, label: 'Start' }), hb = new Handle(stage, { size: 95, label: 'Finish' }), arrows = [new Arrow(COLORS.blue, 26), new Arrow(COLORS.blue, 26)]
    group.add(...lines.map((l) => l.object), route.object, wall.object, plane, ha.object, hb.object, ...arrows.map((a) => a.object))

    panel.text('An airplane cannot stop and turn on the spot. In 1957 Lester Dubins proved that the shortest path between two headings is always one of six simple patterns of full turns and straight lines.', 'lead')
    panel.controls(() => {
      panel.slider({ label: 'Start heading', min: 0, max: 359, value: 60, format: compass, onInput: (v) => { A.psi = v * DEG; draw() } })
      panel.slider({ label: 'Finish heading', min: 0, max: 359, value: 200, format: compass, onInput: (v) => { B.psi = v * DEG; draw() } })
      panel.slider({ label: 'Bank in the turns', min: 10, max: 45, value: state.bank, format: (v) => `${v}°`, onInput: (v) => { state.bank = v; draw() } })
      panel.slider({ label: 'Airspeed', min: 80, max: 170, value: state.ias, format: (v) => `${v} kt`, onInput: (v) => { state.ias = v; draw() } })
      panel.slider({ label: 'Height to lose on the way', min: 0, max: 3000, step: 100, value: 0, format: (v) => `${v.toLocaleString('en-US')} ft`, onInput: (v) => { state.lose = v; draw() } })
      read = panel.readouts([['r', 'Turn radius'], ['len', 'Path length'], ['loops', 'Extra circles to descend']])
      verdict = panel.verdict()
    })
    panel.text('Drag the two blue handles in the 3D view. The magenta path is the shortest. The thin lines are the other patterns that work.')
    table = panel.table(['Pattern', 'Turns', 'Length'], [2])

    function draw() {
      const R = turnRadius(iasToTas(state.ias * KT, H), state.bank * DEG), all = dubinsAll(A, B, R)
      best = all[0]
      ha.place(A.n, A.e, H + state.lose * FT); hb.place(B.n, B.e, H)
      ;[[A, ha], [B, hb]].forEach(([p, h], i) => arrows[i].set(h.object.position, new THREE.Vector3(Math.sin(p.psi), 0, -Math.cos(p.psi)).multiplyScalar(900)))
      lines.forEach((l, i) => { const s = all[i + 1]; l.set(s ? sampleDubins(s, 50).map((p) => ({ ...p, h: H })) : []) })
      // Too steep? Add whole circles at the start until the descent angle is acceptable
      const steep = 0.07, circle = 2 * Math.PI * R, need = state.lose * FT / steep, loops = Math.max(0, Math.ceil((need - best.length) / circle)), pts = []
      const turn = best.word[0] === 'L' ? -1 : 1
      for (let k = 0; k < loops * 90; k++) { const psi = A.psi + turn * k / 90 * 2 * Math.PI; pts.push({ n: A.n + turn * R * (Math.sin(psi) - Math.sin(A.psi)), e: A.e - turn * R * (Math.cos(psi) - Math.cos(A.psi)), psi, kappa: turn / R }) }
      pts.push(...sampleDubins(best, 40))
      let s = 0; const cum = pts.map((p, i) => (i ? (s += Math.hypot(p.n - pts[i - 1].n, p.e - pts[i - 1].e)) : 0)); length = s
      path = pts.map((p, i) => ({ ...p, s: cum[i], h: H + state.lose * FT * (1 - cum[i] / s) }))
      route.set(path); wall.set(path, terrain)
      read('r', km(R, 2)); read('len', km(length), 'plan'); read('loops', String(loops))
      const words = [...best.word].map((c) => SPOKEN[c])
      verdict(loops ? `Going straight there would mean descending at ${(Math.atan(state.lose * FT / best.length) / DEG).toFixed(0)}°. ${loops === 1 ? 'One extra circle keeps' : `${loops} extra circles keep`} it to 4°.` : `Shortest pattern: ${words.join(', ')}.${all[1] ? ` The runner-up is ${Math.round(all[1].length - all[0].length).toLocaleString('en-US')} m longer.` : ''}`, loops ? 'warn' : 'good')
      table(WORDS.map((w) => all.find((a) => a.word === w) || { word: w }).sort((a, b) => (a.length || 1e9) - (b.length || 1e9)).map((a, i) => ({ on: i === 0, cells: [a.word, [...a.word].map((c) => SPOKEN[c]).join(', '), a.length ? km(a.length, 2) : 'Not possible'] })))
    }
    const stop = dragHandles(stage, () => [ha, hb], (a, n, e) => { const p = a === ha ? A : B; p.n = Math.max(-9000, Math.min(12000, n)); p.e = Math.max(-21000, Math.min(-2500, e)); draw() })
    ctx.onClose(stop)
    let bank = 0, i = 0
    ctx.every((dt) => {
      travel += dt * 420; if (travel > length + 500) { travel = 0; i = 0 }
      while (i < path.length - 2 && path[i + 1].s < travel) i++
      if (path[i].s > travel) i = 0
      const p = path[i], q = path[i + 1], u = Math.min(1, Math.max(0, (travel - p.s) / Math.max(1e-6, q.s - p.s)))
      bank += (Math.sign(p.kappa) * state.bank * DEG - bank) * Math.min(1, dt * 5)
      const d = stage.camera.position.distanceTo(plane.position)
      plane.pose({ n: p.n + (q.n - p.n) * u, e: p.e + (q.e - p.e) * u, h: p.h + (q.h - p.h) * u, q: eulerToQuat(bank, 0.02, p.psi) }, Math.max(1, d * 0.0034))
      plane.animate({ da: 0, de: 0, dr: 0, flap: 0, engineOn: true, power: 0.6, tas: 60, gs: 0, t: travel / 60, wheelsDown: 0 }, dt); stage.aimSun(plane.position, 900, plane.scale.x)
    })
    draw(); stage.look(v3(middle.n - 200, middle.e, H * 0.7), 9800, 180, 52)

    panel.heading('Six words')
    panel.text('Each pattern is a three-letter word made from L, S and R. To solve the problem, compute all six and keep the shortest. That takes a few microseconds, which is why Dubins paths turn up inside larger planners.')
    panel.formula('<var>L</var> = <var>R</var> (<var>t</var> + <var>p</var> + <var>q</var>)', '<var>t</var>, <var>p</var> and <var>q</var> are the three segments, as angles for turns and in multiples of the radius for the straight.')
    panel.text('Watch the length jump as you drag a handle slowly past certain points. The shortest path is not a smooth function of where you want to go, so an optimiser that follows gradients can get stuck on it.')
    panel.rules([
      '<b>Use it to connect, not to avoid.</b> Dubins knows nothing about terrain. Check the result for collisions, then accept or reject it.',
      '<b>Allow time to roll.</b> The Caravan needs about three seconds to go from level to 25° of bank. Plan with a gentler bank than the autopilot’s limit.',
      '<b>Think in ground speed.</b> In wind, a constant-bank circle drifts. Use the fastest ground speed in the turn to choose the radius.',
      '<b>Need to stop and reverse?</b> For cars, the matching result is Reeds–Shepp: 48 words, including reverse gear.',
    ])
    panel.code('One of the six: right, straight, right', `
// d: distance in turn radii.  a, b: headings relative to the line
const p2 = 2 + d * d - 2 * cos(a - b) + 2 * d * (sin(a) - sin(b))
if (p2 >= 0) {
  const m = Math.atan2(cos(b) - cos(a), d + sin(a) - sin(b))
  add('RSR', wrap(-a + m), Math.sqrt(p2), wrap(b - m))
}
// ...five more words, then sort by t + p + q`, 'plan/dubins.js')
  },
}

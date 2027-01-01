import { AIRPORTS, runwayPoint } from '../sim/world.js'
import { iasToTas, turnRadius } from '../sim/aircraft.js'
import { gridSearch, sliceProblem, run } from '../plan/search.js'
import { shortcut, filletTurns, elasticBand, spline } from '../plan/smooth.js'
import { makePath, pathLength, totalTurn } from '../plan/path.js'
import { requiredBank, FINAL_LENGTH } from '../plan/trajectory.js'
import { Curtain, Handle, Line, StormView, dragHandles } from '../view/overlays.js'
import { COLORS, v3 } from '../view/stage.js'
import { DEG, FT, KT, km } from './common.js'

const STAGES = {
  raw: ['Grid route', 'Straight out of A*. It can only move in eight directions, so it zigzags its way to the goal.'],
  short: ['Shortcut', 'Pull the string tight: from each point, jump to the farthest one in clear line of sight. Short, but the corners are still infinitely sharp.'],
  round: ['Rounded', 'Replace each corner with an arc of the airplane’s own turn radius. The airplane passes inside the waypoint instead of over it.'],
  band: ['Elastic band', 'Treat the route as a rubber band. Tension makes it short, stiffness makes it smooth, and terrain pushes it away. Repeat until it settles, then draw a spline through the points.'],
}

export default {
  id: 'smoothing', part: 'Guidance', name: 'Smoothing', title: 'From a jagged line to one you can fly',
  setup(ctx) {
    const { panel, stage, group, space, land, terrain } = ctx, H = 4500 * FT, LIMIT = 25
    const start = runwayPoint(AIRPORTS.kestrel, 2800), goal = runwayPoint(AIRPORTS.loon, -FINAL_LENGTH - 900)
    let shown = 'raw', ias = 150, routes = {}, band = null, table, chart, read, verdict
    const ghosts = Object.fromEntries(Object.keys(STAGES).map((k) => [k, new Line(COLORS.ink, 1.8, { opacity: 0.45, through: true })])), main = new Line(COLORS.magenta, 5, { through: true }), hot = new Line(COLORS.red, 7, { through: true }), wall = new Curtain(COLORS.magenta, 0.12), storms = new StormView(space, terrain)
    group.add(...Object.values(ghosts).map((g) => g.object), main.object, hot.object, wall.object, storms.object)
    const storm = { n: 1500, e: -7000, radius: 1900 }, handle = new Handle(stage, { size: 420, label: 'Storm' }); space.storms.push(storm); handle.place(storm.n, storm.e, H + 150); group.add(handle.object); storms.update()
    land.slice(H)

    panel.text('A search returns a list of cells. An airplane needs a curve. Between the two sits a step that decides how the whole flight will feel.', 'lead')
    panel.controls(() => {
      panel.choice({ label: 'Show', value: shown, options: Object.entries(STAGES).map(([value, s]) => ({ value, label: s[0] })), onChange: (v) => { shown = v; if (v === 'band') startBand(); paint() } })
      panel.slider({ label: 'Airspeed', min: 90, max: 170, value: ias, format: (v) => `${v} kt`, onInput: (v) => { ias = v; routes.round = round(); paint() } })
      read = panel.readouts([['length', 'Length'], ['bank', 'Steepest bank needed'], ['bad', 'Route beyond the limit'], ['room', 'Tightest clearance']])
      verdict = panel.verdict()
    })
    const about = panel.text('')
    chart = panel.chart({ title: 'Bank needed to stay on the line', x: 'km along the route', y: 'degrees', height: 180, series: [{ color: '#1a2940', width: 1.6 }] })
    table = panel.table(['Route', 'Length', 'Turning', 'Bank'], [1, 2, 3])

    const problem = () => sliceProblem(space, start, goal, H)
    const tas = () => iasToTas(ias * KT, H)
    const round = () => (routes.short ? filletTurns(routes.short, turnRadius(tas(), (LIMIT - 1) * DEG), 30) : null)
    const clearance = (n, e) => space.clearance(n, e, H, 2400)
    function startBand() { band = elasticBand(routes.short || [start, goal], { free: problem().free, clearance }) }
    function plan() {
      const p = problem(), found = run(gridSearch(p))
      routes = { raw: found.path }
      if (!found.path) { paint(); return }
      routes.short = shortcut(found.path, p.segmentFree); routes.round = round(); routes.band = spline(run(elasticBand(routes.short, { free: p.free, clearance })))
      if (shown === 'band') startBand()
      paint()
    }
    const measure = (pts) => {
      const path = makePath(pts, 25), bank = Array.from(path.kappa, (k) => Math.abs(requiredBank(k, tas())) / DEG)
      let room = Infinity; for (let i = 0; i < path.count; i += 6) if (Math.min(i, path.count - i) * path.ds > 1600) room = Math.min(room, clearance(path.n[i], path.e[i]))
      return { path, bank, max: Math.max(...bank), over: bank.filter((b) => b > LIMIT + 0.5).length * path.ds, length: pathLength(pts), turn: totalTurn(pts) / DEG, room }
    }
    const lift = (pts) => pts.map((q) => ({ n: q.n, e: q.e, h: H }))
    function paint() {
      about.textContent = STAGES[shown][1]
      const pts = routes[shown]
      if (!pts) { main.set([]); hot.set([]); wall.object.visible = false; Object.values(ghosts).forEach((g) => g.set([])); for (const k of ['length', 'bank', 'bad', 'room']) read(k, '–'); verdict('The storm has closed every way through. Drag it somewhere else.', 'bad'); chart.set([[]]); table([]); return }
      const m = measure(pts), path = Array.from({ length: m.path.count }, (_, i) => ({ n: m.path.n[i], e: m.path.e[i], h: H }))
      main.set(path); wall.set(path, terrain); wall.object.visible = true
      for (const k in ghosts) ghosts[k].set(k === shown ? [] : lift(routes[k]))
      read('length', km(m.length), 'plan'); read('bank', `${m.max.toFixed(0)}°`, m.max > LIMIT + 0.5 ? 'bad' : 'good'); read('bad', `${Math.round(m.over).toLocaleString('en-US')} m`, m.over ? 'bad' : ''); read('room', m.room >= 2400 ? 'Over 2.4 km' : `${Math.round(m.room).toLocaleString('en-US')} m`, m.room < 0 ? 'bad' : '')
      chart.set([m.bank.map((b, i) => [i * m.path.ds / 1000, b])], { x: [0, m.path.length / 1000], y: [0, 80], refs: [{ y: LIMIT, label: 'Planning limit, 25°', color: '#c4302b' }] })
      const cut = shown === 'round' && m.room < -30
      verdict(m.max > LIMIT + 0.5 ? (shown === 'band' ? `Nearly. One bend still needs ${m.max.toFixed(0)}°. Slow down a little, or give the band more stiffness.` : shown === 'round' ? 'Two corners sit too close together to fit a full-size arc between them. Slow down, or search again with turning included.' : `An airplane told to follow this would swing wide at every corner. It would need ${m.max.toFixed(0)}° of bank.`) : cut ? 'Flyable, but rounding a corner cut into the clearance. Always check collisions again after smoothing.' : shown === 'band' ? 'Flyable, and it has moved away from the terrain where there was room.' : 'Every metre stays within the bank limit.', m.max > LIMIT + 0.5 ? 'bad' : cut ? 'warn' : 'good')
      table(Object.entries(STAGES).map(([k, s]) => { const q = measure(routes[k]); return { on: k === shown, cells: [s[0], km(q.length), `${Math.round(q.turn).toLocaleString('en-US')}°`, `${q.max.toFixed(0)}°`] } }))
    }
    let wait = 0
    ctx.every((dt) => {
      if (!band || (wait -= dt) > 0) return
      wait = 0.02
      const r = band.next()
      if (r.done) { band = null; paint(); return }
      if (r.value.iteration % 4 === 0) { main.set(lift(r.value.band)); wall.set(lift(r.value.band), terrain) }
    })
    ctx.onClose(dragHandles(stage, () => [handle], (a, n, e) => { storm.n = Math.max(-14000, Math.min(14000, n)); storm.e = Math.max(-18000, Math.min(18000, e)); a.place(storm.n, storm.e, H + 150); storms.update() }, () => plan()))
    plan(); stage.look(v3(1800, -2500, 900), 39000, 180, 60)

    panel.text('Drag the storm to change the problem. The chart shows what each version asks of the airplane.')
    panel.heading('The elastic band, one point at a time')
    panel.formula('<var>x</var><sub>i</sub> ← <var>x</var><sub>i</sub> + α (<var>x</var><sub>i−1</sub> + <var>x</var><sub>i+1</sub> − 2<var>x</var><sub>i</sub>) + β ∇clearance', 'The first term pulls each point towards the middle of its neighbours. The second pushes it away from obstacles that are too close.')
    panel.text('This is gradient descent on a cost of length, bending and closeness. CHOMP, TrajOpt and minimum-snap planners are more careful versions of the same idea. All of them need a decent starting route, because they only improve what they are given. They will not discover the other side of a mountain.')
    panel.rules([
      '<b>Smooth, then check again.</b> Rounding a corner moves the route. Any step that moves it needs a fresh collision check.',
      '<b>Search first, optimise second.</b> Search picks which side of the mountain. Optimisation polishes that choice.',
      '<b>Limit curvature, not appearance.</b> A route is smooth enough when the bank it needs is available at the speed you will fly.',
      '<b>Fly by waypoints, not over them.</b> Start the turn early by <i>R</i> tan(½ turn), or overshoot every corner.',
    ])
    panel.code('Both steps', `
// Shortcut: farthest visible point, again and again
let j = points.length - 1
while (j > i + 1 && !segmentFree(points[i], points[j])) j--

// Rounded corner: leave the leg early, fly an arc, rejoin
const lead = radius * Math.tan(Math.abs(turn) / 2)
const start = corner - lead * directionIn
const end   = corner + lead * directionOut`, 'plan/smooth.js')
  },
}

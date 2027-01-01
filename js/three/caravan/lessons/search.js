import * as THREE from 'three'
import { AIRPORTS, runwayPoint, WORLD } from '../sim/world.js'
import { gridSearch, prm, rrt, potentialField, run, sliceProblem, gridOf } from '../plan/search.js'
import { hybridAStar } from '../plan/lattice.js'
import { pathLength } from '../plan/path.js'
import { planningRadius, finalApproach, DEFAULTS, FINAL_LENGTH } from '../plan/trajectory.js'
import { CellLayer, Curtain, Handle, Line, Segments, StormView, dragHandles } from '../view/overlays.js'
import { COLORS, v3 } from '../view/stage.js'
import { FT, km } from './common.js'

const PLANNERS = {
  dijkstra: { name: 'Dijkstra', make: (p) => gridSearch(p, { weight: 0 }), rate: 160, kind: 'grid', about: 'Explores outward in order of distance flown, in every direction at once. Always finds the shortest grid route, after visiting nearly everything.' },
  astar: { name: 'A*', make: (p) => gridSearch(p, { weight: 1 }), rate: 90, kind: 'grid', about: 'Dijkstra plus a guess: the straight-line distance still to go. The guess is never too high, so the answer is still the shortest.' },
  weighted: { name: 'Weighted A*', make: (p) => gridSearch(p, { weight: 2 }), rate: 60, kind: 'grid', about: 'Trusts the guess twice as much. Far fewer cells, and a route at most twice the shortest. In practice it is much closer than that.' },
  prm: { name: 'PRM', make: (p) => prm(p), rate: 30, kind: 'graph', about: 'Scatters points, links neighbours, then searches the links. The roadmap can be reused for the next flight. Narrow gaps are easy to miss.' },
  rrt: { name: 'RRT', make: (p) => rrt(p), rate: 6, kind: 'tree', about: 'Grows a tree towards random points. Quick to find some route in open space. The first route is rarely a good one.' },
  rrtstar: { name: 'RRT*', make: (p) => rrt(p, { star: true }), rate: 14, kind: 'tree', about: 'RRT that keeps rewiring itself to shorter connections. It improves for as long as you let it run.' },
  field: { name: 'Potential field', make: (p) => potentialField(p), rate: 5, kind: 'trail', about: 'The goal pulls, terrain pushes. Almost free to compute, with no memory and no plan, so it can get stuck behind a ridge.' },
  hybrid: { name: 'Hybrid A*', make: null, rate: 3, kind: 'arcs', about: 'Searches position and heading together, using only arcs the airplane can fly, and checks that it can climb high enough in time. This is what plans the real flight.' },
}

export default {
  id: 'search', part: 'Guidance', name: 'Route search', title: 'Eight ways across a mountain range',
  setup(ctx) {
    const { panel, stage, group, space, land, terrain } = ctx
    const start = runwayPoint(AIRPORTS.kestrel, 2800), goal = runwayPoint(AIRPORTS.loon, -FINAL_LENGTH - 900)
    let which = 'astar', altitude = 4500, climbLimit = true, gen = null, result = null, arcs = [], pairs = [], pointCount = 0, live = null, painted = 0, results = {}, table, verdict, read, playing = true
    const bounds = { e0: WORLD.e0 + 400, e1: WORLD.e1 - 400, n0: WORLD.n0 + 400, n1: WORLD.n1 - 400 }
    const cells = new CellLayer(bounds, 400), tree = new Segments(COLORS.ink, 1.3, 0.55), route = new Line(COLORS.magenta, 5, { through: true }), trail = new Line(COLORS.ink, 2.5, { through: true }), wall = new Curtain(COLORS.magenta, 0.12), storms = new StormView(space, terrain)
    const pts = new THREE.InstancedMesh(new THREE.SphereGeometry(75, 8, 6), new THREE.MeshBasicMaterial({ color: COLORS.ink }), 1000); pts.frustumCulled = false; pts.count = 0
    group.add(cells.object, tree.object, route.object, trail.object, wall.object, storms.object, pts)
    const handles = []
    const addStorm = (n, e) => {
      if (space.storms.length >= 4) return
      const s = { n, e, radius: 1700 }, h = new Handle(stage, { size: 420, label: 'Storm' }); s.handle = h; h.storm = s; h.place(n, e, 4700); space.storms.push(s); handles.push(h); group.add(h.object)
    }

    panel.text('Every planner explores the same map. They differ in what they remember, what they guess, and whether they know anything about airplanes.', 'lead')
    panel.controls(() => {
      panel.choice({ label: 'Planner', value: which, options: Object.entries(PLANNERS).map(([value, p]) => ({ value, label: p.name })), onChange: (v) => { which = v; begin() } })
      panel.slider({ label: 'Altitude', min: 2500, max: 8000, step: 100, value: altitude, format: (v) => `${v.toLocaleString('en-US')} ft`, onInput: (v) => { altitude = v; stale() } })
      panel.toggle({ label: 'Hybrid A* respects the climb limit', value: true, onChange: (v) => { climbLimit = v; which = 'hybrid'; picker.set('hybrid'); begin() } })
      panel.buttons([
        { label: 'Search again', kind: 'primary', onClick: () => begin() },
        { label: 'Add a storm', onClick: () => { addStorm(...[[6600, 2700], [-9600, 1000], [2000, -8000], [9000, 9000]][space.storms.length % 4]); stale() } },
        { label: 'Run all eight', onClick: () => all() },
      ])
      read = panel.readouts([['expanded', 'Explored'], ['length', 'Route length']])
      verdict = panel.verdict()
    })
    const picker = { set: (v) => { [...panel.host.querySelectorAll('.choice button')].forEach((b, i) => { const on = Object.keys(PLANNERS)[i] === v; b.setAttribute('aria-checked', on); b.tabIndex = on ? 0 : -1 }) } }
    const about = panel.text('')
    panel.heading('Side by side')
    table = panel.table(['Planner', 'Explored', 'Length', 'Time'], [1, 2, 3])
    const paint = () => table(Object.entries(PLANNERS).map(([k, p]) => { const r = results[k]; return { on: k === which, cells: [p.name, r ? r.expanded.toLocaleString('en-US') : '–', r ? (r.length ? km(r.length) : 'No route') : '–', r?.ms ? `${r.ms < 10 ? r.ms.toFixed(1) : r.ms.toFixed(0)} ms` : '–'] } }))

    const h = () => altitude * FT
    const make = (k) => {
      if (k !== 'hybrid') return PLANNERS[k].make(sliceProblem(space, start, goal, h()))
      const from = { ...runwayPoint(AIRPORTS.kestrel, AIRPORTS.kestrel.length + 1500), h: AIRPORTS.kestrel.elev + 90 }, to = { ...goal, h: finalApproach(AIRPORTS.loon).fix.h }
      return hybridAStar({ space, start: from, goal: to, radius: planningRadius(h()), cruise: h(), climb: DEFAULTS.climb, descent: DEFAULTS.descent, ignoreClimb: !climbLimit })
    }
    function stale() { results = {}; begin() }
    function begin() {
      gen = make(which); result = null; arcs = []; pairs = []; pointCount = 0; live = null; painted = 0; playing = true
      const flat = which !== 'hybrid'
      land.slice(h()); cells.clear(); cells.object.position.y = h(); cells.object.visible = PLANNERS[which].kind === 'grid'
      tree.set([]); route.set([]); trail.set([]); wall.object.visible = false; pts.count = 0; storms.update()
      about.textContent = PLANNERS[which].about; verdict('Searching'); read('length', '–'); paint()
      if (!flat && !climbLimit) verdict('Searching, and pretending the airplane is already at altitude.', 'warn')
    }
    const lift = (list) => list.map((p) => ({ n: p.n, e: p.e, h: Math.max(h(), terrain.height(p.n, p.e) + 60) + 20 }))
    const m4 = new THREE.Matrix4()
    function consume(v) {
      if (v.expanded !== undefined) live = v
      const kind = PLANNERS[which].kind
      if (kind === 'grid') { painted++; const u = Math.min(1, v.cost / 46000); cells.paint(v.cell, 31 + 150 * u, 99 + 70 * u, 181 - 20 * u, 165) } else if (kind === 'graph') {
        if (v.point) { m4.setPosition(v.point.e, h(), -v.point.n); pts.setMatrixAt(pointCount++, m4); pts.count = pointCount; pts.instanceMatrix.needsUpdate = true } else pairs.push(...lift(v.edge))
      } else if (kind === 'arcs') for (const e of v.edges) arcs.push(...lift([v.from, e[4], e[4], e[9]]))
    }
    function redraw() {
      const kind = PLANNERS[which].kind
      if (kind === 'grid') cells.flush()
      if (kind === 'graph') tree.set(pairs)
      if (kind === 'arcs') tree.set(arcs)
      if (kind === 'tree' && live?.tree) { const list = []; for (const q of live.tree) if (q.parent >= 0) list.push(q, live.tree[q.parent]); tree.set(lift(list)) }
      if (kind === 'trail' && live?.trail) trail.set(lift(live.trail))
      if (live?.improved) { route.set(lift(live.improved)); read('length', km(pathLength(live.improved)), 'plan') }
      if (live) read('expanded', `${live.expanded.toLocaleString('en-US')} ${kind === 'grid' ? 'cells' : kind === 'trail' ? 'steps' : 'nodes'}`)
    }
    function finish(r) {
      result = r; gen = null; live = { expanded: r.expanded, tree: r.tree, trail: r.trail }; redraw()
      const length = r.path ? pathLength(r.path) : 0
      results[which] = { ...results[which], expanded: r.expanded, length }
      if (r.path) {
        const p = lift(r.path); route.set(p); wall.set(p, terrain); wall.object.visible = true; read('length', km(length), 'plan')
        const count = (x) => x.toLocaleString('en-US'), best = which === 'astar' || which === 'weighted' ? run(make('dijkstra')) : null
        const extra = best ? (length / pathLength(best.path) - 1) * 100 : 0
        verdict({
          dijkstra: 'Shortest route on the grid. Look how much was explored behind the airplane.', astar: best && `The same length as Dijkstra, after ${count(r.expanded)} cells instead of ${count(best.expanded)}.`, weighted: best && `${extra < 0.5 ? 'About as short as the best route' : `${extra.toFixed(0)}% longer than the best route`}, after ${count(r.expanded)} cells instead of ${count(best.expanded)}.`,
          prm: 'Found, but every corner sits wherever a random sample landed.', rrt: 'Found a route. Nobody would fly it as drawn.', rrtstar: 'Still not perfect, and it would keep improving with more time.',
          field: 'It got through, this time.', hybrid: climbLimit ? 'Every metre of this can be flown: curved within the turn limit and high enough when it reaches the ridge.' : 'This assumes an instant climb. The real airplane could reach the ridge too low.',
        }[which], which === 'hybrid' && !climbLimit ? 'warn' : 'good')
      } else { read('length', 'None', 'bad'); verdict(r.note, 'bad') }
      paint()
    }
    function advance(count) {
      if (!gen) return
      for (let i = 0; i < count; i++) { const r = gen.next(); if (r.done) { finish(r.value); return } consume(r.value) }
      redraw()
    }
    function all() {
      for (const k of Object.keys(PLANNERS)) { const t = performance.now(), r = run(make(k)); results[k] = { expanded: r.expanded, length: r.path ? pathLength(r.path) : 0, ms: performance.now() - t } }
      paint()
    }
    ctx.every(() => { if (playing) advance(PLANNERS[which].rate) })
    const stop = dragHandles(stage, () => handles, (a, n, e) => {
      n = Math.max(-14000, Math.min(14000, n)); e = Math.max(-22000, Math.min(22000, e)); a.place(n, e, a.h); a.storm.n = n; a.storm.e = e; storms.update()
    }, () => stale())
    ctx.onClose(() => { stop(); space.storms = [] })
    for (const [p, t] of [[start, 'Start'], [goal, 'Goal']]) { const tag = stage.label(t, 'plan'); v3(p.n, p.e, 1700, tag.position); group.add(tag) }
    stage.look(v3(0, -600, 600), 50000, 180, 62); begin()
    ctx.search = { finish: () => { while (gen) advance(500) }, all } // for the smoke test

    panel.text('Drag the blue storm handles to block a pass. Every planner starts again from the new map.')
    panel.text('Grid planners move in only eight directions, so their lengths include a staircase. Chapter 9 takes it out.')
    panel.heading('How the famous one works')
    panel.formula('<var>f</var>(<var>n</var>) = <var>g</var>(<var>n</var>) + <var>w</var> · <var>h</var>(<var>n</var>)', '<var>g</var> is distance flown, <var>h</var> the guess of what is left. With <var>w</var> = 0 this is Dijkstra, with 1 it is A*, above 1 it is weighted A*.')
    panel.text('If the guess never exceeds the true remaining distance, A* returns the shortest route. The better the guess, the less it explores. Hybrid A* here uses the exact distance around the terrain, worked out once by flooding back from the goal.')
    panel.heading('Which one should you use?')
    panel.table(['Situation', 'Good choice'])([
      ['Two or three dimensions, map known', 'A* on a grid'],
      ['Turn or climb limits matter', 'Hybrid A* or a state lattice'],
      ['Many dimensions, such as robot arms', 'RRT* or PRM'],
      ['Same map, many queries', 'PRM'],
      ['Hard real-time reaction', 'Motion primitives (chapter 15)'],
    ])
    panel.rules([
      '<b>Plan in the space of the constraint that hurts.</b> This airplane needs 14 km to climb over the ridge. A planner that ignores altitude finds a route that does not exist.',
      '<b>Know what “no route” means.</b> A grid search proves it, at its resolution. A sampling planner has only run out of time.',
      '<b>Make planners repeatable.</b> Seed the random numbers. A bug you cannot replay is a bug you cannot fix.',
      '<b>Always return something flyable.</b> Set a time budget, and keep the last good route until a better one is ready.',
    ])
    panel.code('A* in full', `
open.push(h(start), start)
while (open.size) {
  const cell = open.pop()            // lowest g + w * h
  if (closed[cell]) continue
  closed[cell] = true
  if (cell === goal) return trace(cell)

  for (const next of neighbours(cell)) {
    if (closed[next] || !free(next)) continue
    const c = cost[cell] + distance(cell, next)
    if (c < cost[next]) {
      cost[next] = c; from[next] = cell
      open.push(c + weight * h(next), next)
    }
  }
}
return null                          // proof: no route exists`, 'plan/search.js')
  },
}

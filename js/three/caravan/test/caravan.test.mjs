// Flies the airplane without a browser. Needs Node 22 or later and nothing else:
//   node --test js/three/caravan/test/caravan.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEG, FT, KT, wrapPi } from '../sim/aircraft.js'
import { AIRPORTS, Terrain, rng, runwayPoint } from '../sim/world.js'
import { CSpace } from '../plan/cspace.js'
import { dubinsAll, sampleDubins } from '../plan/dubins.js'
import { pathLength, sample } from '../plan/path.js'
import { gridSearch, potentialField, prm, rrt, run, sliceProblem } from '../plan/search.js'
import { FINAL_LENGTH, planFlight, planRoute } from '../plan/trajectory.js'
import { Flight } from '../mission.js'

const FPM = 60 / FT
const terrain = new Terrain(), space = new CSpace(terrain), base = planFlight(space), { marks } = base
const flight = (options = {}) => new Flight({ terrain, space, plan: base, options })
const clear = (t) => t.after(() => { space.storms = [] })

/**
 * Check a plan against the clearance rule it was made for, between the airports. The planner looks
 * every 60 m, so a route may clip a corner of the widened margin, but never lose height over the ground.
 */
function keepsClear(plan, name = 'plan') {
  for (let s = plan.margin === undefined ? plan.marks.departure + 1700 : 0; s < plan.marks.fix - 1500; s += 50) {
    const p = sample(plan.path, s), floor = space.procedureFloor(p.n, p.e, s - plan.marks.departure, plan.marks.fix - 900 - s, plan.margin)
    const need = floor - (space.minAltitude(p.n, p.e) - space.vertical), over = p.h - terrain.height(p.n, p.e)
    assert.ok(over >= need - 1, `${name}: ${over.toFixed(0)} m above the ground at ${s} m, needs ${need.toFixed(0)}`)
    assert.ok(p.h > floor - 40, `${name}: ${(floor - p.h).toFixed(0)} m into the margin at ${s} m`)
  }
}
function landed(f, name = 'Loon Bay') {
  assert.equal(f.outcome, `Landed at ${name}`)
  const { along, right, sink } = f.report.touchdown
  assert.ok(along > 60 && along < 600, `touched down ${along.toFixed(0)} m past the threshold`)
  assert.ok(Math.abs(right) < 7, `touched down ${right.toFixed(1)} m off the centreline`)
  assert.ok(sink * FPM < 400, `touched down at ${(sink * FPM).toFixed(0)} fpm`)
}

test('every Dubins word ends exactly on the goal pose, shortest first', () => {
  const r = rng(5)
  for (let k = 0; k < 200; k++) {
    const pose = () => ({ n: r() * 8000, e: r() * 8000, psi: r() * 2 * Math.PI }), a = pose(), b = pose(), all = dubinsAll(a, b, 1200)
    assert.ok(all.length >= 2)
    all.forEach((sol, i) => {
      const end = sampleDubins(sol, 20).at(-1)
      assert.ok(Math.hypot(end.n - b.n, end.e - b.e) < 1 && Math.abs(wrapPi(end.psi - b.psi)) < 1e-3, `${sol.word} misses the goal`)
      if (i) assert.ok(sol.length >= all[i - 1].length)
    })
    assert.ok(all[0].length >= Math.hypot(a.n - b.n, a.e - b.e) - 1e-6)
  }
})

test('A* finds the same length as Dijkstra with less work, and the others find a way too', () => {
  const start = runwayPoint(AIRPORTS.kestrel, 2800), goal = runwayPoint(AIRPORTS.loon, -FINAL_LENGTH - 900), map = () => sliceProblem(space, start, goal, 4500 * FT)
  const dijkstra = run(gridSearch(map(), { weight: 0 })), astar = run(gridSearch(map())), weighted = run(gridSearch(map(), { weight: 2 }))
  assert.ok(Math.abs(pathLength(astar.path) - pathLength(dijkstra.path)) < 1)
  assert.ok(astar.expanded < dijkstra.expanded / 3)
  assert.ok(weighted.expanded < astar.expanded && pathLength(weighted.path) <= 2 * pathLength(astar.path))
  for (const [name, search] of Object.entries({ prm: prm(map()), rrt: rrt(map()), rrtStar: rrt(map(), { star: true }), field: potentialField(map()) })) assert.ok(run(search).path, `${name} found no route`)
})

test('the planned route keeps its terrain clearance', () => {
  keepsClear(base)
})

test('a new route planned in the air keeps it too, or is refused', (t) => {
  clear(t)
  let found = 0
  for (let s = marks.departure + 3000; s < marks.topOfDescent; s += 1500) for (const cruise of [4500, 5500, 6500]) {
    const a = sample(base.path, s), p = sample(base.path, Math.min(s + 8500, marks.fix - 7000))
    space.storms = [{ n: p.n, e: p.e, radius: 1500 }]
    const plan = planRoute({ space, from: { n: a.n, e: a.e, h: a.h, psi: a.psi }, margin: space.marginAt(a.n, a.e, a.h), options: { cruise: cruise * FT } })
    if (!plan.path) continue
    found++
    keepsClear(plan, `from ${s.toFixed(0)} m at ${cruise} ft`)
  }
  assert.ok(found > 10)
})

test('flies from takeoff to landing on estimated state', () => {
  const f = flight(); f.start(); f.run(2500)
  landed(f)
  assert.ok(f.report.minClearance > 300)
  assert.ok(f.report.navError < 10)
  assert.ok(f.report.minStallMargin > 1.15)
})

test('lands in a 20 kt crosswind from either side', () => {
  for (const from of [65, 245]) { const f = flight({ wind: 20 * KT, from: from * DEG, gust: 1.2 }); f.startAt(marks.fix - 300, 'approach', { ias: 100, flap: 10, power: 0.35 }); f.run(600); landed(f) }
})

test('goes around from a bad approach or a blocked runway, then lands', () => {
  const bad = flight(); bad.startAt(marks.fix + 2350, 'final', { ias: 118, flap: 10, power: 0.3, right: 150, up: 75 }); bad.run(1200)
  assert.equal(bad.report.goArounds, 1); landed(bad)
  const blocked = flight(); blocked.startAt(marks.fix - 300, 'approach', { ias: 100, flap: 10, power: 0.35 }); blocked.run(10); blocked.runwayBlocked = true; blocked.run(1200)
  assert.equal(blocked.report.goArounds, 1); landed(blocked)
})

test('gets around storms without hitting the ground', (t) => {
  clear(t)
  for (const s0 of [marks.topOfClimb - 9000, marks.topOfClimb - 5000, marks.topOfClimb + 500, marks.topOfClimb + 2800]) {
    space.storms = []
    const f = flight(), climbing = s0 < marks.topOfClimb
    f.startAt(s0, climbing ? 'climb' : 'cruise', { ias: climbing ? 104 : 138, power: 0.8 }); f.run(10)
    const p = sample(base.path, Math.min(f.guidance.s + 8500, marks.fix - 7000))
    space.storms = [{ n: p.n, e: p.e, radius: 1500 }]
    let inside = false
    f.run(2000, (q) => { inside ||= !!space.inStorm(q.s.n, q.s.e, -space.lateral); return false })
    assert.match(f.outcome, /^Landed at/); assert.ok(!inside, 'flew into the storm'); assert.ok(f.report.minClearance > 250)
  }
})

test('keeps clear of traffic from any direction', () => {
  for (const angle of [100, -90, 180, -150]) {
    const f = flight(); f.startAt(marks.topOfClimb - 7000, 'climb', { ias: 104, power: 0.85 }); f.run(15); f.addTraffic(45, angle * DEG); f.run(2000)
    assert.ok(f.traffic.closest >= 1, `${angle}°: ${f.traffic.closest.toFixed(2)}`); landed(f)
  }
})

test('after an engine failure at lift-off it stops or lands ahead, wings level', () => {
  for (let at = 10; at <= 34; at += 2) {
    const f = flight(); f.start(); f.run(at); f.report.maxBank = 0; f.failEngine(); f.run(200)
    assert.equal(f.phase, 'stopped', `at ${at} s: ${f.outcome}`)
    assert.ok(f.report.maxBank < 10 * DEG, `at ${at} s: banked ${(f.report.maxBank / DEG).toFixed(0)}°`)
    if (f.report.touchdown) assert.ok(f.report.touchdown.sink * FPM < 500, `at ${at} s: ${(f.report.touchdown.sink * FPM).toFixed(0)} fpm`)
  }
})

test('glides to a landing when the engine fails en route', () => {
  for (const at of [80, 200, 350, 500, 650]) { const f = flight(); f.start(); f.run(at); f.failEngine(); f.run(1500); assert.equal(f.phase, 'stopped', `at ${at} s: ${f.outcome}`) }
})

test('40 approaches with random wind and sensor errors all touch down within limits', () => {
  for (let i = 0; i < 40; i++) {
    const r = rng(1000 + i * 17); r(); r()
    const f = flight({ wind: r() * 25 * KT, from: AIRPORTS.loon.heading + (r() - 0.5) * Math.PI, gust: 1.2, seed: i + 1 })
    f.startAt(marks.fix - 300, 'approach', { ias: 97 + 6 * r(), flap: 10, power: 0.35, right: 60 * (r() - 0.5), up: 20 * (r() - 0.5) }); f.run(600)
    landed(f)
  }
})

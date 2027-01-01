// Hybrid A*: search over position AND heading using arcs the airplane can fly, with an altitude
// budget. The result needs no repair, which is why this is the planner the mission uses.
import { wrapPi, wrap2Pi } from '../sim/aircraft.js'
import { dubins, sampleDubins } from './dubins.js'
import { Heap, gridOf } from './search.js'

const PARTS = 10 // collision checks along each motion primitive

/**
 * Highest altitude the airplane can have reached after flying `s` metres and still be able to
 * descend to the goal over the remaining `r` metres.
 */
export function altitudeBudget(q, s, r) {
  return Math.min(q.cruise, q.start.h + q.climb * s, q.goal.h + q.descent * r)
}

/**
 * query: { space, start: {n,e,h,psi}, goal: {n,e,h,psi}, radius, cruise, climb, descent, ignoreClimb, margin }
 */
export function* hybridAStar(query, { arc = 700, bins = 24, turnCost = 0.12, cell = 350, limit = 20000 } = {}) {
  const { space, start, goal, radius } = query
  const q = query.ignoreClimb ? { ...query, climb: Infinity, descent: Infinity } : query
  const ok = (n, e, s, r) => {
    if (!space.inBounds(n, e) || space.inStorm(n, e)) return false
    // Climb-out and approach corridors are surveyed separately; only require clearance beyond them
    // (a replan in the air gets no such favour at its start: it says what margin it has)
    if ((query.margin === undefined && Math.hypot(n - start.n, e - start.e) < 1600) || Math.hypot(n - goal.n, e - goal.e) < 1600) return true
    return space.procedureFloor(n, e, s, r, query.margin) <= altitudeBudget(q, s, r)
  }

  // Heuristic: exact holonomic distance to the goal around the terrain, from one Dijkstra flood
  const grid = gridOf({ bounds: { e0: -24000, e1: 24000, n0: -16000, n1: 16000 }, cell: 400 })
  const toGo = new Float32Array(grid.nx * grid.ny).fill(Infinity)
  {
    const open = new Heap(), g0 = grid.index(goal)
    toGo[g0] = 0; open.push(0, g0)
    while (open.size) {
      const k = open.pop(), i = k % grid.nx, j = (k - i) / grid.nx
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        const x = i + a, y = j + b
        if ((!a && !b) || x < 0 || y < 0 || x >= grid.nx || y >= grid.ny) continue
        const m = y * grid.nx + x, c = toGo[k] + 400 * Math.hypot(a, b)
        if (c >= toGo[m] - 1e-3) continue
        const pt = grid.point(m)
        if (!ok(pt.n, pt.e, Infinity, c)) continue
        toGo[m] = c; open.push(c, m)
      }
    }
  }
  const remaining = (p) => toGo[grid.index(p)]

  const key = (p) => `${Math.round(p.n / cell)},${Math.round(p.e / cell)},${Math.round(wrap2Pi(p.psi) / (2 * Math.PI) * bins) % bins}`
  const closed = new Set(), open = new Heap()
  const root = { n: start.n, e: start.e, psi: start.psi, g: 0, s: 0, parent: null, k: 0 }
  open.push(remaining(root), root)
  let expanded = 0
  const curvatures = [0, 0.5, -0.5, 1, -1]
  while (open.size && expanded < limit) {
    const c = open.pop(), id = key(c)
    if (closed.has(id)) continue
    closed.add(id); expanded++

    // Every few expansions, try to finish with one Dubins curve straight onto the goal pose
    const left = Math.hypot(c.n - goal.n, c.e - goal.e)
    if (expanded % 4 === 1 || left < 6000) {
      const shot = dubins(c, goal, radius)
      if (shot && shot.length < remaining(c) * 1.35 + 2.2 * radius) {
        const pts = sampleDubins(shot, 60)
        if (pts.every((p, i) => ok(p.n, p.e, c.s + i * 60, shot.length - i * 60))) {
          const chain = []
          for (let a = c; a; a = a.parent) chain.push(a)
          chain.reverse()
          const path = [{ n: start.n, e: start.e, psi: start.psi }]
          for (let i = 1; i < chain.length; i++) path.push(...chain[i].pts)
          // Now the distance to go is known exactly, so check the descent along the whole route once more
          const total = c.s + shot.length, part = arc / PARTS
          if (path.every((p, i) => i === 0 || ok(p.n, p.e, i * part, total - i * part))) {
            path.push(...pts.slice(1))
            return { path, expanded, length: total }
          }
        }
      }
    }

    const edges = []
    for (const u of curvatures) {
      const kappa = u / radius, pts = []
      let { n, e, psi } = c, blocked = false
      const ds = arc / PARTS
      for (let i = 1; i <= PARTS; i++) {
        psi += kappa * ds / 2
        n += ds * Math.cos(psi); e += ds * Math.sin(psi)
        psi += kappa * ds / 2
        // The flood distance stands in for the distance to go, which limits how high the airplane can still be here
        const left = remaining({ n, e })
        if (!ok(n, e, c.s + i * ds, Number.isFinite(left) ? left : remaining(c))) { blocked = true; break }
        pts.push({ n, e, psi: wrapPi(psi) })
      }
      if (blocked) continue
      const child = { n, e, psi, k: u, parent: c, pts, s: c.s + arc, g: c.g + arc * (1 + turnCost * Math.abs(u)) + (u !== c.k ? 40 : 0) }
      const h = remaining(child)
      if (!Number.isFinite(h) || closed.has(key(child))) continue
      open.push(child.g + h, child)
      edges.push(pts)
    }
    yield { expanded, edges, from: c }
  }
  return { path: null, expanded, note: expanded < limit ? 'No route satisfies the terrain, climb and turn limits together.' : `Gave up after ${limit.toLocaleString('en-US')} nodes without finding a route.` }
}

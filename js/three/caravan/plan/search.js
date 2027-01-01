// Route search at a fixed altitude. Every planner is a generator: it yields while it explores, so
// the page can animate the same code that the tests run to completion.
//
// problem: { start, goal, free(n, e), segmentFree(a, b), clearance(n, e), bounds, cell }
// A planner returns { path: [{n, e}] | null, expanded, note }
import { rng } from '../sim/world.js'
import { clamp } from '../sim/aircraft.js'

const dist = (a, b) => Math.hypot(a.n - b.n, a.e - b.e)

export class Heap {
  constructor() { this.k = []; this.v = [] }
  get size() { return this.k.length }
  push(key, value) {
    const { k, v } = this
    let i = k.length
    k.push(key); v.push(value)
    while (i > 0) {
      const p = (i - 1) >> 1
      if (k[p] <= key) break
      k[i] = k[p]; v[i] = v[p]; i = p
    }
    k[i] = key; v[i] = value
  }
  pop() {
    const { k, v } = this, top = v[0], key = k.pop(), value = v.pop(), len = k.length
    if (len) {
      let i = 0
      for (;;) {
        let c = 2 * i + 1
        if (c >= len) break
        if (c + 1 < len && k[c + 1] < k[c]) c++
        if (k[c] >= key) break
        k[i] = k[c]; v[i] = v[c]; i = c
      }
      k[i] = key; v[i] = value
    }
    return top
  }
}

export const gridOf = (p) => {
  const { bounds: b, cell } = p
  const nx = Math.floor((b.e1 - b.e0) / cell) + 1, ny = Math.floor((b.n1 - b.n0) / cell) + 1
  return {
    nx, ny,
    index: (q) => clamp(Math.round((q.n - b.n0) / cell), 0, ny - 1) * nx + clamp(Math.round((q.e - b.e0) / cell), 0, nx - 1),
    point: (k) => ({ n: b.n0 + Math.floor(k / nx) * cell, e: b.e0 + (k % nx) * cell }),
  }
}

const NEIGHBOURS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]

/** Dijkstra (weight 0), A* (weight 1) and weighted A* (weight > 1) are one algorithm. */
export function* gridSearch(p, { weight = 1 } = {}) {
  const g = gridOf(p), size = g.nx * g.ny
  const cost = new Float32Array(size).fill(Infinity), from = new Int32Array(size).fill(-1), closed = new Uint8Array(size)
  const startId = g.index(p.start), goalId = g.index(p.goal), goal = g.point(goalId)
  const open = new Heap()
  const h = (k) => weight * dist(g.point(k), goal)
  cost[startId] = 0
  open.push(h(startId), startId)
  let expanded = 0
  while (open.size) {
    const k = open.pop()
    if (closed[k]) continue
    closed[k] = 1; expanded++
    yield { cell: k, cost: cost[k], expanded }
    if (k === goalId) {
      const ids = []
      for (let q = k; q !== -1; q = from[q]) ids.push(q)
      const path = [p.start, ...ids.reverse().map(g.point), p.goal].map(({ n, e }) => ({ n, e }))
      return { path, expanded }
    }
    const i = k % g.nx, j = (k - i) / g.nx
    for (const [a, b] of NEIGHBOURS) {
      const x = i + a, y = j + b
      if (x < 0 || y < 0 || x >= g.nx || y >= g.ny) continue
      const q = y * g.nx + x
      if (closed[q]) continue
      const pt = g.point(q)
      if (q !== goalId && !p.free(pt.n, pt.e)) continue
      const c = cost[k] + p.cell * Math.hypot(a, b)
      if (c < cost[q] - 1e-3) { cost[q] = c; from[q] = k; open.push(c + h(q), q) }
    }
  }
  return { path: null, expanded, note: 'The search ran out of open cells, which proves there is no route at this altitude.' }
}

/** Probabilistic roadmap: scatter samples, join neighbours, then search the graph. */
export function* prm(p, { samples = 900, neighbours = 10, seed = 3 } = {}) {
  const random = rng(seed), b = p.bounds, nodes = [p.start, p.goal]
  let tries = 0
  while (nodes.length < samples && tries++ < samples * 20) {
    const q = { n: b.n0 + random() * (b.n1 - b.n0), e: b.e0 + random() * (b.e1 - b.e0) }
    if (!p.free(q.n, q.e)) continue
    nodes.push(q)
    yield { point: q, expanded: nodes.length }
  }
  const links = nodes.map(() => [])
  for (let i = 0; i < nodes.length; i++) {
    const near = nodes.map((q, j) => [dist(nodes[i], q), j]).sort((x, y) => x[0] - y[0]).slice(1, neighbours + 1)
    for (const [d, j] of near) {
      if (links[i].some((l) => l[1] === j) || !p.segmentFree(nodes[i], nodes[j])) continue
      links[i].push([d, j]); links[j].push([d, i])
      yield { edge: [nodes[i], nodes[j]], expanded: nodes.length }
    }
  }
  const cost = nodes.map(() => Infinity), from = nodes.map(() => -1), open = new Heap()
  cost[0] = 0; open.push(dist(p.start, p.goal), 0)
  while (open.size) {
    const i = open.pop()
    if (i === 1) {
      const path = []
      for (let q = 1; q !== -1; q = from[q]) path.push({ n: nodes[q].n, e: nodes[q].e })
      return { path: path.reverse(), expanded: nodes.length }
    }
    for (const [d, j] of links[i]) if (cost[i] + d < cost[j] - 1e-6) {
      cost[j] = cost[i] + d; from[j] = i; open.push(cost[j] + dist(nodes[j], p.goal), j)
    }
  }
  return { path: null, expanded: nodes.length, note: 'The roadmap did not connect. More samples may find a way through; sampling can never prove there is none.' }
}

/** RRT, or RRT* when `star` is set: choose the cheapest nearby parent, then rewire neighbours. */
export function* rrt(p, { star = false, step = 1100, goalBias = 0.08, iterations = star ? 2600 : 6000, seed = 11 } = {}) {
  const random = rng(seed), b = p.bounds
  const nodes = [{ n: p.start.n, e: p.start.e, parent: -1, cost: 0 }]
  let best = -1, found = 0
  const total = (i) => nodes[i].cost + dist(nodes[i], p.goal)
  const trace = (i) => {
    const path = [{ n: p.goal.n, e: p.goal.e }]
    for (; i !== -1; i = nodes[i].parent) path.push({ n: nodes[i].n, e: nodes[i].e })
    return path.reverse()
  }
  for (let it = 0; it < iterations; it++) {
    const q = random() < goalBias ? p.goal : { n: b.n0 + random() * (b.n1 - b.n0), e: b.e0 + random() * (b.e1 - b.e0) }
    let near = 0, nd = Infinity
    for (let i = 0; i < nodes.length; i++) { const d = dist(nodes[i], q); if (d < nd) { nd = d; near = i } }
    if (nd < 1) continue
    const u = Math.min(1, step / nd), from = nodes[near]
    const x = { n: from.n + (q.n - from.n) * u, e: from.e + (q.e - from.e) * u, parent: near, cost: 0 }
    if (!p.segmentFree(from, x)) { if (it % 8 === 0) yield { expanded: nodes.length }; continue }
    x.cost = from.cost + dist(from, x)
    const id = nodes.length, removed = []
    if (star) {
      const radius = Math.min(3400, 11000 * Math.sqrt(Math.log(id + 1) / (id + 1)))
      const around = []
      for (let i = 0; i < nodes.length; i++) if (dist(nodes[i], x) < radius) around.push(i)
      for (const i of around) {
        const c = nodes[i].cost + dist(nodes[i], x)
        if (c < x.cost - 1e-6 && p.segmentFree(nodes[i], x)) { x.parent = i; x.cost = c }
      }
      nodes.push(x)
      for (const i of around) {
        const c = x.cost + dist(nodes[i], x)
        if (c < nodes[i].cost - 1e-6 && p.segmentFree(x, nodes[i])) {
          removed.push(i)
          const gain = nodes[i].cost - c
          nodes[i].parent = id
          const queue = [i]
          while (queue.length) {
            const k = queue.pop()
            nodes[k].cost -= gain
            for (let m = 0; m < nodes.length; m++) if (nodes[m].parent === k) queue.push(m)
          }
        }
      }
    } else nodes.push(x)
    let improved = null
    if (dist(x, p.goal) < step && p.segmentFree(x, p.goal) && (best < 0 || total(id) < total(best))) {
      best = id; found++
      if (!star) return { path: trace(id), expanded: nodes.length, tree: nodes }
      improved = trace(id)
    }
    yield { expanded: nodes.length, tree: nodes, rewired: removed.length, improved }
  }
  if (best >= 0) return { path: trace(best), expanded: nodes.length, tree: nodes }
  return { path: null, expanded: nodes.length, tree: nodes, note: 'No connection inside the iteration budget. That is not proof that no route exists.' }
}

/** Artificial potential field: slide downhill towards the goal, pushed away by obstacles. */
export function* potentialField(p, { attract = 1, repel = 2.6, influence = 2600, step = 120, iterations = 1400 } = {}) {
  let q = { n: p.start.n, e: p.start.e }
  const path = [q], rays = 24
  for (let i = 0; i < iterations; i++) {
    const d = dist(q, p.goal)
    if (d < step * 2) return { path: [...path, { n: p.goal.n, e: p.goal.e }], expanded: i }
    let fn = attract * (p.goal.n - q.n) / d, fe = attract * (p.goal.e - q.e) / d
    for (let k = 0; k < rays; k++) {
      const t = k / rays * 2 * Math.PI, cn = Math.cos(t), ce = Math.sin(t)
      for (let r = 200; r <= influence; r += 200) {
        if (p.free(q.n + r * cn, q.e + r * ce)) continue
        const push = repel * (1 / r - 1 / influence) * 400 / rays * 6
        fn -= push * cn; fe -= push * ce
        break
      }
    }
    const m = Math.hypot(fn, fe) || 1
    const next = { n: q.n + step * fn / m, e: q.e + step * fe / m }
    q = p.free(next.n, next.e) ? next : { n: q.n - step * fe / m, e: q.e + step * fn / m }
    path.push(q)
    yield { point: q, expanded: i + 1, trail: path }
    if (path.length > 160 && dist(q, path[path.length - 150]) < step * 12) {
      return { path: null, trail: path, expanded: i + 1, note: 'Stuck in a local minimum: the pull of the goal and the push of the ridge cancel out.' }
    }
  }
  return { path: null, trail: path, expanded: iterations, note: 'The field never reached the goal.' }
}

export function run(generator) {
  let r = generator.next()
  while (!r.done) r = generator.next()
  return r.value
}

/** Problem definition for the planners above on one altitude slice of a configuration space. */
export function sliceProblem(space, start, goal, altitude, cell = 400) {
  const near = (q, n, e) => Math.hypot(q.n - n, q.e - e) < 1500
  // The endpoints sit in climb and approach corridors, so terrain clearance is not required right there
  const free = (n, e) => space.inBounds(n, e) && !space.inStorm(n, e)
    && (space.minAltitude(n, e) <= altitude || near(start, n, e) || near(goal, n, e))
  return {
    start, goal, cell, free,
    bounds: { e0: -24000 + 400, e1: 24000 - 400, n0: -16000 + 400, n1: 16000 - 400 },
    segmentFree(a, b) {
      const L = dist(a, b), k = Math.max(1, Math.ceil(L / 140))
      for (let i = 0; i <= k; i++) { const u = i / k; if (!free(a.n + (b.n - a.n) * u, a.e + (b.e - a.e) * u)) return false }
      return true
    },
  }
}

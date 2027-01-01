// The course, in order. Each chapter exports { id, part, name, title, setup(ctx) }.
import loop from './loop.js'
import frames from './frames.js'
import limits from './limits.js'
import sensors from './sensors.js'
import estimation from './estimation.js'
import cspace from './cspace.js'
import search from './search.js'
import dubins from './dubins.js'
import smoothing from './smoothing.js'
import trajectory from './trajectory.js'
import following from './following.js'
import attitude from './attitude.js'
import energy from './energy.js'
import runway from './runway.js'
import contingency from './contingency.js'
import prove from './prove.js'

export const CHAPTERS = [
  loop, frames, limits, // the airplane
  sensors, estimation, // navigation
  cspace, search, dubins, smoothing, trajectory, following, // guidance
  attitude, energy, // control
  runway, contingency, prove, // operations
]

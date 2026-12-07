/**
 * Collision resolvers checked against every collision in the pooltool
 * fixtures, in isolation from detection: each involved ball's last recorded
 * state is evolved to the event time, resolved, and compared with pooltool's
 * post-event state. Runs on the default-model fixtures and on the ones made
 * with Mathavan's ball-ball and cushion models.
 */
import { describe, expect, it } from "vitest"
import { evolve, MotionState, type BallState } from "../src/motion.ts"
import { MIN_DIST, resolveBallBall } from "../src/resolve/ball-ball.ts"
import { resolveCircularCushion, resolveLinearCushion, restitution } from "../src/resolve/cushion.ts"
import { DEFAULT_BALL_PARAMS, DEFAULT_MODEL_CONFIG } from "../src/params.ts"
import { resolvePocket } from "../src/resolve/pocket.ts"
import { resolveStickBall } from "../src/resolve/stick-ball.ts"
import { stateError, toCueSpecs, toModelConfig, toParams, toState, toTable } from "./support/fixture-convert.ts"
import { loadFixtures, type FixtureEvent, type FixtureFile } from "./support/pooltool-fixtures.ts"

interface Stat { n: number; worst: number; where: string; failures: string[] }

function check(files: FixtureFile[], tolerance: number): Map<string, Stat> {
const stats = new Map<string, Stat>()
for (const file of files) {
  const table = toTable(file)
  const config = toModelConfig(file)
  const linear = new Map(table.linear.map((c) => [c.id, c]))
  const circular = new Map(table.circular.map((c) => [c.id, c]))
  const pockets = new Map(table.pockets.map((p) => [p.id, p]))
  for (const shot of file.shots) {
    const params = new Map(shot.balls.map((b) => [b.id, toParams(b.params)]))
    const last = new Map<string, { t: number; state: BallState }>(shot.balls.map((b) => [b.id, { t: 0, state: toState(b) }]))
    const at = (id: string, t: number) => {
      const l = last.get(id)!
      return evolve(l.state, params.get(id)!, t - l.t)
    }
    for (const e of shot.events) {
      const got = resolveEvent(e)
      if (got) {
        const st = stats.get(e.type) ?? { n: 0, worst: 0, where: "", failures: [] }
        for (const [id, s] of Object.entries(got)) {
          const err = stateError(s, toState(e.states[id]!))
          st.n++
          if (err > st.worst) {
            st.worst = err
            st.where = `${file.category}/${shot.name} t=${e.time}`
          }
          if (err > tolerance || s.s !== e.states[id]!.s) st.failures.push(`${file.category}/${shot.name} ${e.type} t=${e.time} ${id}: err ${err}, state ${s.s} vs ${e.states[id]!.s}`)
        }
        stats.set(e.type, st)
      }
      for (const [id, s] of Object.entries(e.states)) last.set(id, { t: e.time, state: toState(s) })
    }

    function resolveEvent(e: FixtureEvent): Record<string, BallState> | null {
      const [a, b] = e.ids as [string, string]
      switch (e.type) {
        case "stick_ball":
          return { [b]: resolveStickBall(at(b, e.time), params.get(b)!, shot.cue, toCueSpecs(shot.cue.specs), config.stickBall) }
        case "ball_ball": {
          const [s1, s2] = resolveBallBall(at(a, e.time), at(b, e.time), params.get(a)!, params.get(b)!, config.ballBall)
          return { [a]: s1, [b]: s2 }
        }
        case "ball_linear_cushion":
          return { [a]: resolveLinearCushion(at(a, e.time), linear.get(b)!, params.get(a)!, config.cushion) }
        case "ball_circular_cushion":
          return { [a]: resolveCircularCushion(at(a, e.time), circular.get(b)!, params.get(a)!, config.cushion) }
        case "ball_pocket":
          return { [a]: resolvePocket(pockets.get(b)!) }
        default:
          return null
      }
    }
  }
}

return stats
}

const sets = [
  { name: "default models", files: loadFixtures(), tolerance: 1e-8 },
  { name: "Mathavan models", files: loadFixtures("mathavan"), tolerance: 1e-8 },
]

for (const set of sets) {
  describe(`collision resolvers vs pooltool fixtures (${set.name})`, () => {
    const stats = check(set.files, set.tolerance)
    for (const type of ["stick_ball", "ball_ball", "ball_linear_cushion", "ball_circular_cushion", "ball_pocket"]) {
      it(type, () => {
        const st = stats.get(type)!
        console.log(`${set.name} ${type}: ${st.n} states, worst relative error ${st.worst.toExponential(2)} (${st.where}), failures ${st.failures.length}`)
        expect(st.n).toBeGreaterThan(0)
        expect(st.failures.slice(0, 8)).toEqual([])
      })
    }
  })
}

describe("cushion restitution falloff", () => {
  const p = { ...DEFAULT_BALL_PARAMS, e_c: 0.9 }
  const n: [number, number, number] = [0, 0.8, 0.6] // tilted, cushion to ball
  const cfg = (k: number) => ({ ...DEFAULT_MODEL_CONFIG.cushion, restitutionFalloff: k })

  it("k = 0 keeps e_c (pooltool)", () => {
    expect(restitution([0, -3, 0], n, p, cfg(0))).toBe(0.9)
  })

  it("is e_c / (1 + k v) with v the speed into the cushion in the table plane", () => {
    expect(restitution([5, -2, -1], n, p, cfg(0.1))).toBeCloseTo(0.9 / 1.2, 14)
    // Moving away or along the rail: a gentle touch.
    expect(restitution([5, 2, 0], n, p, cfg(0.1))).toBe(0.9)
  })
})

describe("compliant (Stronge) ball–ball", () => {
  const p = DEFAULT_BALL_PARAMS
  const R = p.R
  const config = (model: "stronge" | "frictional_inelastic", a = 0.2) => ({ ...DEFAULT_MODEL_CONFIG.ballBall, model, friction: { a, b: 0, c: 0 }, omegaRatio: 1.53 })
  // A stun cue ball moving +y into a ball cut 30° to the right.
  const cut = Math.PI / 6
  const n: [number, number, number] = [Math.sin(cut), Math.cos(cut), 0]
  const d = 2 * R + MIN_DIST // already at contact, so the balls aren't moved
  const cue = { r: [0, 0, R] as [number, number, number], v: [0, 1, 0] as [number, number, number], w: [0, 0, 0] as [number, number, number], s: MotionState.sliding }
  const ob = { r: [d * n[0], d * n[1], R] as [number, number, number], v: [0, 0, 0] as [number, number, number], w: [0, 0, 0] as [number, number, number], s: MotionState.stationary }

  it("conserves linear momentum and angular momentum about the contact", () => {
    const [c, o] = resolveBallBall(cue, ob, p, p, config("stronge"), true)
    for (let i = 0; i < 3; i++) expect(c.v[i]! + o.v[i]!).toBeCloseTo(cue.v[i]!, 12)
    // Each ball's angular momentum about the contact point: I w + m (r − contact) × v.
    const I = 0.4 * p.m * R * R
    const contact = [(c.r[0] + o.r[0]) / 2, (c.r[1] + o.r[1]) / 2, R]
    const L = (b: typeof c) => b.w[2] * I + p.m * ((b.r[0] - contact[0]!) * b.v[1] - (b.r[1] - contact[1]!) * b.v[0])
    // (To 1e-5: the impulses act at R from each center, the balls sit MIN_DIST apart.)
    expect((L(c) + L(o)) / L(cue)).toBeCloseTo(1, 4)
  })

  it("matches rigid balls in gross slip up to Stronge's (1 + e)/2 normal impulse vs pooltool's e", () => {
    const sideways = (model: "stronge" | "frictional_inelastic") => resolveBallBall(cue, ob, p, p, config(model, 0.01), true)[1].v
    const t: [number, number] = [-n[1], n[0]]
    const s = sideways("stronge"), r = sideways("frictional_inelastic")
    expect((s[0] * t[0] + s[1] * t[1]) / (r[0] * t[0] + r[1] * t[1])).toBeCloseTo((1 + p.e_b) / 2 / p.e_b, 10)
  })

  it("with friction high enough to stick, throws more than rigid balls can", () => {
    const throwOf = (model: "stronge" | "frictional_inelastic") => {
      const v = resolveBallBall(cue, ob, p, p, config(model), true)[1].v
      return Math.atan2(n[0] * v[1] - n[1] * v[0], n[0] * v[0] + n[1] * v[1])
    }
    expect(Math.tan(throwOf("frictional_inelastic"))).toBeCloseTo((2 * Math.tan(cut)) / (7 * (1 + p.e_b)), 10)
    expect(throwOf("stronge")).toBeGreaterThan(1.4 * throwOf("frictional_inelastic"))
  })
})

/**
 * The physics against published measurements (test/measured/data.ts). These
 * hold the fitted parameters to what they were fitted for, and pin the
 * agreement we have elsewhere, so a model change that moves us away from
 * real balls fails here. `node test/measured-report.ts` prints the full
 * comparison and refits.
 */
import { describe, expect, it } from "vitest"
import { DEFAULT_BALL_PARAMS as P, DEFAULT_MODEL_CONFIG as C, MEASURED_BALL_PARAMS, MEASURED_MODEL_CONFIG, type ModelConfig } from "../src/params.ts"
import { CLOTH_FRICTION } from "./measured/data.ts"
import { ballBallSpeeds, cushionRebound, maxAbs, railAngles, rms, snooker, throwInches } from "./measured/residuals.ts"
import { inPerYd } from "./measured/experiments.ts"

const cushion = (model: "stronge" | "mathavan", base: ModelConfig = C): ModelConfig => ({ ...base, cushion: { ...base.cushion, model } })
const withFalloff = (model: "stronge" | "mathavan", restitutionFalloff: number): ModelConfig => ({ ...C, cushion: { ...C.cushion, model, restitutionFalloff } })
type BallModel = ModelConfig["ballBall"]["model"]
const ballBall = (model: BallModel, base: ModelConfig = C): ModelConfig => ({ ...base, ballBall: { ...base.ballBall, model } })

describe("rail rebound angles (pool; Alciatore & Jewett, TP B.11)", () => {
  for (const model of ["stronge", "mathavan"] as const) {
    it(`${model}: with the fitted cushion, the angles once the ball stops curving are within 1° RMS (1.7° max)`, () => {
      const { effective } = railAngles({ p: MEASURED_BALL_PARAMS[model], config: cushion(model, MEASURED_MODEL_CONFIG) })
      expect(rms(effective)).toBeLessThan(0.8)
      expect(maxAbs(effective)).toBeLessThan(1.7)
    })
  }

  it("the fit is better than pooltool's defaults for both models", () => {
    for (const model of ["stronge", "mathavan"] as const) {
      const fitted = rms(railAngles({ p: MEASURED_BALL_PARAMS[model], config: cushion(model, MEASURED_MODEL_CONFIG) }).effective)
      const pooltool = rms(railAngles({ p: P, config: cushion(model) }).effective)
      expect(fitted, model).toBeLessThan(pooltool)
    }
  })
})

describe("cushion rebound speed (snooker; Mathavan 2009)", () => {
  const snookerFit = { p: snooker({ ...P, e_c: 1, f_c: 0.059 }), config: withFalloff("mathavan", MEASURED_MODEL_CONFIG.cushion.restitutionFalloff) }

  it("mathavan: restitution falling with speed (the game's falloff) follows the measured curve within 0.04 m/s RMS", () => {
    expect(rms(cushionRebound(snookerFit))).toBeLessThan(0.04)
  })

  it("a constant restitution can't: its best fit misses by 0.1 m/s RMS", () => {
    const constant = rms(cushionRebound({ p: snooker({ ...P, e_c: 0.91, f_c: 0.149 }), config: withFalloff("mathavan", 0) }))
    expect(constant).toBeGreaterThan(0.095)
    // The measured curve keeps 95% of the speed at 1 m/s and 80% at 3.5 m/s.
    const ratio = (v: number) => cushionRebound(snookerFit).find((c) => c.label === `${v} m/s`)!
    expect(ratio(1).predicted / 1 - ratio(3.5).predicted / 3.5).toBeGreaterThan(0.1)
  })
})

describe("ball–ball (snooker; Mathavan 2009, Table I)", () => {
  it("speeds once both balls roll again are within 0.045 m/s RMS, for both models and both throw frictions", () => {
    for (const model of ["frictional_inelastic", "mathavan", "stronge"] as const) for (const base of [C, MEASURED_MODEL_CONFIG]) {
      const cs = ballBallSpeeds({ p: snooker(P), config: ballBall(model, base) })
      // 0.036 with pooltool's throw friction, 0.040 with the fitted one.
      expect(rms(cs), model).toBeLessThan(0.045)
      // The worst is one shot whose cue ball the paper's own theory also misses by 12%.
      expect(maxAbs(cs), model).toBeLessThan(0.11)
    }
  })
})

describe("cloth (snooker; Mathavan 2009)", () => {
  it("sliding friction is within the measured range", () => {
    expect(P.u_s).toBeGreaterThanOrEqual(CLOTH_FRICTION.sliding[0])
    expect(P.u_s).toBeLessThanOrEqual(CLOTH_FRICTION.sliding[1])
  })
})

describe("throw (pool; Colenso, in Alciatore TP B.3)", () => {
  it("the game's compliant contact and fitted friction bring the 18 throws within 0.55 in/yd RMS", () => {
    expect(rms(throwInches({ p: P, config: MEASURED_MODEL_CONFIG }))).toBeLessThan(0.55)
  })

  it("the rigid models with the same friction: within 0.7 in/yd (pooltool's friction: over 1.7)", () => {
    for (const model of ["frictional_inelastic", "mathavan"] as const) {
      expect(rms(throwInches({ p: P, config: ballBall(model, MEASURED_MODEL_CONFIG) })), model).toBeLessThan(0.7)
      expect(rms(throwInches({ p: P, config: ballBall(model) })), model).toBeGreaterThan(1.7)
    }
  })

  /** The rigid-ball limit on a stun shot, in/yd: the surfaces stop sliding; the object ball's sideways speed is v sin(cut) / 7, its speed along the line (1 + e_b) v cos(cut) / 2. */
  const limit = (cut: number) => inPerYd((Math.atan((2 * Math.tan((cut * Math.PI) / 180)) / (7 * (1 + P.e_b))) * 180) / Math.PI)
  const stun = (config: ModelConfig) => throwInches({ p: P, config }).filter((c) => c.label.endsWith(" 0% E"))

  it("rigid balls never exceed tan(throw) = 2 tan(cut) / (7 (1 + e_b)), which the soft measurements do", () => {
    for (const c of stun(ballBall("frictional_inelastic", MEASURED_MODEL_CONFIG))) {
      const cut = Number.parseFloat(c.label)
      // (Within 0.1%: the angle is of the whole path to rest, which the cloth bends very slightly.)
      expect(c.predicted).toBeLessThanOrEqual(limit(cut) * 1.001)
      if (c.label.includes("4 km/h")) expect(c.measured).toBeGreaterThan(limit(cut))
    }
  })

  it("the compliant contact springs back past that limit on soft shots, to within 0.35 in/yd of the measurements", () => {
    const soft = stun(MEASURED_MODEL_CONFIG).filter((c) => c.label.includes("4 km/h"))
    for (const c of soft) expect(Math.abs(c.predicted - c.measured), c.label).toBeLessThan(0.35)
    // At 30° the measurement is 57% over the limit (at 45°, 6%).
    expect(soft.find((c) => c.label.startsWith("30°"))!.predicted).toBeGreaterThan(limit(30) * 1.5)
  })
})

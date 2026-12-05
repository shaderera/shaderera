// A track's samples smoothed over time, for a film that wants the camera's slow move without its
// shake: read the measured path, smooth it once in open, and the difference is the shake.
//
//   const x = track(motion, 'camera', 'x')
//   const steady = smooth(x.samples, 0.5)      // σ = 0.5 s
//   // at t: at(...) of x minus at(...) of steady is the shake to take out
//
// There is no default width: how much of the motion is "shake" decides how the frame looks.

import type { Sample } from '../reference/tracks.ts'

/**
 * Each sample replaced by a Gaussian-weighted line fit through its neighbours within 3σ, by their
 * source times (a variable frame rate is kept). A fit, not a mean: next to the ends the window is
 * one-sided, and a mean would bend a steady pan toward the middle. A null sample stays null and is
 * left out of its neighbours' fits.
 */
export const smooth = (samples: readonly Sample[], sigma: number): Sample[] => {
  if (!(sigma > 0)) throw new Error(`smooth: σ is ${sigma}; give the width in seconds, above 0`)
  const reach = 3 * sigma
  return samples.map(([t, v]) => {
    if (v === null) return [t, null]
    // Weighted least squares of value against (time - t): the intercept is the value at t.
    let sw = 0
    let sk = 0
    let skk = 0
    let sv = 0
    let skv = 0
    for (const [u, w] of samples) {
      const k = u - t
      if (w === null || Math.abs(k) > reach) continue
      const g = Math.exp(-(k * k) / (2 * sigma * sigma))
      sw += g
      sk += g * k
      skk += g * k * k
      sv += g * w
      skv += g * k * w
    }
    const det = sw * skk - sk * sk
    return [t, det > 1e-12 * sw * sw ? (skk * sv - sk * skv) / det : sv / sw]
  })
}

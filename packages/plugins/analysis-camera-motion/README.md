How the camera moved through a shot, measured once from the video file and written as reference
tracks: the camera's centre, roll and size of view at every frame, with how sure each measurement
is.

```sh
npx shaderera add analysis-camera-motion      # analysis-reference-tracks comes with it
node tools/camera-motion.ts footage/walk.mp4  # footage/walk.camera.tracks.json
node tools/camera-motion.ts footage/walk.mp4 --out analysis/walk.tracks.json
```

```ts
import { at, loadTracks, track } from './reference/tracks.ts'
import { smooth } from './camera/smooth.ts'

// in open
const cam = await loadTracks(host, 'footage/walk.camera.tracks.json')
const x = track(cam, 'camera', 'x')
const steadyX = smooth(x.samples, 0.5)        // a Gaussian line fit 0.5 s wide; null stays null

// in render(t): move the plate by the shake, measured minus smoothed
const shake = (at(x, t, { between: 'linear', after: 'hold' }) ?? 0) -
  (at({ ...x, samples: steadyX }, t, { between: 'linear', after: 'hold' }) ?? 0)
```

It measures and decides nothing: no shot is steadied, no shake added. What a film does with the
path (steady a plate, put a shake on a still, pin a graphic to the scene, move a CG camera with
the plate) is the film's code.

**The tracks**, element `camera`, at the presentation time of every frame:
- `x`, `y` (`source-px`): the camera's centre in the first frame's pixels, origin top-left. A
  camera panning right reads as `x` growing.
- `rotate` (`rad`): the camera's roll against the first frame, clockwise on screen.
- `scale` (`ratio`): the size of its view against the first frame's; 0.5 is zoomed in to half.
- `confidence` (`ratio`): the share of matched corners that agreed on the measurement, 0..1,
  lowered when fewer than 10 agreed.

Where no measurement into a frame is trusted (confidence below 0.4: a cut, a flash, a whip pan,
a frame with nothing to match) its pose is `null` and `limits` has a span saying the path assumes
no motion across it; the frames after go on from the last one placed. Read the limits before you
build on the path.

**How it measures.** Each frame is shrunk to 256 px on its long side in grey, as ffmpeg decodes
it (rotation metadata applied, as `io.video` applies it). Corners (Shi-Tomasi) are matched
coarse to fine over a pyramid after the whole frame's shift is found, each to a sub-pixel peak,
and one similarity (shift, turn, zoom) is fitted to the matches by RANSAC with a fixed seed, so
the same file gives the same bytes every run. A subject moving over a still ground is left out:
the fit follows the most corners. Each frame is measured against a keyframe, not the frame
before, so small errors do not add up; a repeated frame is not measured again.

**Limits.** It measures one similarity for the whole frame, so parallax (near things moving
faster than far ones), a rolling shutter and lens distortion are averaged, not modelled. A
subject filling most of the frame is taken for the ground. A soft, flat or blown-out picture has
no corners to track. Measured at 256 px, a pan with a bob came back within a quarter of an analysis
pixel on average and half of one at worst: on a 1920 px clip, about 2 px, at worst 4.

`smooth(samples, sigma)` fits a straight line to the samples within 3 σ of each one, weighted by
a Gaussian `sigma` seconds wide: a steady pan stays exact, shake shorter than `sigma` goes.

Needs ffmpeg and ffprobe on PATH. The corner, matching, RANSAC and similarity maths in
`tools/camera-motion-estimate.ts` are ported from [RSMPS](https://github.com/GustafMos/rsmps)'
stabiliser (MIT, Copyright (c) 2026 PixelArtify Studio contributors), and the file carries its
notice.

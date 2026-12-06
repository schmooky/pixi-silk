# readme-media

Records the clips in the root README. Each clip is a docs demo (`apps/site/src/demos/<name>.demo.ts`),
mounted with the same runtime the docs pages use, so a clip shows exactly what the docs run.

The capture script serves this folder with Vite, opens each scene in headless Chrome at twice the
frame size, records the canvas with `canvas.captureStream()` and `MediaRecorder`, and encodes with
ffmpeg. `Math.random` is seeded, so a re-run records the same scene. A scene can sweep one control
(`sweep`) and play pointer input (`actions`) for demos that wait for a drag or a tap.

## Requirements

- Google Chrome (or set `CHROME_PATH`)
- `ffmpeg` and `img2webp` on `PATH` (`brew install ffmpeg webp`)

## Usage

```bash
pnpm --filter @pixi-silk/readme-media capture                # every scene in scenes.mjs
pnpm --filter @pixi-silk/readme-media capture hero rings     # some scenes
pnpm --filter @pixi-silk/readme-media capture --still        # one PNG per scene, to check framing
pnpm --filter @pixi-silk/readme-media capture --mp4-only     # no README clip
pnpm --filter @pixi-silk/readme-media capture --encode-only  # README clips again from out/*.mp4
pnpm --filter @pixi-silk/readme-media dev                    # open http://localhost:5173/?scene=hero
```

Output:

- `out/<name>.mp4`: twice the frame size at 60 fps, for release posts (not committed)
- `.github/media/<name>.webp`: the README copy, an animated WebP at the frame width, 30 fps and
  quality 90 by default (`CLIP_FPS` and `CLIP_QUALITY` change it, `clip` in a scene changes one
  clip). Keep each one small: every re-record adds to the repository.

The README clips are animated WebP, not MP4 or GIF. GitHub removes a `<video>` tag from a README,
and a video that it hosts does not start or loop on its own. An `<img>` plays a WebP and loops it
like a GIF. A WebP keeps every colour, where a GIF has 256 and dithers the rest.

# readme-media

Records the clips in the root README. Each clip is a docs demo (`apps/site/src/demos/<name>.demo.ts`),
mounted with the same runtime the docs pages use, so a clip shows exactly what the docs run.

The capture script serves this folder with Vite, opens each scene in headless Chrome at twice the
frame size, records the canvas with `canvas.captureStream()` and `MediaRecorder`, and encodes with
ffmpeg. `Math.random` is seeded, so a re-run records the same scene. A scene can sweep one control
(`sweep`) and play pointer input (`actions`) for demos that wait for a drag or a tap.

## Requirements

- Google Chrome (or set `CHROME_PATH`)
- `ffmpeg` on `PATH`

## Usage

```bash
pnpm --filter @pixi-silk/readme-media capture                # every scene in scenes.mjs
pnpm --filter @pixi-silk/readme-media capture hero rings     # some scenes
pnpm --filter @pixi-silk/readme-media capture --still        # one PNG per scene, to check framing
pnpm --filter @pixi-silk/readme-media capture --no-gif       # MP4 only
pnpm --filter @pixi-silk/readme-media capture --encode-only  # GIFs again from out/*.mp4
pnpm --filter @pixi-silk/readme-media dev                    # open http://localhost:5173/?scene=hero
```

Output:

- `out/<name>.mp4`: twice the frame size at 60 fps, for release posts (not committed)
- `.github/media/<name>.gif`: the README copy, 640 px wide at 20 fps by default (`GIF_WIDTH` and
  `GIF_FPS` change it). Keep each one small: every re-record adds to the repository.

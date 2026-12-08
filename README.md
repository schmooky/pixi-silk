<div align="center">

# pixi-silk

**Smooth vector graphics for PixiJS v8.**
Every shape is an exact signed distance field that the shader anti-aliases per pixel,
so edges stay clean at any zoom, rotation and device pixel ratio, without MSAA.

[![npm](https://img.shields.io/npm/v/pixi-silk?color=a78bfa&label=npm&logo=npm)](https://www.npmjs.com/package/pixi-silk)
[![npm downloads](https://img.shields.io/npm/dm/pixi-silk?color=a78bfa&logo=npm)](https://www.npmjs.com/package/pixi-silk)
[![CI](https://github.com/schmooky/pixi-silk/actions/workflows/ci.yml/badge.svg)](https://github.com/schmooky/pixi-silk/actions/workflows/ci.yml)
[![pixi.js](https://img.shields.io/badge/pixi.js-%5E8.6-e91e63)](https://pixijs.com)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![license](https://img.shields.io/npm/l/pixi-silk?color=30d158)](https://github.com/schmooky/pixi-silk/blob/main/LICENSE)

[Docs](https://pixi-silk.schmooky.dev/docs/) |
[Getting started](https://pixi-silk.schmooky.dev/docs/getting-started/) |
[API reference](https://pixi-silk.schmooky.dev/api/) |
[Studio](https://pixi-silk.schmooky.dev/studio/) |
[Showcase](https://pixi-silk.schmooky.dev/docs/showcase/) |
[FAQ](https://pixi-silk.schmooky.dev/faq/) |
[llms.txt](https://pixi-silk.schmooky.dev/llms.txt)

<img src="https://raw.githubusercontent.com/schmooky/pixi-silk/main/.github/media/hero.webp" width="800" alt="A frosted glass pane splits a beam of white light into a rainbow, drawn with pixi-silk">

</div>

## Contents

- [Why pixi-silk](#why-pixi-silk)
- [Install](#install)
- [AI agent skills](#ai-agent-skills)
- [Quick start](#quick-start)
- [Gallery](#gallery)
- [Coming from Graphics](#coming-from-graphics)
- [What is in the package](#what-is-in-the-package)
- [Localized text](#localized-text)
- [Requirements](#requirements)
- [What pixi-silk does not do](#what-pixi-silk-does-not-do)
- [Sister libraries](#sister-libraries)
- [Contributing](#contributing)
- [Contributors](#contributors)
- [License](#license)

## Why pixi-silk

<img src="https://raw.githubusercontent.com/schmooky/pixi-silk/main/.github/media/versus.webp" width="800" alt="Pixi Graphics on the left and SilkGraphics on the right, the same drawing rotating and zooming">

Pixi `Graphics` turns a shape into triangles once. The edge is only as smooth as the triangles and the
canvas antialiasing allow, and a hairline or a slow drift shows it. `SilkGraphics` sends each shape to
the shader as a few numbers and evaluates its exact distance field for every pixel.

- **Edges stay smooth** under zoom, rotation, sub-pixel motion and any device pixel ratio. MSAA stays off.
- **An API close to `Graphics`.** `rect`, `roundRect`, `circle`, `moveTo`, `lineTo`, `fill`, `stroke`
  and the transform stack work as you expect, so moving code over is mostly a rename.
- **More than Graphics draws.** Squircle corners, tapered and dashed strokes, round joins on any path,
  shape unions and cut-outs, gradients along a stroke, blur, inner and outer shadows, glow and glass.
- **Few draw calls.** A SilkGraphics packs its shapes into instances. After `enableSilkBatching()`,
  consecutive SilkGraphics with the same blend mode render in one draw call.
- **Bundles only what you import.** One entry point per area, `sideEffects: false`, and the WebGPU
  shader loads only when WebGPU runs.
- **Text, layout and widgets on the same rendering.** Distance field text in any script, a flex
  layout engine, buttons, radial menus, counters and an editor kit.

## Install

```bash
npm install pixi-silk pixi.js
```

`pixi.js` 8.6 or newer is a peer dependency. pnpm and yarn work the same.

## AI agent skills

pixi-silk ships ten agent skills. A router skill picks the right one for the task. The others cover
drawing, paint, text, localized text, layout, widgets, the editor kit, app setup and moving code
from `Graphics`. They follow the open [Agent Skills](https://agentskills.io) format, so Claude Code,
Codex, Cursor, Gemini CLI, Copilot and any agent that reads `SKILL.md` files can use them. Every code
block in them type-checks against the library in CI.

Install them with the [skills](https://github.com/vercel-labs/skills) CLI, which finds your agents and
puts the skills where each one looks:

```bash
npx skills add schmooky/pixi-silk --list             # see what is in the repo
npx skills add schmooky/pixi-silk                    # this project, pick agents and skills
npx skills add schmooky/pixi-silk -g                 # every project on this machine
npx skills add schmooky/pixi-silk -a claude-code -y  # one agent, no prompts
```

The skills also ship inside the npm package. After `npm install pixi-silk` they are in
`node_modules/pixi-silk/skills/`, the same version as the code you installed: copy that folder to
`.claude/skills/`, `.agents/skills/` or `.cursor/skills/`.

Agents without skill support can read [llms.txt](https://pixi-silk.schmooky.dev/llms.txt), which
indexes the docs as plain text. Contributors working on this repo should read [AGENTS.md](AGENTS.md).

## Quick start

```ts
import { conic, createSilkApp, SilkGraphics, vertical } from 'pixi-silk';

const { app } = await createSilkApp({ parent: document.getElementById('stage')!, background: 0x000000 });
const g = new SilkGraphics();

g.roundRect(10, 10, 340, 140, 22, 0.6).fill(0x1c1c1e); // radius 22, squircle smoothing 0.6
g.arcSweep(80, 80, 44, -Math.PI / 2, Math.PI * 1.5)
    .stroke({ width: 12, cap: 'round', gradient: conic([0x30d158, 0xffd60a, 0xff453a]) });
g.area([120, 100, 170, 80, 220, 92, 270, 60, 320, 70], 130, { smooth: 'monotone' })
    .fill(vertical([[0, 0xff9f0a, 0.8], [1, 0xff9f0a, 0]]))
    .stroke({ width: 2, color: 0xff9f0a, cap: 'round' });

app.stage.addChild(g);
```

That draws a squircle card, a gauge with a conic gradient and a smoothed area chart:

<img src="https://raw.githubusercontent.com/schmooky/pixi-silk/main/.github/media/quick-start.webp" width="800" alt="A dark card with a gradient gauge filling up next to a smooth area chart">

`createSilkApp` turns MSAA off and maps one canvas pixel to one device pixel. In your own Pixi
`Application`, `new SilkGraphics()` works as it is. [Getting started](https://pixi-silk.schmooky.dev/docs/getting-started/)
walks through both.

## Gallery

Every clip is a live demo on the docs site, recorded in Chrome. Open a page to change its controls
and read the code that draws it.

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="https://pixi-silk.schmooky.dev/docs/shapes/"><img src="https://raw.githubusercontent.com/schmooky/pixi-silk/main/.github/media/shapes.webp" alt="Twelve shapes rotating in place"></a>
      <br><b><a href="https://pixi-silk.schmooky.dev/docs/shapes/">Shapes</a></b><br>
      <sub>Rects, squircles, pills, circles, arcs, sectors, polygons, stars and hearts, each one exact.</sub>
    </td>
    <td width="50%" valign="top">
      <a href="https://pixi-silk.schmooky.dev/docs/shape-operations/"><img src="https://raw.githubusercontent.com/schmooky/pixi-silk/main/.github/media/shape-ops.webp" alt="A moon, a ring and other shapes cut from circles and rects"></a>
      <br><b><a href="https://pixi-silk.schmooky.dev/docs/shape-operations/">Shape operations</a></b><br>
      <sub>Union, subtract, intersect and exclude. The result is one shape, painted once.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://pixi-silk.schmooky.dev/docs/strokes-and-dashes/"><img src="https://raw.githubusercontent.com/schmooky/pixi-silk/main/.github/media/dashes.webp" alt="Dashed and dotted lines marching along a circle and a wave"></a>
      <br><b><a href="https://pixi-silk.schmooky.dev/docs/strokes-and-dashes/">Strokes and dashes</a></b><br>
      <sub>Dashes, dots and caps along any path, with a dash offset to animate them.</sub>
    </td>
    <td width="50%" valign="top">
      <a href="https://pixi-silk.schmooky.dev/docs/lines-and-paths/"><img src="https://raw.githubusercontent.com/schmooky/pixi-silk/main/.github/media/taper.webp" alt="A gradient stroke along a curve getting thicker at one end"></a>
      <br><b><a href="https://pixi-silk.schmooky.dev/docs/lines-and-paths/">Lines and paths</a></b><br>
      <sub>Tapered strokes, a gradient along the path and smooth joins on curves.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://pixi-silk.schmooky.dev/docs/charts/"><img src="https://raw.githubusercontent.com/schmooky/pixi-silk/main/.github/media/rings.webp" alt="Three activity rings filling past a full turn"></a>
      <br><b><a href="https://pixi-silk.schmooky.dev/docs/charts/">Arcs, rings and charts</a></b><br>
      <sub>Rings that overlap past a full turn, gauges, area and bar charts.</sub>
    </td>
    <td width="50%" valign="top">
      <a href="https://pixi-silk.schmooky.dev/docs/glass-and-glow/"><img src="https://raw.githubusercontent.com/schmooky/pixi-silk/main/.github/media/glow-button.webp" alt="A pill button with a neon outline and a spark running around it"></a>
      <br><b><a href="https://pixi-silk.schmooky.dev/docs/glass-and-glow/">Glow</a></b><br>
      <sub>Neon outlines, halos and light rays from <code>pixi-silk/glow</code>.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://pixi-silk.schmooky.dev/docs/glass-and-glow/"><img src="https://raw.githubusercontent.com/schmooky/pixi-silk/main/.github/media/glass.webp" alt="A frosted glass pane dragged over coloured lights and large letters"></a>
      <br><b><a href="https://pixi-silk.schmooky.dev/docs/glass-and-glow/">Glass</a></b><br>
      <sub>A frosted pane that blurs and bends what is behind it, from <code>pixi-silk/glass</code>.</sub>
    </td>
    <td width="50%" valign="top">
      <a href="https://pixi-silk.schmooky.dev/docs/glass-and-glow/"><img src="https://raw.githubusercontent.com/schmooky/pixi-silk/main/.github/media/glow-aurora.webp" alt="Three phone-shaped cards with moving aurora gradients"></a>
      <br><b><a href="https://pixi-silk.schmooky.dev/docs/glass-and-glow/">Aurora</a></b><br>
      <sub>Moving light inside a rounded shape, for backgrounds and cards.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://pixi-silk.schmooky.dev/docs/text/"><img src="https://raw.githubusercontent.com/schmooky/pixi-silk/main/.github/media/text-styles.webp" alt="Text with an outline, a growing neon glow and a gradient fill"></a>
      <br><b><a href="https://pixi-silk.schmooky.dev/docs/text/">Text</a></b><br>
      <sub>Outline, glow, shadow, weight and gradient fill from one distance field, no filters.</sub>
    </td>
    <td width="50%" valign="top">
      <a href="https://pixi-silk.schmooky.dev/docs/text/"><img src="https://raw.githubusercontent.com/schmooky/pixi-silk/main/.github/media/text-scripts.webp" alt="The same message in about twenty scripts, Arabic and Hebrew included"></a>
      <br><b><a href="https://pixi-silk.schmooky.dev/docs/text/">Any script</a></b><br>
      <sub>Right-to-left text, stacked marks, wrapping without spaces and inline icons.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://pixi-silk.schmooky.dev/docs/interaction-and-motion/"><img src="https://raw.githubusercontent.com/schmooky/pixi-silk/main/.github/media/odometer.webp" alt="A downloads counter rolling its digits up after each tap"></a>
      <br><b><a href="https://pixi-silk.schmooky.dev/docs/interaction-and-motion/">Odometer</a></b><br>
      <sub>A counter that rolls only the digits that change.</sub>
    </td>
    <td width="50%" valign="top">
      <a href="https://pixi-silk.schmooky.dev/docs/radial-menus-and-buttons/"><img src="https://raw.githubusercontent.com/schmooky/pixi-silk/main/.github/media/radial-menu.webp" alt="A radial menu opening under the pointer and a sub-ring sliding out"></a>
      <br><b><a href="https://pixi-silk.schmooky.dev/docs/radial-menus-and-buttons/">Radial menus and buttons</a></b><br>
      <sub>Press, drag and release to pick. Sub-rings, buttons and docks.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://pixi-silk.schmooky.dev/docs/gizmos-and-selection/"><img src="https://raw.githubusercontent.com/schmooky/pixi-silk/main/.github/media/gizmo.webp" alt="Shapes selected and dragged with a transform gizmo"></a>
      <br><b><a href="https://pixi-silk.schmooky.dev/docs/gizmos-and-selection/">Editor kit</a></b><br>
      <sub>Gizmos, selection, camera, rulers, snapping and panels for a design tool canvas.</sub>
    </td>
    <td width="50%" valign="top">
      <a href="https://pixi-silk.schmooky.dev/docs/showcase/"><img src="https://raw.githubusercontent.com/schmooky/pixi-silk/main/.github/media/spectra-hud.webp" alt="A sci-fi spectrum readout with a heatmap and gauges"></a>
      <br><b><a href="https://pixi-silk.schmooky.dev/docs/showcase/">Showcase</a></b><br>
      <sub>Full screens drawn with pixi-silk: dashboards, widgets, watch faces and HUDs.</sub>
    </td>
  </tr>
</table>

## Coming from Graphics

Most `Graphics` code runs after a rename:

```ts
import { SilkGraphics } from 'pixi-silk';

const g = new SilkGraphics(); // was: new Graphics()

g.roundRect(0, 0, 200, 80, 16).fill(0x1c1c1e).stroke({ width: 2, color: 0x0a84ff });
g.moveTo(20, 60).lineTo(100, 20).lineTo(180, 60).stroke({ width: 3, color: 0xffffff, cap: 'round' });
```

Texture and pattern fills, `svg()` import and a shared `GraphicsContext` stay with `Graphics`, and
the two can sit side by side in one scene. [Migrating from Graphics](https://pixi-silk.schmooky.dev/docs/migrating-from-graphics/)
lists every difference.

## What is in the package

The root import holds `SilkGraphics`, gradients, `createSilkApp`, motion helpers and
`enableSilkBatching()`. Everything else is its own entry point, so an app bundles only what it
imports.

| Import | What it holds |
|---|---|
| `pixi-silk` | Shapes, lines, free paths, shape operations, gradients, blur and shadows |
| `pixi-silk/text` | `SilkText`, distance field text |
| `pixi-silk/i18n`, `pixi-silk/i18n/pixi` | Localized rich text, shaped at build time, in any script |
| `pixi-silk/i18n/canvas`, `pixi-silk/i18n/shaper` | Player names inside localized messages |
| `pixi-silk/text/bidi` | The Unicode Bidirectional Algorithm on its own |
| `pixi-silk/layout`, `pixi-silk/ui/layout` | A flex layout engine and the Pixi containers built on it |
| `pixi-silk/glass`, `pixi-silk/glow` | Glass and glow filters |
| `pixi-silk/webgpu` | The WGSL shader, for WebGPU in your own Pixi app |
| `pixi-silk/webgl1` | Opt-in shaders for Pixi's WebGL1 fallback |
| `pixi-silk/canvas` | Opt-in Canvas 2D drawing for Pixi's Canvas renderer |
| `pixi-silk/ui/*` | Buttons, radial menus, counters and the editor kit |

[Choose an entry point](https://pixi-silk.schmooky.dev/docs/choose-an-entry-point/) lists every
subpath. The editor kit (camera, rulers, gizmos, pickers, panels) is experimental in 1.x: its API
may change in a minor release.

## Localized text

Translated messages in any script, Arabic and Hebrew included, are compiled ahead of time. The
`silk` command of `@pixi-silk/compiler` reads a strings spreadsheet, your fonts and a theme. It
shapes every message with HarfBuzz and writes `.silk` bundles and lossless WebP atlas pages. The
game then downloads no font and no shaper.

```bash
npm install -D @pixi-silk/compiler
npx silk compile --config silk.config.json --strings strings.xlsx --theme theme.json --out public/i18n
```

```ts
import { Assets, extensions } from 'pixi.js';
import { Silk, SilkMessage, silkBundleLoader } from 'pixi-silk/i18n/pixi';

extensions.add(silkBundleLoader);
const silk = await Silk.create();

await silk.addBundle(await Assets.load('/i18n/ar.silk'));
const theme = silk.createTheme(await (await fetch('/i18n/theme.json')).json());
const set = await silk.prepare({
    locale: 'ar',
    theme,
    messages: { coins: { key: 'shop.coins', values: { count: 0 } } },
});
const coins = new SilkMessage(set.get('coins'));

app.stage.addChild(coins);
coins.set({ count: 1250 }); // rewrites only the digits
```

[Localized text](https://pixi-silk.schmooky.dev/docs/localized-text/) has the guide.

## Requirements

- `pixi.js` 8.6 or newer, as a peer dependency
- WebGL2 or WebGPU. WebGL2 is the default. For WebGPU, pass `preference: 'webgpu'` to
  `createSilkApp`, or call `enableWebGPU()` from `pixi-silk/webgpu` before the first
  `SilkGraphics` in your own Pixi app
- WebGL1 is opt-in: pass `webgl1: enableWebGL1` from `pixi-silk/webgl1` to `createSilkApp`
- Pixi's Canvas renderer (`pixi.js` 8.16 or newer) is opt-in too: `createSilkApp` loads
  `pixi-silk/canvas` when Pixi starts it, and `enableCanvas()` does it in your own Pixi app.
  [Renderers](https://pixi-silk.schmooky.dev/docs/renderers/#draw-on-canvas-2d) lists what draws there

## What pixi-silk does not do

| Not here | Use instead |
|---|---|
| Texture and pattern fills, `svg()` import, a shared `GraphicsContext` | Pixi `Graphics` or a `Sprite` next to `SilkGraphics` |
| Blur and shadows on other display objects | Pixi filters. Silk effects act on silk shapes, from their distance field |
| Routing, app state or DOM UI | Your app, or a DOM layer over the canvas |
| A document model for editors | Your app's own model. Selection and History store references and commands |
| Glass refraction, dithering and baked localized text on Pixi's Canvas renderer | A GPU renderer: WebGL2, WebGPU, or WebGL1 through `pixi-silk/webgl1` |

The [FAQ](https://pixi-silk.schmooky.dev/faq/) lists the other limits.

## Sister libraries

Two other PixiJS v8 libraries from the same workshop draw their debug overlays with pixi-silk:

- [pixi-reels](https://github.com/schmooky/pixi-reels), the slot machine reel engine. `pixi-reels/debug` draws the cells, the mask, the pins and a timeline of each spin over a reel set.
- [pixi-marrow](https://github.com/schmooky/pixi-marrow), a fast Spine runtime. `pixi-marrow/debug` draws bones, meshes and overdraw over a skeleton.

## Contributing

A pnpm workspace. `packages/pixi-silk` is the library, `packages/compiler` is `@pixi-silk/compiler`
and `apps/site` is the docs site.

```bash
pnpm install
pnpm site:dev                   # docs at http://localhost:5178
pnpm --filter pixi-silk test    # unit tests
pnpm build                      # library build
```

[CONTRIBUTING.md](https://github.com/schmooky/pixi-silk/blob/main/CONTRIBUTING.md) covers checks,
changesets and releases. The clips in this README are recorded from the docs demos by
[tools/readme-media](https://github.com/schmooky/pixi-silk/tree/main/tools/readme-media).

## Contributors

Thanks to everyone who has written code, docs and fixes for pixi-silk.

<table>
  <tr>
    <td align="center" valign="top" width="120"><a href="https://github.com/schmooky"><img src="https://avatars.githubusercontent.com/u/39442692?v=4" width="72" alt="schmooky"><br><sub><b>schmooky</b></sub></a><br><sub>code, design, docs, maintenance</sub></td>
    <td align="center" valign="top" width="120"><a href="https://github.com/igaming-bulochka"><img src="https://avatars.githubusercontent.com/u/279965791?v=4" width="72" alt="igaming-bulochka"><br><sub><b>igaming-bulochka</b></sub></a><br><sub>code, docs</sub></td>
    <td align="center" valign="top" width="120"><a href="https://github.com/lagatun54"><img src="https://avatars.githubusercontent.com/u/40538451?v=4" width="72" alt="Prokhar Kulak"><br><sub><b>Prokhar Kulak</b></sub></a><br><sub>code</sub></td>
  </tr>
</table>

## License

MIT

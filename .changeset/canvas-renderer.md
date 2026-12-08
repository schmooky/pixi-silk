---
'pixi-silk': minor
---

`pixi-silk/canvas`: silk objects draw on PixiJS's Canvas renderer (`preference: 'canvas'`, PixiJS 8.16 or later). `enableCanvas()` gives a Canvas renderer a pipe that reads the same shape records as the shaders. It draws them with Canvas 2D paths, gradients and shadows. `createSilkApp` loads it when Pixi starts that renderer. Shapes, squircles, aligned strokes, dashes, gradients, blur, inner shadows, shape operations, `SilkText`, `drawText()` and SilkGraphics masks draw there. Dithering, Glass refraction and baked localized text do not. The Renderers guide has the table. The module is about 14 kB gzipped and loads on demand, so apps on WebGL and WebGPU do not ship it. The hooks for it add 0.2 kB to the core and 0.45 kB to `pixi-silk/text`.

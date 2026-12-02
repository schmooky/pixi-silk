---
"pixi-silk": minor
---

Rings and gradient ranges.

- `arcSweep()` keeps sweeps past one turn, so the end cap goes on over the earlier lap. `arc()` still stops at one turn.
- Round arc tips that reach their start cap cast a soft shadow on the stroke under them, on WebGL2, WebGPU and WebGL1. It is on by default. Set `tipShadow: false` to turn it off. Dashed arcs have no shadow.
- A `conic()` gradient that follows its arc shows the latest lap on top, and a short round arc keeps the first colour until it is one stroke width long.
- Every gradient accepts `range: [from, to]` to use a part of its ramp. Reversed ends reverse the colours.
- `conic()` accepts `sweepDirection: 'shape'`: an explicit `sweep` keeps its size and takes its sign from the arc.

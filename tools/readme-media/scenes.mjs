/**
 * The clips in the root README. `demo` is a module in apps/site/src/demos (without .demo.ts).
 *
 * @typedef {{ at: number, type: 'move' | 'down' | 'up' | 'click', x: number, y: number, steps?: number }} Action
 *   A pointer action `at` ms after recording starts. `x`, `y` are fractions of the frame.
 * @typedef {{
 *   name: string,
 *   demo: string,
 *   frame?: [number, number],
 *   duration: number,
 *   params?: Record<string, unknown>,
 *   sweep?: { key: string, from: number, to: number, period: number },
 *   actions?: Action[],
 *   clip?: { width?: number, fps?: number, quality?: number },
 * }} Scene
 *   `frame` is the CSS size of the page (default 960x540). It records at twice that.
 *   `clip` overrides the width (default the frame width), frame rate (30) and WebP quality (90, of
 *   100) of the README clip, for a clip that changes many pixels per frame.
 *   `sweep` moves one numeric control from `from` to `to` and back every `period` ms.
 */

/** @type {Scene[]} */
export const SCENES = [
    {
        name: 'hero',
        demo: 'glass-prism',
        frame: [800, 488],
        duration: 7000,
        sweep: { key: 'spread', from: 0.35, to: 1, period: 7000 },
    },
    {
        name: 'versus',
        demo: 'versus',
        frame: [800, 400],
        duration: 8000,
        sweep: { key: 'zoom', from: 1, to: 2.5, period: 8000 },
        clip: { fps: 24 },
    },
    {
        name: 'quick-start',
        demo: 'quick-start',
        frame: [800, 244],
        duration: 6000,
        sweep: { key: 'progress', from: 0.15, to: 0.95, period: 6000 },
    },
    { name: 'shapes', demo: 'shapes', frame: [800, 300], duration: 6000, params: { rotate: true } },
    { name: 'shape-ops', demo: 'shape-ops', frame: [800, 333], duration: 6000 },
    { name: 'dashes', demo: 'dashes', frame: [800, 366], duration: 5000 },
    {
        name: 'taper',
        demo: 'taper',
        frame: [800, 366],
        duration: 6000,
        sweep: { key: 'end', from: 2, to: 28, period: 6000 },
    },
    {
        name: 'rings',
        demo: 'rings',
        frame: [800, 615],
        duration: 6000,
        sweep: { key: 'progress', from: 0.1, to: 1.5, period: 6000 },
    },
    { name: 'glow-aurora', demo: 'glow-aurora', frame: [800, 522], duration: 6000 },
    { name: 'glow-button', demo: 'glow-button', frame: [800, 464], duration: 6000 },
    {
        name: 'glass',
        demo: 'glass-playground',
        frame: [800, 511],
        duration: 7000,
        clip: { fps: 24 },
        actions: [
            { at: 400, type: 'down', x: 0.5, y: 0.5 },
            { at: 600, type: 'move', x: 0.3, y: 0.32, steps: 60 },
            { at: 2000, type: 'move', x: 0.7, y: 0.62, steps: 90 },
            { at: 4000, type: 'move', x: 0.6, y: 0.3, steps: 60 },
            { at: 5400, type: 'up', x: 0.5, y: 0.5, steps: 60 },
        ],
    },
    {
        name: 'text-styles',
        demo: 'sdf-text-styles',
        frame: [800, 422],
        duration: 6000,
        sweep: { key: 'glow', from: 0, to: 12, period: 6000 },
    },
    { name: 'text-scripts', demo: 'text-scripts', frame: [800, 733], duration: 3000 },
    {
        name: 'odometer',
        demo: 'odometer',
        frame: [800, 266],
        duration: 6500,
        actions: [
            { at: 300, type: 'click', x: 0.5, y: 0.5 },
            { at: 2600, type: 'click', x: 0.5, y: 0.5 },
            { at: 4300, type: 'click', x: 0.5, y: 0.5 },
        ],
    },
    {
        name: 'radial-menu',
        demo: 'radial-menu',
        frame: [800, 444],
        duration: 4600,
        actions: [
            { at: 300, type: 'move', x: 0.236, y: 0.5, steps: 10 },
            { at: 600, type: 'down', x: 0.236, y: 0.5 },
            { at: 1100, type: 'move', x: 0.236, y: 0.24, steps: 40 },
            { at: 2000, type: 'move', x: 0.34, y: 0.4, steps: 40 },
            { at: 2800, type: 'up', x: 0.34, y: 0.42, steps: 10 },
            { at: 3700, type: 'click', x: 0.05, y: 0.9 },
        ],
    },
    {
        name: 'gizmo',
        demo: 'gizmo',
        frame: [800, 525],
        duration: 6200,
        actions: [
            { at: 300, type: 'click', x: 0.3, y: 0.52 },
            { at: 1000, type: 'down', x: 0.3, y: 0.52 },
            { at: 1200, type: 'up', x: 0.4, y: 0.66, steps: 50 },
            { at: 2800, type: 'click', x: 0.63, y: 0.35 },
            { at: 3500, type: 'down', x: 0.63, y: 0.35 },
            { at: 3700, type: 'up', x: 0.74, y: 0.62, steps: 50 },
            { at: 5200, type: 'click', x: 0.08, y: 0.9 },
        ],
    },
    { name: 'spectra-hud', demo: 'spectra-hud', frame: [800, 511], duration: 6000 },
];

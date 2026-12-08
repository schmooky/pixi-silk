/**
 * pixi-silk/canvas: SilkGraphics on PixiJS's Canvas renderer. The pipe redraws the records the
 * shaders read with Canvas 2D paths, gradients and shadows. It lives in its own module, so apps
 * that render with WebGL or WebGPU do not ship it.
 */
import type { Renderer } from 'pixi.js';
import { SilkCanvasPipe } from './canvas/pipe';
import { silkCanvas } from './shader-slot';

export {
    decode,
    type Geom,
    type GradRef,
    type Item,
    Kind,
    type Line,
    type PaintRef,
    type StrokeRef,
} from './canvas/decode';
export { type CanvasStyle, type DeviceMatrix, Painter } from './canvas/paint';
export { SilkCanvasPipe } from './canvas/pipe';
export { type GradientSpec, gradientSpec, rampStops, type Stops } from './canvas/ramp';
export { Cmd, PathData, type PathSink, replay } from './canvas/shapes';
export { drawSilkText } from './canvas/text';
export type { CanvasText, GlyphInk } from './shader-slot';

/** Whether `renderer` is Pixi's Canvas renderer (`preference: 'canvas'`, PixiJS 8.16 or later). */
export function isCanvas(renderer: Renderer): boolean {
    return renderer.name === 'canvas';
}

/**
 * Lets SilkGraphics and SilkText render on PixiJS's Canvas renderer, which draws with Canvas 2D
 * and has no shaders. Each Canvas renderer then gets the `silk` pipe the first time it draws a
 * silk object. So you can call this before or after you create the Application, and scene code
 * stays the same. {@link createSilkApp} calls it for you when Pixi starts the Canvas renderer.
 * It does nothing on WebGL and WebGPU, and it is safe to call again.
 *
 * Shapes, strokes, dashes, gradients, blur, shadows and shape operations draw with Canvas 2D
 * paths. Edges are anti-aliased by the browser, not by a distance field, so thin strokes and
 * small radii differ slightly from the GPU renderers. Dithering, `aaWidth` and the shaded tips of
 * round arcs are off. The guide has the full table.
 *
 * @example
 * ```ts
 * import { SilkGraphics } from 'pixi-silk';
 * import { enableCanvas } from 'pixi-silk/canvas';
 * import { Application } from 'pixi.js';
 *
 * enableCanvas();
 * const app = new Application();
 * await app.init({ preference: 'canvas' });
 * app.stage.addChild(new SilkGraphics().circle(50, 50, 40).fill(0x30d158));
 * ```
 */
export function enableCanvas(): void {
    silkCanvas.install ??= (renderer) => {
        (renderer.renderPipes as unknown as Record<string, unknown>).silk = new SilkCanvasPipe(renderer);
    };
}

/** Whether {@link enableCanvas} has run, so Canvas renderers draw silk objects. */
export function isCanvasEnabled(): boolean {
    return silkCanvas.install !== null;
}

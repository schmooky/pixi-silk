import type { Geometry, GlProgram, GpuProgram, Renderer, Shader, TextureSource } from 'pixi.js';

/**
 * @internal Where the WebGPU program of the uber shader goes once `pixi-silk/webgpu` installs it.
 * The WGSL source lives in its own module, so apps that render with WebGL2 never download it.
 * `createSilkShader` reads the slot when a SilkGraphics is created.
 */
export const silkGpu: { program: GpuProgram | null } = { program: null };

/**
 * @internal What `pixi-silk/webgl1` installs: GLSL ES 1.00 programs and the per-object state they
 * need. The core reads it and never imports the WebGL1 sources, so apps without the opt-in do not
 * ship them. While it is set, every new SilkGraphics, SilkText and GlassFilter uses these programs.
 */
export interface SilkGl1 {
    /**
     * The WebGL1 version of a program, from its GLSL ES 3.00 stages, built once per name. The core
     * passes its own sources, so this module never imports text or glass. The uber program
     * (`silk-sdf`) reads each instance from `uInstances` instead of from varyings.
     */
    program(name: string, vertex: string, fragment: string): GlProgram;
    /**
     * Extra resources of a shader that uses {@link SilkGl1.program} `name` (call that first): the
     * size uniforms of the textures it samples, and for `silk-sdf` the instance texture.
     */
    resources(name: string): Record<string, unknown>;
    /** Adds the per-instance index attribute to a new SilkGraphics geometry. */
    attach(geometry: Geometry): void;
    /** Mirrors `count` packed instances into the instance texture and syncs the size uniforms. */
    commit(geometry: Geometry, shader: Shader, data: Float32Array, count: number): void;
    /** Copies the size of each texture a shader samples into its size uniforms. */
    syncSizes(shader: Shader): void;
    /** Frees the instance texture {@link SilkGl1.resources} made for a SilkGraphics. */
    release(shader: Shader): void;
    /**
     * Set when a WebGL1 device cannot filter half floats (no `OES_texture_half_float_linear`).
     * {@link SilkGl1.syncSizes} then switches the gradient ramps to nearest filtering, which the
     * WebGL1 programs blend themselves.
     */
    nearestRamps: boolean;
}

/** @internal Set by `enableWebGL1()` from `pixi-silk/webgl1`. */
export const silkGl1: { hooks: SilkGl1 | null } = { hooks: null };

/**
 * @internal The glyph texture the uber shader samples for `Prim.Glyph`: the text atlas that
 * `pixi-silk/text` draws glyphs from. The core never imports the text module. The text module sets
 * the source with {@link setGlyphSource}, and again each time the atlas moves to a bigger texture.
 * `shaders` holds the unbatched SilkGraphics that drew a glyph, so they follow that move. Batches
 * read `source` when they draw.
 */
export const silkGlyphs: {
    source: TextureSource | null;
    readonly shaders: Set<Shader>;
    /**
     * The font and character behind the atlas cell whose top left texel is (x, y). The Canvas
     * renderer draws glyph shapes as text with it. Set by the text module with the atlas.
     */
    lookup: ((x: number, y: number) => GlyphInk | null) | null;
} = {
    source: null,
    shaders: new Set(),
    lookup: null,
};

/** What the Canvas renderer needs to draw an atlas glyph as text. */
export interface GlyphInk {
    /** CSS font shorthand at a size in pixels. */
    font(px: number): string;
    /** Font size the atlas bakes at, which `left` and `top` are measured in. */
    size: number;
    /** The character, or the run of joined letters, of the cell. */
    char: string;
    /** Left edge of the cell relative to the pen position. */
    left: number;
    /** Top edge of the cell relative to the baseline. */
    top: number;
}

/**
 * What `pixi-silk/canvas` draws a SilkText from: its laid out glyphs and its paint. The text
 * module hands it over, and the Canvas module holds the drawing code.
 */
export interface CanvasText {
    /** The glyphs where the layout put them: pen position on the baseline, relative to (`x`, `y`). */
    glyphs: readonly { char: string; x: number; y: number; inline?: string }[];
    /** Left edge of the text box, local units. */
    x: number;
    /** Top edge of the text box, local units. */
    y: number;
    /** Width of the text box. */
    width: number;
    /** Height of the text box. */
    height: number;
    /** CSS font shorthand at the size the text is drawn at. */
    font: string;
    /** How far the glyphs grow, local units. A negative value does nothing on Canvas. */
    dilate: number;
    /** Shadow offset to the right, local units. */
    shadowX: number;
    /** Shadow offset down, local units. */
    shadowY: number;
    /** The uniforms of the text shader: `uFill`, `uPaint`, `uGrad`, `uOutline`, `uShadow`, `uFx`. */
    uniforms: Record<string, Float32Array>;
}

/**
 * @internal Set by `enableCanvas()` from `pixi-silk/canvas`: gives a Canvas renderer the `silk`
 * pipe. The core reads the slot and never imports the Canvas 2D code, so GPU apps do not ship it.
 */
export const silkCanvas: { install: ((renderer: Renderer) => void) | null; warned: boolean } = {
    install: null,
    warned: false,
};

/**
 * @internal Picks the render pipe of a silk object for `renderer` before Pixi collects it: `silk`
 * on the Canvas renderer, `gpu` (the object's own pipe) on WebGL and WebGPU. Installs the Canvas
 * pipe on first use, or warns once when `enableCanvas()` was not called. Returns whether the
 * renderer is the Canvas renderer.
 */
export function routePipe(view: { renderPipeId: string }, renderer: Renderer, gpu: string): boolean {
    // RendererType.CANVAS, which Pixi versions before 8.16 do not have
    const canvas = (renderer.type as number) === 4;
    const want = canvas ? 'silk' : gpu;

    if (view.renderPipeId !== want) view.renderPipeId = want;
    if (!canvas || 'silk' in renderer.renderPipes) return canvas;
    if (silkCanvas.install) silkCanvas.install(renderer);
    else if (!silkCanvas.warned) {
        silkCanvas.warned = true;
        console.error(
            "pixi-silk: Pixi started the Canvas renderer. Call enableCanvas() from 'pixi-silk/canvas' to draw on it.",
        );
    }

    return true;
}

/** @internal Points a uber shader at the glyph texture `source`, when it is not already. */
export function bindGlyphs(shader: Shader, source: TextureSource): void {
    if (shader.resources.uGlyphs === source) return;
    shader.resources.uGlyphs = source;
    shader.resources.uGlyphsSampler = source.style;
    silkGl1.hooks?.syncSizes(shader);
}

/** @internal Sets the glyph texture and repoints every shader that drew a glyph. */
export function setGlyphSource(source: TextureSource): void {
    if (silkGlyphs.source === source) return;
    silkGlyphs.source = source;
    for (const shader of silkGlyphs.shaders) bindGlyphs(shader, source);
}

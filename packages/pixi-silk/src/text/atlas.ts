import { BufferImageSource, DOMAdapter, type Shader } from 'pixi.js';
import { type GlyphInk, setGlyphSource, silkGl1, silkGlyphs } from '../shader-slot';
import { sdfFromAlpha } from './edt';

/** The font of a glyph: CSS family list, weight and style. Size does not matter, glyphs are baked at one size. */
export interface FontSpec {
    /** CSS font family list, as in `font-family`. */
    family: string;
    /** CSS weight: `400`, `'600'`, `'bold'`. Default `400`. */
    weight?: string | number;
    /** `normal`, `italic` or `oblique`. Default `normal`. */
    style?: string;
}

/** A glyph baked into the atlas. Distances are in raster pixels, at {@link SdfAtlas.size}. */
export interface Glyph {
    /** Left edge of the glyph's cell in the atlas, in texels. */
    x: number;
    /** Top edge of the cell in the atlas, in texels. */
    y: number;
    /** Cell width in texels. 0 for glyphs with no ink (spaces). */
    w: number;
    /** Cell height in texels. */
    h: number;
    /** Left edge of the cell relative to the pen position. */
    left: number;
    /** Top edge of the cell relative to the baseline (negative is above it). */
    top: number;
    /**
     * Where a colour glyph (an emoji) keeps its colours: the top left of a cell of the same size in
     * {@link SdfAtlas.colorSource}. Absent for one-colour glyphs.
     */
    color?: { x: number; y: number };
}

/** Vertical metrics of a font at the atlas size, measured the way PixiJS `Text` measures them. */
export interface FontMetrics {
    /** Distance from the baseline up to the top of `|ÉqÅM`. */
    ascent: number;
    /** Distance from the baseline down to the bottom of `|ÉqÅM`. */
    descent: number;
}

/**
 * The slice of a 2D canvas context the atlas needs. Pass your own to {@link SdfAtlasOptions.context}
 * to bake glyphs somewhere else (a worker canvas, or a fake one in tests).
 */
export interface GlyphContext {
    /** CSS font shorthand used by `measureText` and `fillText`. */
    font: string;
    /** Fill colour of the glyph raster. */
    fillStyle: unknown;
    /** Vertical anchor of `fillText`. The atlas sets `alphabetic`. */
    textBaseline: string;
    /** Horizontal anchor of `fillText`. The atlas sets `left`. */
    textAlign: string;
    /**
     * Base direction of `fillText` and `measureText`. The atlas sets `ltr` where the context has it,
     * so a run of Arabic letters starts at the pen like any other glyph.
     */
    direction?: string;
    /** The canvas behind the context. The atlas grows it when a glyph does not fit. */
    readonly canvas: {
        /** Width in pixels. */
        width: number;
        /** Height in pixels. */
        height: number;
    };
    /** Measures a string in the current font. */
    measureText(
        text: string,
    ): Pick<
        TextMetrics,
        | 'width'
        | 'actualBoundingBoxLeft'
        | 'actualBoundingBoxRight'
        | 'actualBoundingBoxAscent'
        | 'actualBoundingBoxDescent'
    >;
    /** Clears a rectangle to transparent. */
    clearRect(x: number, y: number, w: number, h: number): void;
    /** Draws a string with its pen at (x, y). */
    fillText(text: string, x: number, y: number): void;
    /** Reads pixels back as RGBA bytes. */
    getImageData(
        x: number,
        y: number,
        w: number,
        h: number,
    ): {
        /** RGBA bytes, row by row. */
        data: ArrayLike<number>;
    };
}

/** Options of an {@link SdfAtlas}. */
export interface SdfAtlasOptions {
    /** Font size glyphs are baked at, in pixels. Larger is sharper on big text and uses more memory. Default 48. */
    size?: number;
    /** Distance in raster pixels the field covers. Outlines and glows can reach `0.75 * radius`. Default 16. */
    radius?: number;
    /** Fraction of the field spent inside glyphs. Default 0.25. */
    cutoff?: number;
    /** Atlas texture width in texels. Default 1024. */
    width?: number;
    /** Starting height in texels. The texture doubles in height as glyphs arrive. Default 256. */
    height?: number;
    /** Largest height the texture grows to. When it is full, the atlas starts over. Default 4096. */
    maxHeight?: number;
    /** Context to rasterise glyphs with. Default a new canvas from Pixi's DOM adapter. */
    context?: GlyphContext;
}

interface FontEntry {
    css: string;
    metrics: FontMetrics;
    glyphs: Map<string, Glyph>;
    advances: Map<string, number>;
    kerning: Map<string, number>;
    /** Baked before the web font finished loading: rebaked once it has. */
    provisional: boolean;
}

interface Shelf {
    y: number;
    h: number;
    x: number;
}

/** Pixi's metrics string: ascent and descent of these cover accents and descenders. */
const METRICS = '|ÉqÅM';
const NO_INK: Omit<Glyph, 'left' | 'top'> = { x: 0, y: 0, w: 0, h: 0 };
/** Width of the colour texture in texels. */
const COLOR_WIDTH = 512;
/** Starting height of the colour texture. */
const COLOR_START = 16;

/** True when some inked pixel of the box is not black: the glyph comes from a colour font. */
function hasColor(pixels: ArrayLike<number>, w: number, x0: number, y0: number, x1: number, y1: number): boolean {
    for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
            const i = (y * w + x) * 4;

            if (pixels[i + 3] > 32 && pixels[i] + pixels[i + 1] + pixels[i + 2] > 48) return true;
        }
    }

    return false;
}

/** Object replacement character: stands for inline objects, never baked. */
const OBJECT = '\ufffc';

/** The rows and columns that hold ink in RGBA pixels, as a half-open box, or null when there is none. */
function inkBox(
    pixels: ArrayLike<number>,
    w: number,
    h: number,
): { x0: number; y0: number; x1: number; y1: number } | null {
    let x0 = w;
    let y0 = h;
    let x1 = 0;
    let y1 = 0;

    for (let y = 0; y < h; y++) {
        const row = y * w * 4;

        for (let x = 0; x < w; x++) {
            if (pixels[row + x * 4 + 3] === 0) continue;
            if (x < x0) x0 = x;
            if (x >= x1) x1 = x + 1;
            if (y < y0) y0 = y;
            y1 = y + 1;
        }
    }

    return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : null;
}

/** CSS `font` shorthand for a spec at a size. */
export function fontString(font: FontSpec, size: number): string {
    return `${font.style ?? 'normal'} ${font.weight ?? 400} ${size}px ${font.family}`;
}

/**
 * Glyphs of any CSS font, rasterised with Canvas2D and turned into signed distance fields, in one
 * 8-bit texture every {@link SilkText} shares.
 *
 * Glyphs are baked on first use at one size ({@link SdfAtlasOptions.size}) and drawn at any size from
 * there. The texture starts small and doubles in height when it fills up. Advances and kerning come
 * from `measureText`, so layout matches what Canvas would draw.
 *
 * Web fonts must be loaded before their glyphs are baked. Glyphs baked while a font was still
 * loading are rebaked when `document.fonts` reports it ready, and every text redraws.
 */
export class SdfAtlas {
    private static _shared: SdfAtlas | null = null;

    /** The atlas every {@link SilkText} uses unless given its own. */
    static get shared(): SdfAtlas {
        SdfAtlas._shared ??= new SdfAtlas();

        return SdfAtlas._shared;
    }

    /** Font size glyphs are baked at, in pixels. */
    readonly size: number;
    /** Distance in raster pixels the 0 to 255 range spans. */
    readonly radius: number;
    /** Fraction of the range spent inside glyphs. */
    readonly cutoff: number;
    /** Empty space around each glyph's ink, in texels. */
    readonly pad: number;
    /** Grows by one each time the atlas starts over. Texts compare it to know their glyphs moved. */
    version = 0;

    private _data: Uint8Array;
    private _source: BufferImageSource;
    private _cData: Uint8Array;
    private _cSource: BufferImageSource;
    private _cHeight = COLOR_START;
    private _cShelves: Shelf[] = [];
    private _cNextY = 0;
    private _cDirty = false;
    private readonly _shaders = new Set<Shader>();
    private _height: number;
    private readonly _width: number;
    private readonly _maxHeight: number;
    private readonly _fonts = new Map<string, FontEntry>();
    private _shelves: Shelf[] = [];
    private _nextY = 0;
    private _dirty = false;
    private _ctx: GlyphContext | null;
    private _listening = false;
    /** Cells by their top left texel, for {@link SdfAtlas.cellAt}. Built on demand, dropped on every bake. */
    private _cells: Map<number, GlyphInk> | null = null;

    constructor(options: SdfAtlasOptions = {}) {
        this.size = options.size ?? 48;
        this.radius = options.radius ?? 16;
        this.cutoff = options.cutoff ?? 0.25;
        this.pad = Math.ceil(this.radius * (1 - this.cutoff)) + 1;
        this._width = options.width ?? 1024;
        this._height = options.height ?? 256;
        this._maxHeight = Math.max(this._height, options.maxHeight ?? 4096);
        this._data = new Uint8Array(this._width * this._height);
        this._ctx = options.context ?? null;
        this._source = this._createSource();
        this._cData = new Uint8Array(COLOR_WIDTH * this._cHeight * 4);
        this._cSource = this._createColorSource();
    }

    /**
     * The RGBA texture with the colours of colour glyphs (emoji), premultiplied. It starts small and
     * grows like {@link SdfAtlas.source}. Read it again after {@link SdfAtlas.flush}.
     */
    get colorSource(): BufferImageSource {
        return this._cSource;
    }

    /** How full the atlas is, 0 to 1: the share of its largest texture that holds glyphs. Near 1 it will start over soon. */
    get usage(): number {
        return Math.min(1, this._nextY / this._maxHeight);
    }

    /**
     * The R8 texture with every glyph. When the atlas grows it moves to a new, taller texture, and
     * the shaders it tracks follow. Read it again after {@link SdfAtlas.flush} rather than keeping it.
     */
    get source(): BufferImageSource {
        return this._source;
    }

    /**
     * @internal Points a shader's `uAtlas` at this atlas, now and whenever the texture is replaced.
     * {@link SilkText} calls it. Call {@link SdfAtlas.untrack} when the shader is destroyed.
     */
    track(shader: Shader): void {
        this._shaders.add(shader);
        shader.resources.uAtlas = this._source;
        shader.resources.uAtlasSampler = this._source.style;
        shader.resources.uColorAtlas = this._cSource;
        shader.resources.uColorSampler = this._cSource.style;
        silkGl1.hooks?.syncSizes(shader);
    }

    /** @internal Stops updating a shader passed to {@link SdfAtlas.track}. */
    untrack(shader: Shader): void {
        this._shaders.delete(shader);
    }

    /** Texture size in texels. */
    get dimensions(): [width: number, height: number] {
        return [this._width, this._height];
    }

    /** Vertical metrics of a font at {@link SdfAtlas.size}. */
    metrics(font: FontSpec): FontMetrics {
        return this._font(font).metrics;
    }

    /** Advance width of one character, or of a run of joined letters, at {@link SdfAtlas.size}, from `measureText`. */
    advance(font: FontSpec, char: string): number {
        const entry = this._font(font);
        let w = entry.advances.get(char);

        if (w === undefined) {
            const ctx = this._context(entry.css);

            w = ctx.measureText(char).width;
            entry.advances.set(char, w);
        }

        return w;
    }

    /** Kerning between two characters at {@link SdfAtlas.size}: how much closer (negative) Canvas puts them. */
    kerning(font: FontSpec, a: string, b: string): number {
        const entry = this._font(font);
        const key = a + b;
        let k = entry.kerning.get(key);

        if (k === undefined) {
            const ctx = this._context(entry.css);
            const pair = ctx.measureText(key).width;

            k = pair - this.advance(font, a) - this.advance(font, b);
            // measureText rounds on some platforms: ignore sub-pixel noise
            if (Math.abs(k) < 0.02) k = 0;
            entry.kerning.set(key, k);
        }

        return k;
    }

    /**
     * The baked glyph of a character, or of a cluster (a base with its marks, a run of joined Arabic
     * letters), baking it now if needed. Call {@link SdfAtlas.flush} to upload.
     */
    glyph(font: FontSpec, char: string): Glyph {
        const entry = this._font(font);
        let g = entry.glyphs.get(char);

        if (!g) {
            g = this._bake(entry, char);
            entry.glyphs.set(char, g);
            this._cells = null;
        }

        return g;
    }

    /**
     * @internal The font and character baked into the cell whose top left texel is (x, y), or null.
     * The Canvas renderer draws glyph shapes as text with it, since it cannot sample the field.
     */
    cellAt(x: number, y: number): GlyphInk | null {
        if (!this._cells) {
            const cells = new Map<number, GlyphInk>();
            const px = `${this.size}px`;

            for (const { css, glyphs } of this._fonts.values()) {
                const font = (size: number) => css.replace(px, `${size}px`);

                for (const [char, g] of glyphs) {
                    if (g.w > 0)
                        cells.set(g.y * this._width + g.x, { font, size: this.size, char, left: g.left, top: g.top });
                }
            }
            this._cells = cells;
        }

        return this._cells.get(y * this._width + x) ?? null;
    }

    /**
     * The box `measureText` reports for a string at {@link SdfAtlas.size}: its ink above and below
     * the baseline, and its advance. Nothing is baked. Stacked marks may reach past it, see
     * {@link SdfAtlas.ink} for the exact ink of one glyph.
     */
    measure(font: FontSpec, text: string): { ascent: number; descent: number; width: number } {
        const m = this._context(this._font(font).css).measureText(text);

        return { ascent: m.actualBoundingBoxAscent, descent: m.actualBoundingBoxDescent, width: m.width };
    }

    /**
     * Where a glyph's ink reaches, from its baked pixels, at {@link SdfAtlas.size}: up from the
     * baseline (`ascent`) and down from it (`descent`). Zero for glyphs with no ink. Bakes the glyph.
     */
    ink(font: FontSpec, char: string): { ascent: number; descent: number } {
        const g = this.glyph(font, char);

        if (g.w === 0) return { ascent: 0, descent: 0 };

        return { ascent: -(g.top + this.pad), descent: g.top + g.h - this.pad };
    }

    /** Uploads the texture if glyphs were baked since the last call. */
    flush(): void {
        if (this._cDirty) {
            this._cDirty = false;
            if (this._cSource.resource !== this._cData) {
                const old = this._cSource;

                this._cSource = this._createColorSource();
                for (const shader of this._shaders) {
                    shader.resources.uColorAtlas = this._cSource;
                    shader.resources.uColorSampler = this._cSource.style;
                    silkGl1.hooks?.syncSizes(shader);
                }
                setTimeout(() => old.destroy(), 0);
            } else this._cSource.update();
        }
        if (!this._dirty) return;
        this._dirty = false;
        if (this._source.resource !== this._data) {
            // Resizing the texture would free its GPU copy at once, but texts drawn earlier in this
            // frame may still use it: WebGPU then fails the submit. Move to a new texture and free
            // the old one after the current task, when every renderer has submitted its frame.
            const old = this._source;

            this._source = this._createSource();
            for (const shader of this._shaders) {
                shader.resources.uAtlas = this._source;
                shader.resources.uAtlasSampler = this._source.style;
                silkGl1.hooks?.syncSizes(shader);
            }
            // SilkGraphics glyphs (drawText) follow the atlas they were drawn from
            if (silkGlyphs.source === old) setGlyphSource(this._source);
            setTimeout(() => old.destroy(), 0);

            return;
        }
        this._source.update();
    }

    /** Forgets every glyph and starts over. Texts rebake what they need on their next frame. */
    clear(): void {
        this._cells = null;
        this._fonts.clear();
        this._shelves = [];
        this._nextY = 0;
        this._data.fill(0);
        this._cShelves = [];
        this._cNextY = 0;
        this._cData.fill(0);
        this._dirty = true;
        this._cDirty = true;
        this.version++;
    }

    /** Frees the texture. */
    destroy(): void {
        this._fonts.clear();
        this._shaders.clear();
        this._source.destroy();
        this._cSource.destroy();
        if (SdfAtlas._shared === this) SdfAtlas._shared = null;
    }

    // ------------------------------------------------------------------------------ internals

    private _createSource(): BufferImageSource {
        return new BufferImageSource({
            resource: this._data,
            width: this._width,
            height: this._height,
            format: 'r8unorm',
            // one channel of plain data: nothing to premultiply
            alphaMode: 'premultiplied-alpha',
            scaleMode: 'linear',
            addressMode: 'clamp-to-edge',
            autoGenerateMipmaps: false,
            label: 'silk-text-atlas',
        });
    }

    private _createColorSource(): BufferImageSource {
        return new BufferImageSource({
            resource: this._cData,
            width: COLOR_WIDTH,
            height: this._cHeight,
            format: 'rgba8unorm',
            alphaMode: 'premultiplied-alpha',
            scaleMode: 'linear',
            addressMode: 'clamp-to-edge',
            autoGenerateMipmaps: false,
            label: 'silk-text-colors',
        });
    }

    /** Shelf packing in the colour texture, which grows to {@link SdfAtlas} `maxHeight` like the other. */
    private _placeColor(w: number, h: number): { x: number; y: number } | null {
        if (w > COLOR_WIDTH) return null;
        for (const shelf of this._cShelves) {
            if (h <= shelf.h && h >= shelf.h * 0.7 && shelf.x + w <= COLOR_WIDTH) {
                const x = shelf.x;

                shelf.x += w + 1;

                return { x, y: shelf.y };
            }
        }
        while (this._cNextY + h > this._cHeight) {
            if (this._cHeight >= this._maxHeight) return null;
            const height = Math.min(this._maxHeight, this._cHeight * 2);
            const data = new Uint8Array(COLOR_WIDTH * height * 4);

            data.set(this._cData);
            this._cData = data;
            this._cHeight = height;
            this._cDirty = true;
        }
        const shelf = { y: this._cNextY, h, x: w + 1 };

        this._cShelves.push(shelf);
        this._cNextY += h + 1;

        return { x: 0, y: shelf.y };
    }

    private _context(css: string): GlyphContext {
        if (!this._ctx) {
            const canvas = DOMAdapter.get().createCanvas(256, 256);
            const ctx = canvas.getContext('2d', { willReadFrequently: true }) as unknown as GlyphContext | null;

            if (!ctx) throw new Error('[pixi-silk] SilkText needs a 2D canvas to bake glyphs');
            this._ctx = ctx;
        }
        const ctx = this._ctx;

        if (ctx.font !== css) ctx.font = css;
        if (ctx.direction !== undefined && ctx.direction !== 'ltr') ctx.direction = 'ltr';

        return ctx;
    }

    private _font(font: FontSpec): FontEntry {
        const css = fontString(font, this.size);
        let entry = this._fonts.get(css);

        if (!entry) {
            const ctx = this._context(css);
            const m = ctx.measureText(METRICS);

            entry = {
                css,
                metrics: { ascent: m.actualBoundingBoxAscent, descent: m.actualBoundingBoxDescent },
                glyphs: new Map(),
                advances: new Map(),
                kerning: new Map(),
                provisional: !fontReady(css),
            };
            if (entry.provisional) this._watchFonts();
            this._fonts.set(css, entry);
        }

        return entry;
    }

    private _bake(entry: FontEntry, char: string): Glyph {
        if (char.trim() === '' || char === OBJECT) return { ...NO_INK, left: 0, top: 0 };
        const ctx = this._context(entry.css);
        const m = ctx.measureText(char);
        const pad = this.pad;
        // Canvas bounding boxes are not reliable for stacked marks (Burmese, Thai, Indic) and
        // emoji: draw with room to spare and find the ink in the pixels instead.
        let slack = Math.ceil(this.size * 0.5);
        let found: { x0: number; y0: number; x1: number; y1: number; pixels: ArrayLike<number>; rw: number } | null =
            null;
        let penX = 0;
        let baseY = 0;

        for (let attempt = 0; attempt < 3; attempt++) {
            const left = Math.max(0, Math.ceil(m.actualBoundingBoxLeft));
            const right = Math.max(Math.ceil(m.actualBoundingBoxRight), Math.ceil(m.width));
            const ascent = Math.max(0, Math.ceil(m.actualBoundingBoxAscent));
            const descent = Math.max(0, Math.ceil(m.actualBoundingBoxDescent));
            const rw = left + right + 2 * slack;
            const rh = ascent + descent + 2 * slack;
            const canvas = ctx.canvas;

            if (canvas.width < rw || canvas.height < rh) {
                canvas.width = Math.max(canvas.width, rw);
                canvas.height = Math.max(canvas.height, rh);
                // resizing a canvas resets its state
                ctx.font = entry.css;
                if (ctx.direction !== undefined) ctx.direction = 'ltr';
            }
            ctx.textBaseline = 'alphabetic';
            ctx.textAlign = 'left';
            ctx.fillStyle = '#000';
            ctx.clearRect(0, 0, rw, rh);
            penX = slack + left;
            baseY = slack + ascent;
            ctx.fillText(char, penX, baseY);
            const pixels = ctx.getImageData(0, 0, rw, rh).data;
            const ink = inkBox(pixels, rw, rh);

            if (!ink) return { ...NO_INK, left: 0, top: 0 };
            found = { ...ink, pixels, rw };
            // ink that reaches the edge of the raster may go on past it: draw again with more room
            if (ink.x0 > 0 && ink.y0 > 0 && ink.x1 < rw && ink.y1 < rh) break;
            slack *= 2;
        }
        if (!found) return { ...NO_INK, left: 0, top: 0 };
        const { x0, y0, x1, y1, pixels, rw } = found;
        const w = x1 - x0 + 2 * pad;
        const h = y1 - y0 + 2 * pad;
        // the ink, padded, as coverage for the distance transform
        const cell = new Uint8Array(w * h);

        for (let row = y0; row < y1; row++) {
            for (let col = x0; col < x1; col++)
                cell[(row - y0 + pad) * w + col - x0 + pad] = pixels[(row * rw + col) * 4 + 3];
        }
        const field = sdfFromAlpha(cell, w, h, this.radius, this.cutoff, 1);
        let at = this._place(w, h);

        if (!at) {
            // full: start over, keeping this font's measurements, and bake into the empty atlas
            console.warn('[pixi-silk] SilkText atlas is full; starting over with the glyphs in use');
            this.clear();
            entry.glyphs.clear();
            this._fonts.set(entry.css, entry);
            at = this._place(w, h);
            if (!at) return { ...NO_INK, left: 0, top: 0 };
        }
        const data = this._data;
        const W = this._width;

        for (let row = 0; row < h; row++) data.set(field.subarray(row * w, row * w + w), (at.y + row) * W + at.x);
        this._dirty = true;
        const glyph: Glyph = { x: at.x, y: at.y, w, h, left: x0 - pad - penX, top: y0 - pad - baseY };

        // drawn in black: pixels with colour mean a colour font (emoji). Keep its colours too.
        if (hasColor(pixels, rw, x0, y0, x1, y1)) {
            const c = this._placeColor(w, h);

            if (c) {
                const cd = this._cData;

                for (let row = y0; row < y1; row++) {
                    for (let col = x0; col < x1; col++) {
                        const src = (row * rw + col) * 4;
                        const dst = ((c.y + row - y0 + pad) * COLOR_WIDTH + c.x + col - x0 + pad) * 4;
                        const a = pixels[src + 3];

                        cd[dst] = (pixels[src] * a) / 255;
                        cd[dst + 1] = (pixels[src + 1] * a) / 255;
                        cd[dst + 2] = (pixels[src + 2] * a) / 255;
                        cd[dst + 3] = a;
                    }
                }
                this._cDirty = true;
                glyph.color = c;
            }
        }

        return glyph;
    }

    /** Shelf packing: rows of similar height, left to right. Grows the texture, or null when it cannot. */
    private _place(w: number, h: number): { x: number; y: number } | null {
        if (w > this._width) return null;
        for (const shelf of this._shelves) {
            if (h <= shelf.h && h >= shelf.h * 0.7 && shelf.x + w <= this._width) {
                const x = shelf.x;

                shelf.x += w + 1;

                return { x, y: shelf.y };
            }
        }
        while (this._nextY + h > this._height) {
            if (this._height >= this._maxHeight) return null;
            this._grow();
        }
        const shelf = { y: this._nextY, h, x: w + 1 };

        this._shelves.push(shelf);
        this._nextY += h + 1;

        return { x: 0, y: shelf.y };
    }

    private _grow(): void {
        const height = Math.min(this._maxHeight, this._height * 2);
        const data = new Uint8Array(this._width * height);

        data.set(this._data);
        this._data = data;
        this._height = height;
        this._dirty = true;
    }

    private _watchFonts(): void {
        const fonts = (globalThis as { document?: { fonts?: FontFaceSet } }).document?.fonts;

        if (this._listening || !fonts) return;
        this._listening = true;
        fonts.addEventListener('loadingdone', () => {
            let stale = false;

            for (const entry of this._fonts.values()) if (entry.provisional && fontReady(entry.css)) stale = true;
            if (stale) this.clear();
        });
    }
}

/** True when the font can be drawn now (always true outside a browser). */
function fontReady(css: string): boolean {
    const fonts = (globalThis as { document?: { fonts?: FontFaceSet } }).document?.fonts;

    try {
        return fonts ? fonts.check(css) : true;
    } catch {
        return true;
    }
}

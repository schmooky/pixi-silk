import {
    Bounds,
    Buffer,
    BufferImageSource,
    BufferUsage,
    Color,
    type ColorSource,
    type DestroyOptions,
    Geometry,
    type InstructionSet,
    Mesh,
    type PointData,
    type Renderer,
    type RenderLayer,
    type Shader,
    type UniformGroup,
} from 'pixi.js';
import { GradientAtlas } from './atlas';
import { parseColor, type RGBA } from './color';
import {
    CAP0_SHIFT,
    CAP1_SHIFT,
    Cap,
    Extend,
    Flag,
    INSTANCE_ATTRIBUTES,
    Join,
    PATH_CHUNK,
    POLY_WIDTH,
    Prim,
    STRIDE,
    TAU,
} from './constants';
import { catmullRom, flattenCubic, flattenQuadratic, monotoneX, type PointsInput, toFlat } from './curves';
import { requestFrame } from './frames';
import { ConicGradient, Gradient, type ShapeFrame } from './gradient';
import { hitTest } from './hit';
import { drawPath, parseSvgPath } from './path';
import { createSilkShader } from './shader';
import { bindGlyphs, routePipe, silkGl1, silkGlyphs } from './shader-slot';
import { joinPolygon, type NearWindow, nearWindows, type StrokeWindow } from './stroke';

// ---------------------------------------------------------------------------------------------
// Public style types
// ---------------------------------------------------------------------------------------------

/**
 * A blur that changes across the shape, like Figma's progressive layer blur. The radius goes from
 * `from` at one edge of the shape to `to` at the opposite edge, along `angle`.
 */
export interface ProgressiveBlur {
    /** Blur at the start edge (standard deviation, local units). */
    from: number;
    /** Blur at the end edge. */
    to: number;
    /** Direction from the start edge to the end edge, in radians. Default `Math.PI / 2` (top to bottom). */
    angle?: number;
}

/**
 * A shadow drawn inside the shape from its own distance field, with Figma's semantics. The shape is
 * moved by `x` and `y`, shrunk by `spread` and blurred. What it no longer covers is shaded.
 */
export interface InnerShadow {
    /** Colour, any Pixi `ColorSource`. Default black. */
    color?: ColorSource;
    /** Opacity from 0 to 1. Default 1. */
    alpha?: number;
    /** Horizontal offset, local units. Positive moves the shadow right. Default 0. */
    x?: number;
    /** Vertical offset, local units. Positive moves the shadow down. Default 0. */
    y?: number;
    /** Blur (standard deviation, local units). Default 0. */
    blur?: number;
    /** Grows the shadow inwards. Negative values make it thinner. Default 0. */
    spread?: number;
    /** `add` paints it plus-lighter: it brightens what is underneath. Default `normal`. */
    blend?: 'normal' | 'add';
}

/** How a fill is painted: colour or gradient, opacity, blur with spread, blend mode and inner shadows. */
export interface FillStyle {
    /** Colour, any Pixi `ColorSource`. With a gradient, it tints the gradient. */
    color?: ColorSource;
    /** Opacity from 0 to 1. Default 1. */
    alpha?: number;
    /** Gradient paint. `color` (if given) tints it. */
    gradient?: Gradient;
    /**
     * Gaussian blur (standard deviation, local units) for glows and soft shadows. A
     * {@link ProgressiveBlur} changes the radius across the shape.
     */
    blur?: number | ProgressiveBlur;
    /** Grows the shape by this many local units before it is blurred, like a Figma shadow spread. Negative shrinks it. */
    spread?: number;
    /**
     * `add` paints plus-lighter: colours add to what is underneath, so overlapping glows bloom
     * towards white. Default `normal`.
     */
    blend?: 'normal' | 'add';
    /** One or more shadows inside closed shapes, drawn in order on top of the fill. */
    innerShadow?: InnerShadow | InnerShadow[];
    /**
     * Paints every closed shape of the active path as one shape: their distance fields merge, so
     * overlaps are painted once and blur, anti-aliasing and opacity show no seam where they meet.
     * Polygons from `poly()` and `moveTo()` join in too, each subpath on its own. With `stroke()`,
     * the stroke follows the outline of the union, and open paths merge into one stroke.
     * Default false.
     */
    union?: boolean;
    /**
     * Combines the closed shapes of the active path into one shape.
     * `subtract` takes every later shape out of the first one, `intersect` keeps what they all
     * cover, and `exclude` keeps what an odd number of them cover. `union` is the same as
     * `union: true`. A path from `moveTo()` or `svgPath()` takes part as one shape, even-odd.
     * With `stroke()`, the stroke follows the outline of the result. See {@link SilkGraphics.boolean}
     * for nested operations. Default none: every shape is painted on its own.
     */
    op?: ShapeOp;
}

/**
 * A shape operation: `union` merges, `subtract` cuts the later shapes out of the first,
 * `intersect` keeps the overlap, and `exclude` keeps what is covered an odd number of times.
 */
export type ShapeOp = 'union' | 'subtract' | 'intersect' | 'exclude';

/** What `fill()` accepts: any Pixi colour, a gradient or a {@link FillStyle}. */
export type FillInput = ColorSource | Gradient | FillStyle;

/** Shape of the ends of open paths and of every dash: flat, round or square. */
export type LineCap = 'butt' | 'round' | 'square';

/** How a stroke is painted: width (or tapered widths), alignment, caps, dashes, plus everything in {@link FillStyle}. */
export interface StrokeStyle extends FillStyle {
    /**
     * Default 1. On polylines an array tapers the stroke: `[start, end]` interpolates along the
     * path length, one value per point sets each vertex.
     */
    width?: number | number[];
    /** `inside` | `center` | `outside`, or Pixi's numeric alignment (1 inside, 0.5 center, 0 outside). */
    alignment?: 'inside' | 'center' | 'outside' | number;
    /** Ends of open paths and of dashes. Default `butt` (Pixi default). */
    cap?: LineCap;
    /** `[dash, gap]` or a single number for equal dash and gap. A 0 dash with round caps gives dots. */
    dash?: number | [number, number];
    /** Shifts the dash pattern along the path, in local units. Default 0. */
    dashOffset?: number;
    /** On closed outlines stretch the pattern so it tiles without a seam. Default true. */
    dashFit?: boolean;
    /** Shade a round arc tip where it touches its start cap, near one full turn. Default true. */
    tipShadow?: boolean;
    /**
     * How segments meet at the corners of paths, polygons and sharp rects, triangles and stars.
     * `miter` extends the outer edges to a point, `bevel` cuts the corner flat, `round` rounds it.
     * Default `miter`, as in Canvas 2D, SVG and Pixi.
     */
    join?: LineJoin;
    /**
     * A miter longer than this many half line widths becomes a bevel, as in Canvas 2D and SVG.
     * Default 10.
     */
    miterLimit?: number;
}

/** Shape of the corners where two segments of a stroke meet. */
export type LineJoin = 'miter' | 'bevel' | 'round';

/** What `stroke()` accepts: any Pixi colour, a gradient or a {@link StrokeStyle}. */
export type StrokeInput = ColorSource | Gradient | StrokeStyle;

/** Options of `polyline()`: closed loops and monotone or Catmull-Rom smoothing of the points. */
export interface PolylineOptions {
    /** Connect the last point back to the first. Default false. */
    closed?: boolean;
    /** Resample through a smooth curve. `monotone` never overshoots (charts), `catmull` for free paths. */
    smooth?: false | 'monotone' | 'catmull';
    /** Sample spacing for smoothing, local units. Default 2. */
    step?: number;
}

/** Options of `area()`: monotone smoothing of the series and its sample spacing. */
export interface AreaOptions {
    /** `monotone` draws a smooth curve through the points that never overshoots. Default false. */
    smooth?: false | 'monotone';
    /** Sample spacing for smoothing, local units. Default 2. */
    step?: number;
}

/** Per-object rendering settings of a {@link SilkGraphics}: dithering, anti-aliasing width and hairline threshold. */
export interface SilkGraphicsOptions {
    /** Dither amplitude in 8-bit steps (0 disables). Applied to gradients and blurs only. Default 1. */
    dither?: number;
    /** AA ramp width in device pixels. 1 = crisp box filter. Default 1. */
    aaWidth?: number;
    /** Strokes thinner than this (device px) keep this width and fade instead. Default 1. */
    minStrokePx?: number;
    /** Pixi label of the object, for debugging. Default `SilkGraphics`. */
    label?: string;
    /**
     * Set false to keep this object out of batches: it gets a draw call of its own. Only matters
     * after `enableSilkBatching()`. Default true.
     */
    batch?: boolean;
}

// ---------------------------------------------------------------------------------------------
// Internal shapes
// ---------------------------------------------------------------------------------------------

/** Shapes are stored already transformed. `k` is the uniform scale of the transform, used for widths. */
type Shape = { k: number } & (
    | {
          kind: 'rect';
          cx: number;
          cy: number;
          hw: number;
          hh: number;
          r: [number, number, number, number];
          smoothing: number;
          rot: number;
      }
    | { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number; rot: number }
    | { kind: 'arc'; cx: number; cy: number; r: number; start: number; sweep: number }
    | { kind: 'sector'; cx: number; cy: number; r0: number; r1: number; start: number; sweep: number; corner: number }
    | { kind: 'path'; subpaths: SubPath[] }
    | { kind: 'area'; top: number[]; bottom: number[] }
    | { kind: 'heart'; cx: number; cy: number; size: number; round: number; rot: number }
    | {
          kind: 'star';
          cx: number;
          cy: number;
          n: number;
          r: number;
          en: number;
          rot: number;
          corner: number;
          ri: number;
      }
    | { kind: 'triangle'; pts: number[]; corner: number }
    | {
          kind: 'glyph';
          cx: number;
          cy: number;
          hw: number;
          hh: number;
          /** The cell in atlas texels: x0, y0, x1, y1. */
          cell: [number, number, number, number];
          radius: number;
          cutoff: number;
          rot: number;
      }
    | { kind: 'boolean'; op: number; a: Shape[]; b: Shape[] }
);

interface Affine {
    a: number;
    b: number;
    c: number;
    d: number;
    tx: number;
    ty: number;
}

interface SubPath {
    pts: number[];
    closed: boolean;
}

interface Inner {
    rgba: RGBA;
    x: number;
    y: number;
    blur: number;
    spread: number;
    add: boolean;
}

interface Paint {
    rgba: RGBA;
    gradient: Gradient | null;
    blur: number;
    /** Progressive blur end, or -1 for a uniform blur. */
    blurTo: number;
    blurAngle: number;
    spread: number;
    add: boolean;
    inner: Inner[];
    union: boolean;
    /** Shape operation (an {@link OP} id) of the shapes it paints, or -1 to paint each on its own. */
    op: number;
}

const NO_FX = { blurTo: -1, blurAngle: 0, spread: 0, add: false, inner: [] as Inner[], union: false, op: -1 };
/** Shape operation ids in the records of a Prim.Union instance. PUSH starts a new operand. */
const OP: Record<ShapeOp, number> = { union: 0, subtract: 1, intersect: 2, exclude: 3 };
const PUSH = 4;
/** Record type that combines the two topmost operands with its op. */
const POP = 255;
/** Operands a shape operation can hold at once: the shader's stack. */
const OP_STACK = 8;

interface Stroke extends Paint {
    width: number;
    /** Tapered polylines: `[start, end]` or one width per point. */
    widths: number[] | null;
    align: number;
    cap: Cap;
    dash: [number, number] | null;
    dashOffset: number;
    dashFit: boolean;
    tipShadow: boolean;
    join: Join;
    miterLimit: number;
}

interface LastEmit {
    shapes: Shape[];
    start: number;
    fill: Paint;
    /** Path texels before the fill, so a merged stroke can rewind them too. */
    polyStart: number;
    /** Instances the fill emitted. */
    count: number;
}

/** A subpath of a stroked path, as written to the path texture. */
interface StrokeSub {
    pts: number[];
    closed: boolean;
    segs: number;
    /** Header texel. */
    hdr: number;
    cum: number[];
}

/** Segments `s .. s + count` of a subpath. */
type StrokeWin = StrokeWindow<StrokeSub>;

/** A window another instance owns, with that instance's key. */
type StrokeNear = NearWindow<StrokeSub>;

/** Gradient row shared by the instances of one stroked path. */
interface StrokeCtx {
    stroke: Stroke;
    frame: ShapeFrame;
    row: number;
    gradFlags: number;
}

const CLOSED_KINDS = new Set(['rect', 'ellipse', 'sector', 'heart', 'star', 'triangle', 'glyph']);
const FILL_KEYS = [
    'color',
    'alpha',
    'gradient',
    'blur',
    'spread',
    'blend',
    'innerShadow',
    'width',
    'alignment',
    'cap',
    'dash',
    'dashOffset',
    'dashFit',
    'tipShadow',
    'join',
    'miterLimit',
    'union',
    'op',
];
const CAPS: Record<LineCap, Cap> = { butt: Cap.Butt, round: Cap.Round, square: Cap.Square };
const JOINS: Record<LineJoin, Join> = { miter: Join.Miter, bevel: Join.Bevel, round: Join.Round };
const EXTEND: Record<string, Extend> = { pad: Extend.Pad, repeat: Extend.Repeat, reflect: Extend.Reflect };
const HEART_W = 1.2071; // width of the unit heart (height 1.1036)
const HEART_H = 1.1036;

let warnedAreaRotation = false;
let warnedOpDepth = false;

function scalePaint<T extends Paint>(p: T, k: number): T {
    if (k === 1) return p;

    return {
        ...p,
        blur: p.blur * k,
        blurTo: p.blurTo < 0 ? -1 : p.blurTo * k,
        spread: p.spread * k,
        inner: p.inner.map((s) => ({ ...s, blur: s.blur * k, spread: s.spread * k })),
    };
}

function scaleStroke(st: Stroke, k: number): Stroke {
    if (k === 1) return st;

    return {
        ...st,
        width: st.width * k,
        widths: st.widths ? st.widths.map((w) => w * k) : null,
        blur: st.blur * k,
        blurTo: st.blurTo < 0 ? -1 : st.blurTo * k,
        spread: st.spread * k,
        dash: st.dash ? [st.dash[0] * k, st.dash[1] * k] : null,
        dashOffset: st.dashOffset * k,
    };
}

function isStyleObject(v: unknown): v is FillStyle & StrokeStyle {
    if (typeof v !== 'object' || v === null || Array.isArray(v) || v instanceof Color || ArrayBuffer.isView(v))
        return false;

    return FILL_KEYS.some((k) => k in v);
}

function resolveInner(s: InnerShadow): Inner {
    return {
        rgba: parseColor(s.color ?? 0x000000, s.alpha ?? 1),
        x: s.x ?? 0,
        y: s.y ?? 0,
        blur: Math.max(0, s.blur ?? 0),
        spread: s.spread ?? 0,
        add: s.blend === 'add',
    };
}

function resolvePaint(
    input: FillInput | StrokeInput | undefined,
): Paint & Omit<StrokeStyle, 'gradient' | 'blur' | 'spread' | 'blend' | 'innerShadow' | 'union' | 'op'> {
    if (input instanceof Gradient) return { rgba: [1, 1, 1, 1], gradient: input, blur: 0, ...NO_FX };
    if (input === undefined || input === null) return { rgba: [1, 1, 1, 1], gradient: null, blur: 0, ...NO_FX };
    if (isStyleObject(input)) {
        const { blur, spread, blend, innerShadow, union, op, ...rest } = input;
        const progressive = typeof blur === 'object' && blur !== null;
        const shadows = innerShadow === undefined ? [] : Array.isArray(innerShadow) ? innerShadow : [innerShadow];

        return {
            ...rest,
            rgba: parseColor(input.color ?? 0xffffff, input.alpha ?? 1),
            gradient: input.gradient ?? null,
            blur: Math.max(0, progressive ? blur.from : (blur ?? 0)),
            blurTo: progressive ? Math.max(0, blur.to) : -1,
            blurAngle: progressive ? (blur.angle ?? Math.PI / 2) : 0,
            spread: spread ?? 0,
            add: blend === 'add',
            inner: shadows.map(resolveInner),
            union: union === true || op === 'union',
            op: op !== undefined ? (OP[op] ?? -1) : union === true ? OP.union : -1,
        };
    }

    return { rgba: parseColor(input as ColorSource), gradient: null, blur: 0, ...NO_FX };
}

function resolveStroke(input: StrokeInput | undefined): Stroke {
    const p = resolvePaint(input);
    let align = 0;

    if (typeof p.alignment === 'number') align = 1 - 2 * p.alignment;
    else if (p.alignment === 'inside') align = -1;
    else if (p.alignment === 'outside') align = 1;
    let dash: [number, number] | null = null;

    if (p.dash !== undefined) {
        dash = typeof p.dash === 'number' ? [p.dash, p.dash] : [p.dash[0], p.dash[1]];
        if (dash[0] + dash[1] <= 0) dash = null;
    }

    const widths = Array.isArray(p.width) && p.width.length ? p.width.map((w) => Math.max(0, w)) : null;

    return {
        rgba: p.rgba,
        gradient: p.gradient,
        blur: p.blur,
        blurTo: p.blurTo,
        blurAngle: p.blurAngle,
        spread: p.spread,
        add: p.add,
        inner: [],
        union: p.union,
        op: p.op,
        width: widths ? Math.max(...widths) : Math.max(0, (p.width as number | undefined) ?? 1),
        widths,
        align: Math.max(-1, Math.min(1, align)),
        cap: CAPS[p.cap ?? 'butt'] ?? Cap.Butt,
        dash,
        dashOffset: p.dashOffset ?? 0,
        dashFit: p.dashFit ?? true,
        tipShadow: p.tipShadow ?? true,
        join: JOINS[p.join ?? 'miter'] ?? Join.Miter,
        miterLimit: Math.max(1, p.miterLimit ?? 10),
    };
}

/** Exponent that makes a superellipse corner of radius r*(1+s) hug the same diagonal as a circle of radius r. */
function squircleExponent(s: number): number {
    if (s <= 0) return 2;

    return -1 / Math.log2(1 - 0.29289 / (1 + s));
}

function arcExtent(cx: number, cy: number, r: number, start: number, sweep: number, out: number[]): void {
    const include = (a: number) => {
        const x = cx + r * Math.cos(a);
        const y = cy + r * Math.sin(a);

        if (x < out[0]) out[0] = x;
        if (y < out[1]) out[1] = y;
        if (x > out[2]) out[2] = x;
        if (y > out[3]) out[3] = y;
    };

    if (Math.abs(sweep) >= TAU - 1e-6) {
        include(0);
        include(Math.PI / 2);
        include(Math.PI);
        include(-Math.PI / 2);

        return;
    }
    const lo = Math.min(start, start + sweep);
    const hi = Math.max(start, start + sweep);

    include(lo);
    include(hi);
    for (let k = Math.ceil(lo / (Math.PI / 2)); k * (Math.PI / 2) <= hi; k++) include(k * (Math.PI / 2));
}

function pointsBox(pts: number[], out: number[]): void {
    for (let i = 0; i < pts.length; i += 2) {
        const x = pts[i];
        const y = pts[i + 1];

        if (x < out[0]) out[0] = x;
        if (y < out[1]) out[1] = y;
        if (x > out[2]) out[2] = x;
        if (y > out[3]) out[3] = y;
    }
}

/** Removes consecutive duplicates and a closing duplicate of the first point. `keep` maps to input indices. */
function cleanPoints(pts: number[], closed: boolean): { pts: number[]; keep: number[] } {
    const out: number[] = [];
    const keep: number[] = [];

    for (let i = 0; i < pts.length; i += 2) {
        const n = out.length;

        if (n >= 2 && Math.abs(out[n - 2] - pts[i]) < 1e-9 && Math.abs(out[n - 1] - pts[i + 1]) < 1e-9) continue;
        out.push(pts[i], pts[i + 1]);
        keep.push(i / 2);
    }
    if (closed && out.length >= 4) {
        const n = out.length;

        if (Math.abs(out[0] - out[n - 2]) < 1e-9 && Math.abs(out[1] - out[n - 1]) < 1e-9) {
            out.length = n - 2;
            keep.length -= 1;
        }
    }

    return { pts: out, keep };
}

// ---------------------------------------------------------------------------------------------
// Geometry: a unit quad + an interleaved instance buffer
// ---------------------------------------------------------------------------------------------

/**
 * Geometry behind every {@link SilkGraphics}: one unit quad plus an interleaved instance buffer
 * of 44 floats (`STRIDE`) per primitive. You rarely need it directly.
 */
export class SilkGeometry extends Geometry {
    /** Per-primitive data, 44 floats each. It grows on demand and never shrinks, so `clear()` reuses it. */
    readonly instanceBuffer: Buffer;
    /** Bounds of everything drawn, in local units (includes stroke widths and blur). */
    readonly localBounds: Bounds = new Bounds();

    constructor() {
        const instanceBuffer = new Buffer({
            data: new Float32Array(STRIDE * 32),
            usage: BufferUsage.VERTEX | BufferUsage.COPY_DST,
            label: 'silk-instances',
            shrinkToFit: false,
        });
        const attributes: Record<
            string,
            {
                buffer: Buffer | Float32Array;
                format: 'float32x2' | 'float32x4';
                stride: number;
                offset: number;
                instance?: boolean;
            }
        > = {
            aCorner: { buffer: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), format: 'float32x2', stride: 8, offset: 0 },
        };

        INSTANCE_ATTRIBUTES.forEach((name, i) => {
            attributes[name] = {
                buffer: instanceBuffer,
                format: 'float32x4',
                stride: STRIDE * 4,
                offset: i * 16,
                instance: true,
            };
        });
        super({ attributes, indexBuffer: new Uint16Array([0, 1, 2, 0, 2, 3]), instanceCount: 0 });
        this.instanceBuffer = instanceBuffer;
    }

    override get bounds(): Bounds {
        return this.localBounds;
    }
}

// ---------------------------------------------------------------------------------------------
// SilkGraphics
// ---------------------------------------------------------------------------------------------

/**
 * A PixiJS display object with a `Graphics`-like API. Every primitive is a signed distance field
 * evaluated per pixel, so edges stay sharp at any zoom, rotation and device pixel ratio. Each
 * object is one instanced draw call, and `enableSilkBatching()` merges neighbours further.
 *
 * It renders on WebGL2. For WebGPU, call `enableWebGPU()` from `pixi-silk/webgpu` before the first
 * SilkGraphics, or create the app with `createSilkApp({ preference: 'webgpu' })`. For Pixi's WebGL1
 * fallback, use `enableWebGL1()` from `pixi-silk/webgl1`.
 *
 * Shapes go on the active path and are painted by {@link SilkGraphics.fill | fill()} or
 * {@link SilkGraphics.stroke | stroke()}. `stroke()` right after `fill()` paints the same shapes.
 * Redrawing every frame is cheap, because {@link SilkGraphics.clear | clear()} keeps the buffers.
 *
 * @example
 * ```ts
 * const g = new SilkGraphics()
 *     .roundRect(0, 0, 160, 80, 20, 0.6).fill(0x1c1c1e)
 *     .arc(80, 40, 28, -Math.PI / 2, Math.PI).stroke({ width: 8, cap: 'round', color: 0x30d158 });
 * app.stage.addChild(g);
 * ```
 */
export class SilkGraphics extends Mesh<SilkGeometry, Shader> {
    /** Settings for new objects. Change them before you create any SilkGraphics. */
    static defaults: Required<Omit<SilkGraphicsOptions, 'label' | 'batch'>> = { dither: 1, aaWidth: 1, minStrokePx: 1 };

    /** @internal Render pipe of new objects: `silk` once batching is on (see `enableSilkBatching`). */
    static _pipeId = 'mesh';

    /** @internal Adds the batching pipe to a renderer that lacks it (set by `enableSilkBatching`). */
    static _installPipe: ((renderer: Renderer) => void) | null = null;

    /** @internal Bumped on every change a batch has to copy again. */
    _version = 0;

    /** @internal The pipe this object renders with on WebGL and WebGPU: `mesh`, or `silk` when it batches. */
    private readonly _gpuPipe: string;

    private _f: Float32Array;
    private _count = 0;
    /** Shapes of the active path. fill() and stroke() consume them without clearing, like Pixi's GraphicsContext. */
    private _pending: Shape[] = [];
    private _consumed = false;
    private _last: LastEmit | null = null;
    /** Gradient ramps this graphics holds a reference to (key -> atlas row). */
    private _rows = new Map<string, number>();
    private _cursor: [number, number] | null = null;
    private _m: Affine = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    private _mStack: Affine[] = [];
    private readonly _box = [0, 0, 0, 0];
    private readonly _silk: Float32Array;
    private readonly _uniforms: UniformGroup;
    /** Edges of filled paths, one (ax, ay, bx, by) texel each, read by the shader. */
    private _poly = new Float32Array(POLY_WIDTH * 4);
    private _polyCount = 0;
    private _polyDirty = false;
    private readonly _polySource: BufferImageSource;

    constructor(options: SilkGraphicsOptions = {}) {
        const geometry = new SilkGeometry();
        const settings = { ...SilkGraphics.defaults, ...options };
        const polys = new BufferImageSource({
            resource: new Float32Array(POLY_WIDTH * 4),
            width: POLY_WIDTH,
            height: 1,
            format: 'rgba32float',
            alphaMode: 'premultiplied-alpha',
            scaleMode: 'nearest',
            autoGenerateMipmaps: false,
            label: 'silk-paths',
        });
        const shader = createSilkShader(settings, polys);

        super({ geometry, shader, label: options.label ?? 'SilkGraphics' });
        this._gpuPipe = options.batch === false ? 'mesh' : SilkGraphics._pipeId;
        (this as { renderPipeId: string }).renderPipeId = this._gpuPipe;
        this._polySource = polys;
        // pixi-silk/webgl1: instances are read from a texture, indexed by a per-instance attribute
        if (shader.resources.uInstances) silkGl1.hooks?.attach(geometry);
        this._f = geometry.instanceBuffer.data as Float32Array;
        this._uniforms = shader.resources.silkUniforms as UniformGroup;
        this._silk = this._uniforms.uniforms.uSilk as Float32Array;
    }

    /**
     * Number of primitives drawn, one instance each. A fill with blur, a dashed stroke or a long
     * path can emit several. 0 after `clear()`.
     */
    get primitiveCount(): number {
        return this._count;
    }

    /** Dither amplitude in 8-bit steps for gradients and blurs (0 disables). Default 1. */
    get dither(): number {
        return this._silk[0];
    }

    /** Takes effect on the next render. With batching on, objects regroup by their settings. */
    set dither(v: number) {
        this._setting(0, v);
    }

    /** Width of the anti-aliasing ramp in device pixels. 1 is a crisp box filter, larger is softer. Default 1. */
    get aaWidth(): number {
        return this._silk[1];
    }

    /** Takes effect on the next render. With batching on, objects regroup by their settings. */
    set aaWidth(v: number) {
        this._setting(1, v);
    }

    /** Strokes thinner than this many device pixels keep this width and fade instead (hairlines). Default 1. */
    get minStrokePx(): number {
        return this._silk[2];
    }

    /** Takes effect on the next render. With batching on, objects regroup by their settings. */
    set minStrokePx(v: number) {
        this._setting(2, v);
    }

    /** @internal Dither, AA width and hairline settings, as the shader reads them. */
    get _settings(): Float32Array {
        return this._silk;
    }

    /** @internal What a batch copies: instances and path texels. */
    get _batchSource(): { f: Float32Array; count: number; poly: Float32Array; polyCount: number } {
        return { f: this._f, count: this._count, poly: this._poly, polyCount: this._polyCount };
    }

    private _setting(i: number, v: number): void {
        this._silk[i] = v;
        this._version++;
        this._uniforms.update();
        // batches group objects by settings: regroup
        if (this.parentRenderGroup) this.parentRenderGroup.structureDidChange = true;
    }

    // -------------------------------------------------------------------------------- transform

    /**
     * Pushes the current drawing transform on a stack, as in Pixi's GraphicsContext. The transform
     * applies to shapes drawn after it, not to the display object.
     */
    save(): this {
        this._mStack.push({ ...this._m });

        return this;
    }

    /** Pops the transform pushed by the matching {@link SilkGraphics.save | save()}. Does nothing on an empty stack. */
    restore(): this {
        const m = this._mStack.pop();

        if (m) this._m = m;

        return this;
    }

    /** Resets the drawing transform to identity. The `save()` stack is kept. */
    resetTransform(): this {
        this._m = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

        return this;
    }

    /**
     * Replaces the drawing transform with the matrix `[a c tx; b d ty]`. Skew is not supported:
     * shapes take the rotation and the scale of each axis, and widths take the uniform scale.
     */
    setTransform(a: number, b: number, c: number, d: number, tx: number, ty: number): this {
        this._m = { a, b, c, d, tx, ty };

        return this;
    }

    /** Moves the drawing coordinate system. Shapes drawn next are offset by (x, y), local units. `y` defaults to `x`. */
    translateTransform(x: number, y: number = x): this {
        const m = this._m;

        m.tx += m.a * x + m.c * y;
        m.ty += m.b * x + m.d * y;

        return this;
    }

    /**
     * Scales the drawing coordinate system. `y` defaults to `x`. Stroke widths, dashes and blur
     * scale with the uniform part, the square root of the determinant.
     */
    scaleTransform(x: number, y: number = x): this {
        const m = this._m;

        m.a *= x;
        m.b *= x;
        m.c *= y;
        m.d *= y;

        return this;
    }

    /** Rotates the drawing coordinate system by `angle` radians, clockwise on screen. */
    rotateTransform(angle: number): this {
        const m = this._m;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const { a, b, c, d } = m;

        m.a = a * cos + c * sin;
        m.b = b * cos + d * sin;
        m.c = c * cos - a * sin;
        m.d = d * cos - b * sin;

        return this;
    }

    private _x(x: number, y: number): number {
        return this._m.a * x + this._m.c * y + this._m.tx;
    }

    private _y(x: number, y: number): number {
        return this._m.b * x + this._m.d * y + this._m.ty;
    }

    private _pts(pts: number[]): number[] {
        const m = this._m;

        if (m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1 && m.tx === 0 && m.ty === 0) return pts;
        const out = new Array<number>(pts.length);

        for (let i = 0; i < pts.length; i += 2) {
            out[i] = this._x(pts[i], pts[i + 1]);
            out[i + 1] = this._y(pts[i], pts[i + 1]);
        }

        return out;
    }

    /** Uniform scale of the current transform. */
    private get _k(): number {
        return Math.sqrt(Math.abs(this._m.a * this._m.d - this._m.b * this._m.c));
    }

    private get _rot(): number {
        return Math.atan2(this._m.b, this._m.a);
    }

    /** Maps an angle through the transform's linear part. */
    private _angle(angle: number): number {
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);

        return Math.atan2(this._m.b * cos + this._m.d * sin, this._m.a * cos + this._m.c * sin);
    }

    private get _mirrored(): boolean {
        return this._m.a * this._m.d - this._m.b * this._m.c < 0;
    }

    // ----------------------------------------------------------------------------------- shapes

    /** Rectangle with its top-left corner at (x, y). A negative width or height flips it to the other side. */
    rect(x: number, y: number, w: number, h: number): this {
        return this.roundRect(x, y, w, h, 0);
    }

    /**
     * Rectangle with rounded corners. `smoothing` above 0 turns the corners into squircles.
     * Negative radii count as 0.
     *
     * @param radius - one radius or `[topLeft, topRight, bottomRight, bottomLeft]`, local units.
     *   Missing entries copy the first (and the top-right for bottom-left), as in CSS.
     * @param smoothing - 0..1 continuous-curvature ("squircle") corners, iOS uses about 0.6. Default 0.
     */
    roundRect(x: number, y: number, w: number, h: number, radius: number | number[] = 0, smoothing = 0): this {
        if (w < 0) {
            x += w;
            w = -w;
        }
        if (h < 0) {
            y += h;
            h = -h;
        }
        const k = this._k;
        const list = typeof radius === 'number' ? [radius] : radius;
        const r = [
            list[0] ?? 0,
            list[1] ?? list[0] ?? 0,
            list[2] ?? list[0] ?? 0,
            list[3] ?? list[1] ?? list[0] ?? 0,
        ].map((v) => Math.max(0, v) * k) as [number, number, number, number];
        const cx = x + w / 2;
        const cy = y + h / 2;

        return this._begin({
            kind: 'rect',
            cx: this._x(cx, cy),
            cy: this._y(cx, cy),
            hw: (w / 2) * Math.hypot(this._m.a, this._m.b),
            hh: (h / 2) * Math.hypot(this._m.c, this._m.d),
            r,
            smoothing: Math.max(0, smoothing),
            rot: this._rot,
            k,
        });
    }

    /** Rounded rect whose corner radius is half its shorter side, so the short ends are half circles. */
    pill(x: number, y: number, w: number, h: number): this {
        return this.roundRect(x, y, w, h, Math.min(Math.abs(w), Math.abs(h)) / 2);
    }

    /**
     * One glyph cell of the text atlas as a closed shape. Fill, stroke (an outline), blur (a
     * shadow), gradients and shape operations work on it like on any other shape, and it draws in
     * the same call as the rest of the object. You rarely call it yourself: `drawText` from
     * `pixi-silk/text` lays out a string and calls it once per glyph.
     *
     * The distance field reaches about a quarter of the font size past the ink, so wider strokes,
     * spreads and blurs are cut there.
     *
     * `(x, y, w, h)` is the glyph's cell in local units. `cell` is the same cell in atlas texels,
     * `[x0, y0, x1, y1]`. `radius` and `cutoff` are those of the atlas (`SdfAtlas.radius` and
     * `SdfAtlas.cutoff`).
     */
    glyph(
        x: number,
        y: number,
        w: number,
        h: number,
        cell: readonly [number, number, number, number],
        radius: number,
        cutoff: number,
    ): this {
        const source = silkGlyphs.source;

        // the atlas is set by the text module before it places a glyph
        if (source && this.shader && !silkGlyphs.shaders.has(this.shader)) {
            silkGlyphs.shaders.add(this.shader);
            bindGlyphs(this.shader, source);
        }
        const cx = x + w / 2;
        const cy = y + h / 2;

        return this._begin({
            kind: 'glyph',
            cx: this._x(cx, cy),
            cy: this._y(cx, cy),
            hw: (w / 2) * Math.hypot(this._m.a, this._m.b),
            hh: (h / 2) * Math.hypot(this._m.c, this._m.d),
            cell: [cell[0], cell[1], cell[2], cell[3]],
            radius,
            cutoff,
            rot: this._rot,
            k: this._k,
        });
    }

    /** Circle centred on (x, y). A negative radius counts as positive. */
    circle(x: number, y: number, radius: number): this {
        return this.ellipse(x, y, radius, radius);
    }

    /** Ellipse centred on (x, y) with radii `rx` and `ry`, local units. It is not a polygon. */
    ellipse(x: number, y: number, rx: number, ry: number): this {
        return this._begin({
            kind: 'ellipse',
            cx: this._x(x, y),
            cy: this._y(x, y),
            rx: Math.abs(rx) * Math.hypot(this._m.a, this._m.b),
            ry: Math.abs(ry) * Math.hypot(this._m.c, this._m.d),
            rot: this._rot,
            k: this._k,
        });
    }

    /**
     * Open circular arc, for strokes. Angles are radians and work as in Canvas 2D: 0 points right
     * and positive angles turn clockwise on screen. It starts its own subpath. A fill paints nothing.
     */
    arc(cx: number, cy: number, radius: number, startAngle: number, endAngle: number, anticlockwise = false): this {
        let sweep = endAngle - startAngle;

        if (!anticlockwise) {
            if (sweep >= TAU) sweep = TAU;
            else {
                sweep %= TAU;
                if (sweep < 0) sweep += TAU;
            }
        } else if (sweep <= -TAU) sweep = -TAU;
        else {
            sweep %= TAU;
            if (sweep > 0) sweep -= TAU;
        }

        return this.arcSweep(cx, cy, radius, startAngle, sweep);
    }

    /** Open arc from a start angle and a signed sweep, radians. Positive sweeps clockwise on screen. Sweeps may exceed one turn. */
    arcSweep(cx: number, cy: number, radius: number, startAngle: number, sweep: number): this {
        sweep = Number.isFinite(sweep) ? sweep : 0;
        const k = this._k;

        return this._begin({
            kind: 'arc',
            cx: this._x(cx, cy),
            cy: this._y(cx, cy),
            r: Math.abs(radius) * k,
            start: this._angle(startAngle),
            sweep: this._mirrored ? -sweep : sweep,
            k,
        });
    }

    /**
     * Closed annular sector, for pie slices, donut segments and gauges. Angles are radians, and the
     * sweep is clamped to one turn.
     * @param innerRadius - 0 for a pie slice. Clamped to `radius`.
     * @param cornerRadius - rounds all corners. Clamped to half the ring width.
     */
    sector(
        cx: number,
        cy: number,
        radius: number,
        startAngle: number,
        endAngle: number,
        innerRadius = 0,
        cornerRadius = 0,
    ): this {
        const sweep = Math.max(-TAU, Math.min(TAU, endAngle - startAngle));
        const r0 = Math.max(0, Math.min(innerRadius, radius));
        const corner = Math.max(0, Math.min(cornerRadius, (radius - r0) / 2));
        const k = this._k;

        return this._begin({
            kind: 'sector',
            cx: this._x(cx, cy),
            cy: this._y(cx, cy),
            r0: r0 * k,
            r1: radius * k,
            start: this._angle(startAngle),
            sweep: this._mirrored ? -sweep : sweep,
            corner: corner * k,
            k,
        });
    }

    /** Heart icon centred at (cx, cy), `size` local units wide. `rounding` (0..0.3, default 0) puffs it up. */
    heart(cx: number, cy: number, size: number, rounding = 0): this {
        const k = this._k;

        return this._begin({
            kind: 'heart',
            cx: this._x(cx, cy),
            cy: this._y(cx, cy),
            size: size * k,
            round: Math.max(0, rounding),
            rot: this._rot,
            k,
        });
    }

    /**
     * Star with `points` tips (rounded, at least 3). Angles are radians. `innerRadius` defaults to
     * half of `radius` and is capped at the inner radius of the regular polygon. `cornerRadius` rounds
     * every corner.
     */
    star(
        cx: number,
        cy: number,
        points: number,
        radius: number,
        innerRadius?: number,
        rotation = 0,
        cornerRadius = 0,
    ): this {
        const n = Math.max(3, Math.round(points));
        const an = Math.PI / n;
        const ri = Math.min(innerRadius ?? radius * 0.5, radius * Math.cos(an));
        const en = Math.atan2(Math.sin(an), Math.cos(an) - ri / radius);
        const k = this._k;

        return this._begin({
            kind: 'star',
            cx: this._x(cx, cy),
            cy: this._y(cx, cy),
            n,
            r: radius * k,
            en,
            rot: rotation + this._rot,
            corner: Math.max(0, cornerRadius) * k,
            ri: ri * k,
            k,
        });
    }

    /** Regular polygon with `sides` corners (rounded, at least 3), the first one pointing up. `rotation` is radians. */
    regularPoly(cx: number, cy: number, radius: number, sides: number, rotation = 0, cornerRadius = 0): this {
        const n = Math.max(3, Math.round(sides));

        return this.star(cx, cy, n, radius, radius * Math.cos(Math.PI / n), rotation, cornerRadius);
    }

    /** Triangle through three points. `cornerRadius` (local units, default 0) rounds its corners. */
    triangle(x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, cornerRadius = 0): this {
        const k = this._k;

        return this._begin({
            kind: 'triangle',
            pts: this._pts([x0, y0, x1, y1, x2, y2]),
            corner: Math.max(0, cornerRadius) * k,
            k,
        });
    }

    /** Straight line from (x0, y0) to (x1, y1), as an open path. Stroke it. */
    line(x0: number, y0: number, x1: number, y1: number): this {
        return this._begin({
            kind: 'path',
            subpaths: [{ pts: this._pts([x0, y0, x1, y1]), closed: false }],
            k: this._k,
        });
    }

    /**
     * Open or closed path through points, optionally smoothed. Stroke it, or fill it as one
     * even-odd shape. Smoothing resamples the points every `step` local units.
     */
    polyline(points: PointsInput, options: PolylineOptions = {}): this {
        let pts = toFlat(points);
        const closed = options.closed ?? false;

        if (options.smooth === 'monotone') pts = monotoneX(pts, options.step);
        else if (options.smooth === 'catmull') pts = catmullRom(pts, closed, options.step);

        return this._begin({ kind: 'path', subpaths: [{ pts: this._pts(pts), closed }], k: this._k });
    }

    /**
     * Pixi-style polygon. `fill()` paints it as one shape (even-odd), so blur, spread, inner
     * shadows and gradients work on bolts, drops and other free outlines.
     */
    poly(points: PointsInput, close = true): this {
        return this.polyline(points, { closed: close });
    }

    /**
     * Area under a series. Fill it, then `stroke` draws the top line. Points must be sorted by x.
     * The path transform's translation and scale apply, but rotation and skew do not: rotate the
     * object instead. It warns once and ignores them.
     * @param lower - baseline y, or a second series with the same number of points for bands.
     *   A different count warns and adds nothing.
     */
    area(points: PointsInput, lower: number | PointsInput, options: AreaOptions = {}): this {
        let top = toFlat(points);
        let bottom: number[];

        if (typeof lower === 'number') {
            if (options.smooth === 'monotone') top = monotoneX(top, options.step);
            bottom = [];
            for (let i = 0; i < top.length; i += 2) bottom.push(top[i], lower);
        } else {
            bottom = toFlat(lower);
            if (options.smooth === 'monotone') {
                top = monotoneX(top, options.step);
                bottom = monotoneX(bottom, options.step);
            }
            if (bottom.length !== top.length) {
                console.warn('[pixi-silk] area(): upper and lower series must have the same number of points');

                return this;
            }
        }
        // areas are built from vertical columns: only translate/scale apply (rotate the container instead)
        const m = this._m;

        if ((m.b !== 0 || m.c !== 0) && !warnedAreaRotation) {
            warnedAreaRotation = true;
            console.warn(
                '[pixi-silk] area() ignores rotation/skew of the path transform; rotate the SilkGraphics instead',
            );
        }
        const map = (pts: number[]) => pts.map((v, i) => (i % 2 === 0 ? m.a * v + m.tx : m.d * v + m.ty));

        top = map(top);
        bottom = map(bottom);
        if (top.length >= 4 && top[0] > top[top.length - 2]) {
            top = reversePairs(top);
            bottom = reversePairs(bottom);
        }

        return this._begin({ kind: 'area', top, bottom, k: this._k });
    }

    // ------------------------------------------------------------------------- path building

    /** Starts a new, empty active path. Shapes already painted stay. Unpainted shapes are dropped. */
    beginPath(): this {
        this._pending = [];
        this._consumed = false;
        this._last = null;
        this._cursor = null;

        return this;
    }

    /** Starts a new subpath at (x, y). `fill()` paints the path even-odd, `stroke()` follows it. */
    moveTo(x: number, y: number): this {
        const shape = this._pathShape();
        const px = this._x(x, y);
        const py = this._y(x, y);

        shape.subpaths.push({ pts: [px, py], closed: false });
        this._cursor = [px, py];

        return this;
    }

    /** Straight segment from the current point to (x, y). Without a current point it starts a subpath at (x, y). */
    lineTo(x: number, y: number): this {
        const px = this._x(x, y);
        const py = this._y(x, y);
        const sp = this._currentSubpath(px, py);

        sp.pts.push(px, py);
        this._cursor = [px, py];

        return this;
    }

    /** Quadratic Bezier to (x, y). It is flattened into 2 to 256 line segments, about one per 2 units of its control polygon. */
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): this {
        const [qx, qy, px, py] = this._pts([cpx, cpy, x, y]);
        const sp = this._currentSubpath(qx, qy);
        const n = sp.pts.length;

        flattenQuadratic(sp.pts, sp.pts[n - 2], sp.pts[n - 1], qx, qy, px, py);
        this._cursor = [px, py];

        return this;
    }

    /** Cubic Bezier to (x, y). It is flattened into 2 to 256 line segments, about one per 2 units of its control polygon. */
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): this {
        const [ax, ay, bx, by, px, py] = this._pts([cp1x, cp1y, cp2x, cp2y, x, y]);
        const sp = this._currentSubpath(ax, ay);
        const n = sp.pts.length;

        flattenCubic(sp.pts, sp.pts[n - 2], sp.pts[n - 1], ax, ay, bx, by, px, py);
        this._cursor = [px, py];

        return this;
    }

    /** Closes the current subpath back to its first point. Does nothing after the path was painted. */
    closePath(): this {
        const shape = this._pending[this._pending.length - 1];

        if (!this._consumed && shape?.kind === 'path' && shape.subpaths.length) {
            const sp = shape.subpaths[shape.subpaths.length - 1];

            sp.closed = true;
            this._cursor = [sp.pts[0], sp.pts[1]];
        }

        return this;
    }

    /**
     * Adds an SVG path (the `d` attribute) to the active path: M, L, H, V, C, S, Q, T, A and Z, in
     * absolute and relative form. Fill it as one even-odd shape, stroke it, or combine it with
     * other shapes. The current transform applies.
     *
     * @example
     * ```ts
     * g.svgPath('M12 2 L22 22 H2 Z M12 8 L17 18 H7 Z').fill(0xff9f0a);
     * ```
     */
    svgPath(d: string): this {
        for (const path of parseSvgPath(d)) drawPath(this, path);

        return this;
    }

    /**
     * Adds one shape to the active path: what `a` draws combined with what `b` draws by `op`. The
     * shapes each callback adds are merged first, and a callback can call `boolean()` again to nest.
     * Paint the result with `fill()` or `stroke()` like any shape. The callbacks only add shapes:
     * do not paint inside them.
     *
     * The outline is anti-aliased as sharply as a circle. Inside the shape the distance is a close
     * bound: a large blur, spread or inner shadow can round its
     * inner corners slightly.
     *
     * @example
     * ```ts
     * // a ring with a notch: a circle minus a smaller circle and a bar
     * g.boolean('subtract', (g) => g.circle(50, 50, 40), (g) => g.circle(50, 50, 24).rect(46, 0, 8, 30))
     *     .fill(0x30d158)
     *     .stroke({ width: 2, color: 0xffffff });
     * ```
     */
    boolean(op: ShapeOp, a: (g: this) => unknown, b: (g: this) => unknown): this {
        const pending = this._pending;
        const consumed = this._consumed;
        const cursor = this._cursor;
        const collect = (fn: (g: this) => unknown) => {
            this._pending = [];
            this._consumed = false;
            this._last = null;
            this._cursor = null;
            fn(this);

            return this._pending;
        };
        const sa = collect(a);
        const sb = collect(b);

        this._pending = pending;
        this._consumed = consumed;
        this._cursor = cursor;

        return this._begin({ kind: 'boolean', op: OP[op] ?? OP.union, a: sa, b: sb, k: this._k });
    }

    private _pathShape(): Extract<Shape, { kind: 'path' }> {
        const last = this._pending[this._pending.length - 1];

        if (!this._consumed && last?.kind === 'path') return last;
        const shape: Extract<Shape, { kind: 'path' }> = { kind: 'path', subpaths: [], k: this._k };

        this._begin(shape);

        return shape;
    }

    private _currentSubpath(x: number, y: number): SubPath {
        const shape = this._pathShape();
        let sp = shape.subpaths[shape.subpaths.length - 1];

        if (!sp || sp.closed) {
            const start = this._cursor ?? [x, y];

            sp = { pts: [start[0], start[1]], closed: false };
            shape.subpaths.push(sp);
        }

        return sp;
    }

    // ---------------------------------------------------------------------------------- paint

    /**
     * Fills the shapes of the active path, as in Pixi: `rect().circle().fill()` fills both. Each
     * shape is painted on its own unless `union` or `op` is set. Open arcs are skipped. The path
     * stays active, so `stroke()` can follow, and the next shape you add starts a new path. Does
     * nothing on an empty path.
     */
    fill(style?: FillInput): this {
        const shapes = this._pending;

        if (!shapes.length) return this;
        const paint = resolvePaint(style);
        const start = this._count;
        const polyStart = this._polyCount;

        const ops = paint.op >= 0;

        if (ops) this._emitOps(shapes, paint.op, scalePaint(paint, shapes[0].k), null);
        for (const shape of shapes) {
            if (shape.kind === 'area') this._emitArea(shape, scalePaint(paint, shape.k));
            else if (ops) continue;
            else if (shape.kind === 'boolean') this._emitOps([shape], OP.union, scalePaint(paint, shape.k), null);
            else if (CLOSED_KINDS.has(shape.kind)) this._emitClosed(shape, scalePaint(paint, shape.k), null);
            else if (shape.kind === 'path') this._emitClosed(shape, scalePaint(paint, shape.k), null);
        }
        this._last = { shapes, start, fill: paint, polyStart, count: this._count - start };
        this._consumed = true;
        this._commit();

        return this;
    }

    /**
     * Strokes the shapes of the active path. Right after `fill()` on closed shapes it shares their
     * instances, so fill and stroke cost no more than the fill. A width of 0 or less paints nothing.
     */
    stroke(style?: StrokeInput): this {
        const shapes = this._pending;

        if (!shapes.length) return this;
        const stroke = resolveStroke(style);
        const last = this._last;

        this._last = null;
        this._consumed = true;
        if (stroke.width <= 0) return this;

        const opFill = last !== null && last.fill.op >= 0 && shapes.every((sh) => sh.kind !== 'area');
        const closedLike = (sh: Shape) => CLOSED_KINDS.has(sh.kind) || sh.kind === 'boolean';
        const merge =
            last &&
            last.shapes === shapes &&
            last.start + last.count === this._count &&
            (opFill || (last.count === shapes.length && shapes.every(closedLike)));

        if (merge && opFill) {
            // a combined fill and its stroke: one instance, the stroke follows the result's outline
            this._rewind(last);
            this._emitOps(shapes, last.fill.op, scalePaint(last.fill, shapes[0].k), scaleStroke(stroke, shapes[0].k));
        } else if (merge) {
            // rewind the fill-only instances and re-emit them with both paints
            this._rewind(last);
            for (const shape of shapes) {
                const fill = scalePaint(last.fill, shape.k);

                if (shape.kind === 'boolean') this._emitOps([shape], OP.union, fill, scaleStroke(stroke, shape.k));
                else this._emitClosed(shape, fill, scaleStroke(stroke, shape.k));
            }
        } else if (stroke.op > OP.union) {
            // the outline of the combined shape; arcs and areas are not closed and stroke on their own
            this._emitOps(shapes, stroke.op, null, scaleStroke(stroke, shapes[0].k));
            for (const shape of shapes) {
                if (shape.kind === 'arc') this._emitArc(shape, scaleStroke(stroke, shape.k));
                else if (shape.kind === 'area')
                    this._strokeSubpaths([{ pts: shape.top, closed: false }], scaleStroke(stroke, shape.k));
            }
        } else if (stroke.union) {
            const st = scaleStroke(stroke, shapes[0].k);
            const closed = shapes.filter(closedLike);
            const paths = shapes.flatMap((sh) => (sh.kind === 'path' ? sh.subpaths : []));

            if (closed.length) this._emitOps(closed, OP.union, null, st);
            if (paths.length) this._strokeSubpaths(paths, st);
            for (const shape of shapes) {
                if (shape.kind === 'arc') this._emitArc(shape, scaleStroke(stroke, shape.k));
                else if (shape.kind === 'area') this._strokeSubpaths([{ pts: shape.top, closed: false }], st);
            }
        } else {
            for (const shape of shapes) {
                const st = scaleStroke(stroke, shape.k);

                if (shape.kind === 'boolean') this._emitOps([shape], OP.union, null, st);
                else if (CLOSED_KINDS.has(shape.kind)) this._emitClosed(shape, null, st);
                else if (shape.kind === 'arc') this._emitArc(shape, st);
                else if (shape.kind === 'path') this._strokeSubpaths(shape.subpaths, st);
                else if (shape.kind === 'area') this._strokeSubpaths([{ pts: shape.top, closed: false }], st);
            }
        }
        this._commit();

        return this;
    }

    /**
     * Removes every shape and resets the drawing transform and its `save()` stack. It keeps the
     * buffers and releases gradient rows, so redrawing every frame does not allocate.
     */
    clear(): this {
        this._releaseRamps();
        this._count = 0;
        this._polyCount = 0;
        this._pending = [];
        this._consumed = false;
        this._last = null;
        this._cursor = null;
        this._mStack.length = 0;
        this.resetTransform();
        this.geometry.localBounds.clear();
        this._commit();

        return this;
    }

    /**
     * @internal Gives a renderer the batching pipe the first time it meets a batched object, and
     * sends the object to the Canvas 2D pipe on the Canvas renderer.
     */
    override collectRenderablesSimple(set: InstructionSet, renderer: Renderer, layer: RenderLayer): void {
        if (!routePipe(this, renderer, this._gpuPipe) && !(this.renderPipeId in renderer.renderPipes)) {
            SilkGraphics._installPipe?.(renderer);
        }
        super.collectRenderablesSimple(set, renderer, layer);
    }

    /**
     * Hit test against the painted shapes, in local coordinates. Rings are hollow and lines count
     * only within their stroke, at least 1 unit to each side. Blur does not widen the hit area. Pixi's event
     * system calls it when `eventMode` is set.
     */
    override containsPoint(point: PointData): boolean {
        if (!this.geometry.localBounds.containsPoint(point.x, point.y)) return false;

        return hitTest(this._f, this._count, point.x, point.y, this._poly);
    }

    /** Destroys the object with its geometry, shader and path texture, and releases its gradient rows. */
    override destroy(options?: DestroyOptions): void {
        this._releaseRamps();
        const geometry = this.geometry;
        const shader = this.shader;

        super.destroy(options);
        geometry.destroy(true);
        if (shader) {
            silkGl1.hooks?.release(shader);
            silkGlyphs.shaders.delete(shader);
        }
        shader?.destroy();
        this._polySource.destroy();
    }

    // ------------------------------------------------------------------------------ internals

    private _begin(shape: Shape): this {
        if (this._consumed) {
            this._pending = [];
            this._consumed = false;
        }
        this._pending.push(shape);
        this._last = null;

        return this;
    }

    private _rewind(last: LastEmit): void {
        this._count = last.start;
        this._polyCount = last.polyStart;
    }

    /** Tapered strokes keep one capsule per segment. Every other stroke is one field per path. */
    private _strokeSubpaths(subpaths: SubPath[], stroke: Stroke): void {
        if (stroke.widths) for (const sp of subpaths) this._emitPath(sp.pts, sp.closed, stroke, null);
        else this._emitStroke(subpaths, stroke, null);
    }

    private _releaseRamps(): void {
        const atlas = GradientAtlas.shared;

        for (const key of this._rows.keys()) atlas.release(key);
        this._rows.clear();
    }

    private _alloc(): number {
        const need = (this._count + 1) * STRIDE;

        if (need > this._f.length) {
            const bigger = new Float32Array(Math.max(this._f.length * 2, need));

            bigger.set(this._f);
            this._f = bigger;
            this.geometry.instanceBuffer.data = bigger;
        }
        const o = this._count * STRIDE;

        this._f.fill(0, o, o + STRIDE);
        this._count++;

        return o;
    }

    private _commit(): void {
        const geometry = this.geometry;

        this._version++;
        // a redraw shows on the next frame under renderOnDemand
        requestFrame();

        geometry.instanceCount = this._count;
        geometry.instanceBuffer.update(Math.max(this._count, 1) * STRIDE * 4);
        if (this._polyDirty) {
            this._polyDirty = false;
            const src = this._polySource;
            const rows = Math.max(1, Math.ceil(this._polyCount / POLY_WIDTH));

            if (src.resource !== this._poly || src.height !== rows) {
                src.resource = this._poly.subarray(0, rows * POLY_WIDTH * 4);
                src.resize(POLY_WIDTH, rows);
            }
            src.update();
        }
        if (this.shader?.resources.uInstances) silkGl1.hooks?.commit(geometry, this.shader, this._f, this._count);
    }

    /** Appends the edges of every subpath of a filled path (each closed). Returns the first texel. */
    private _pushEdges(subpaths: SubPath[]): [start: number, count: number] {
        let total = 0;

        for (const { pts } of subpaths) if (pts.length >= 6) total += pts.length >> 1;
        const start = this._reserve(total);
        const e = this._poly;
        let n = start;

        for (const { pts } of subpaths) {
            const m = pts.length >> 1;

            if (m < 3) continue;
            for (let i = 0; i < m; i++) {
                const j = (i + 1) % m;
                const q = n * 4;

                e[q] = pts[i * 2];
                e[q + 1] = pts[i * 2 + 1];
                e[q + 2] = pts[j * 2];
                e[q + 3] = pts[j * 2 + 1];
                n++;
            }
        }

        return [start, total];
    }

    private _setBounds(o: number, minX: number, minY: number, maxX: number, maxY: number): void {
        const f = this._f;

        f[o] = minX;
        f[o + 1] = minY;
        f[o + 2] = maxX;
        f[o + 3] = maxY;
        this.geometry.localBounds.addFrame(minX, minY, maxX, maxY);
    }

    private _set4(o: number, a: number, b: number, c: number, d: number): void {
        const f = this._f;

        f[o] = a;
        f[o + 1] = b;
        f[o + 2] = c;
        f[o + 3] = d;
    }

    /** Premultiplied color. With a gradient paint it multiplies the ramp (white = untinted). */
    private _premul(o: number, rgba: RGBA): void {
        const a = rgba[3];

        this._set4(o, rgba[0] * a, rgba[1] * a, rgba[2] * a, a);
    }

    /** Writes gradient geometry + atlas row. Returns flags to add. */
    private _gradient(o: number, gradient: Gradient, frame: ShapeFrame, forStroke: boolean): number {
        let row = this._rows.get(gradient.key);

        if (row === undefined) {
            row = GradientAtlas.shared.acquire(gradient);
            this._rows.set(gradient.key, row);
        }
        gradient.resolve(frame, this._f, o + 28);
        this._set4(o + 32, gradient.kind, row, EXTEND[gradient.extend] ?? Extend.Pad, 0);

        return Flag.Dither | (forStroke ? Flag.GradStroke : 0);
    }

    private _frame(shape: Shape): ShapeFrame {
        const b = this._box;

        switch (shape.kind) {
            case 'rect':
            case 'glyph': {
                const c = Math.abs(Math.cos(shape.rot));
                const sn = Math.abs(Math.sin(shape.rot));
                const ex = shape.hw * c + shape.hh * sn;
                const ey = shape.hw * sn + shape.hh * c;

                return { x: shape.cx - ex, y: shape.cy - ey, w: ex * 2, h: ey * 2 };
            }
            case 'ellipse': {
                const c = Math.cos(shape.rot);
                const sn = Math.sin(shape.rot);
                const ex = Math.hypot(shape.rx * c, shape.ry * sn);
                const ey = Math.hypot(shape.rx * sn, shape.ry * c);

                return { x: shape.cx - ex, y: shape.cy - ey, w: ex * 2, h: ey * 2 };
            }
            case 'arc':
                return {
                    x: shape.cx - shape.r,
                    y: shape.cy - shape.r,
                    w: shape.r * 2,
                    h: shape.r * 2,
                    start: shape.start,
                    sweep: shape.sweep,
                };
            case 'sector':
                return {
                    x: shape.cx - shape.r1,
                    y: shape.cy - shape.r1,
                    w: shape.r1 * 2,
                    h: shape.r1 * 2,
                    start: shape.start,
                    sweep: shape.sweep,
                };
            case 'heart': {
                const hh = (shape.size * HEART_H) / HEART_W / 2;
                const hw = shape.size / 2;
                const c = Math.abs(Math.cos(shape.rot));
                const sn = Math.abs(Math.sin(shape.rot));
                const ex = hw * c + hh * sn;
                const ey = hw * sn + hh * c;

                return { x: shape.cx - ex, y: shape.cy - ey, w: ex * 2, h: ey * 2 };
            }
            case 'star':
                return { x: shape.cx - shape.r, y: shape.cy - shape.r, w: shape.r * 2, h: shape.r * 2 };
            default: {
                b[0] = b[1] = Infinity;
                b[2] = b[3] = -Infinity;
                if (shape.kind === 'triangle') pointsBox(shape.pts, b);
                else if (shape.kind === 'path') for (const sp of shape.subpaths) pointsBox(sp.pts, b);
                else if (shape.kind === 'area') {
                    pointsBox(shape.top, b);
                    pointsBox(shape.bottom, b);
                }
                if (!Number.isFinite(b[0])) return { x: 0, y: 0, w: 0, h: 0 };

                return { x: b[0], y: b[1], w: b[2] - b[0], h: b[3] - b[1] };
            }
        }
    }

    /** Effects shared by every primitive: spread, progressive blur and plus-lighter. Returns flags to add. */
    private _fx(o: number, paint: Paint): number {
        this._set4(o + 40, paint.spread, Math.max(paint.blurTo, 0), paint.blurAngle, 0);

        return (paint.blurTo >= 0 ? Flag.Progressive | Flag.Dither : 0) | (paint.add ? Flag.Additive : 0);
    }

    /** How far a paint reaches past the shape: three sigmas of its widest blur plus a positive spread. */
    private static _reach(paint: Paint | null): number {
        if (!paint) return 0;

        return 3 * Math.max(paint.blur, paint.blurTo) + Math.max(paint.spread, 0);
    }

    private _emitClosed(shape: Shape, fill: Paint | null, stroke: Stroke | null): void {
        // Paints that differ in gradient, blur or effects can't share one instance: split.
        // A fill with inner shadows goes first, so the stroke lands on top of its shadows.
        if (
            fill &&
            stroke &&
            ((fill.gradient && stroke.gradient) ||
                fill.blur !== stroke.blur ||
                fill.blurTo !== stroke.blurTo ||
                fill.spread !== stroke.spread ||
                fill.add !== stroke.add ||
                fill.inner.length > 0)
        ) {
            this._emitClosed(shape, fill, null);
            this._emitClosed(shape, null, stroke);

            return;
        }
        // sharp corners with a miter or bevel join: the stroke is a closed path around the outline
        const outline = stroke && stroke.join !== Join.Round ? sharpOutline(shape) : null;

        if (stroke && outline) {
            if (fill) this._emitClosed(shape, fill, null);
            const pts = stroke.align === 0 ? outline : offsetPolygon(outline, (stroke.align * stroke.width) / 2);

            this._emitStroke([{ pts, closed: true }], stroke, this._frame(shape));

            return;
        }
        const o = this._alloc();
        const type = this._shapeParams(shape, o + 4);

        if (type === -1) {
            this._count--;

            return;
        }
        const frame = this._frame(shape);
        const b = this._box;

        if (shape.kind === 'sector') {
            b[0] = b[1] = Infinity;
            b[2] = b[3] = -Infinity;
            arcExtent(shape.cx, shape.cy, shape.r1, shape.start, shape.sweep, b);
            if (shape.r0 > 0) arcExtent(shape.cx, shape.cy, shape.r0, shape.start, shape.sweep, b);
            else pointsBox([shape.cx, shape.cy], b);
        } else {
            b[0] = frame.x;
            b[1] = frame.y;
            b[2] = frame.x + frame.w;
            b[3] = frame.y + frame.h;
        }
        this._paintClosed(o, type, frame, b, fill, stroke, shape.kind === 'ellipse' ? shape : null);
    }

    /**
     * Writes the parameters of a closed shape (the instance's `aShape0..2`, 12 floats) at `at` and
     * returns its primitive id, or -1 when there is nothing to draw. Path fills push their edges.
     */
    private _shapeParams(shape: Shape, at: number): Prim | -1 {
        const f = this._f;
        const set = (i: number, a: number, b: number, c: number, d: number) => this._set4(at + i, a, b, c, d);

        switch (shape.kind) {
            case 'rect': {
                const grow = 1 + shape.smoothing;
                const lim = Math.min(shape.hw, shape.hh);
                const [tl, tr, br, bl] = shape.r.map((r) => Math.min(r * grow, lim));

                set(0, shape.cx, shape.cy, shape.hw, shape.hh);
                set(4, br, tr, bl, tl);
                set(8, squircleExponent(shape.smoothing), 0, 0, shape.rot);

                return Prim.Rect;
            }
            case 'ellipse':
                set(0, shape.cx, shape.cy, shape.rx, shape.ry);
                f[at + 11] = shape.rot;

                return Prim.Ellipse;
            case 'sector':
                set(0, shape.cx, shape.cy, shape.r1, shape.start);
                set(4, shape.sweep, shape.r0, shape.corner, 0);

                return Prim.Sector;
            case 'heart':
                set(0, shape.cx, shape.cy, shape.size / (HEART_W + 2 * shape.round), shape.round);
                f[at + 11] = shape.rot;

                return Prim.Heart;
            case 'star':
                set(0, shape.cx, shape.cy, shape.r, shape.rot);
                set(4, shape.n, shape.en, Math.min(shape.corner, shape.ri * 0.9), 0);

                return Prim.Star;
            case 'triangle': {
                const p = insetTriangle(shape.pts, shape.corner);

                set(0, p[0], p[1], p[2], p[3]);
                set(4, p[4], p[5], p[6], 0);

                return Prim.Triangle;
            }
            case 'path': {
                const [start, n] = this._pushEdges(shape.subpaths);

                if (n === 0) return -1;
                set(0, start, n, 0, 0);

                return Prim.Poly;
            }
            case 'glyph':
                set(0, shape.cx, shape.cy, shape.hw, shape.hh);
                set(4, shape.cell[0], shape.cell[1], shape.cell[2], shape.cell[3]);
                set(8, shape.radius, shape.cutoff, 0, shape.rot);

                return Prim.Glyph;
            default:
                return -1;
        }
    }

    /** Flags, bounds, colours, gradient, dashes and inner shadows of a closed-shape instance at `o`. */
    private _paintClosed(
        o: number,
        type: Prim,
        frame: ShapeFrame,
        box: number[],
        fill: Paint | null,
        stroke: Stroke | null,
        ellipse: Extract<Shape, { kind: 'ellipse' }> | null,
    ): void {
        const f = this._f;
        const paint = (fill ?? stroke) as Paint;
        const sigma = Math.max(fill?.blur ?? 0, stroke?.blur ?? 0);
        let flags = 0;
        let sw = 0;
        let align = 0;

        if (fill) flags |= Flag.Fill;
        if (stroke) {
            flags |= Flag.Stroke | (stroke.cap << CAP0_SHIFT) | (stroke.cap << CAP1_SHIFT);
            sw = stroke.width;
            align = stroke.align;
        }
        if (sigma > 0) flags |= Flag.Dither;
        flags |= this._fx(o, paint);
        const outset = (stroke ? (sw / 2) * (1 + align) : 0) + SilkGraphics._reach(paint);

        this._setBounds(o, box[0] - outset, box[1] - outset, box[2] + outset, box[3] + outset);

        const gradient = fill?.gradient ?? stroke?.gradient ?? null;

        if (fill) this._premul(o + 20, fill.rgba);
        if (stroke) this._premul(o + 24, stroke.rgba);
        if (gradient) flags |= this._gradient(o, gradient, frame, !fill?.gradient);

        if (stroke?.dash && ellipse) {
            let [dash, gap] = stroke.dash;

            if (stroke.dashFit) {
                const rm = (ellipse.rx + ellipse.ry) / 2 + (align * sw) / 2;
                const L = TAU * rm;
                const n = Math.max(1, Math.round(L / (dash + gap)));
                const s = L / (n * (dash + gap));

                dash *= s;
                gap *= s;
            }
            flags |= Flag.Dash;
            this._set4(o + 36, dash, gap, stroke.dashOffset, align);
        } else {
            f[o + 39] = align;
        }
        this._set4(o + 16, type, flags, sw, sigma);
        if (fill?.inner.length) this._emitInner(o, type, fill.inner, [box[0], box[1], box[2], box[3]]);
    }

    /**
     * One instance for the closed shapes of `shapes` combined by `op` (an {@link OP} id): a
     * Prim.Union whose records the shader folds into one distance field. Overlaps are painted once
     * and the outline is exact. A union takes every subpath of a path on its own, as it always did.
     * The other operations take a path as one even-odd shape. Arcs and areas are skipped.
     */
    private _emitOps(shapes: Shape[], op: number, fill: Paint | null, stroke: Stroke | null): void {
        if (
            fill &&
            stroke &&
            ((fill.gradient && stroke.gradient) ||
                fill.blur !== stroke.blur ||
                fill.blurTo !== stroke.blurTo ||
                fill.spread !== stroke.spread ||
                fill.add !== stroke.add ||
                fill.inner.length > 0)
        ) {
            this._emitOps(shapes, op, fill, null);
            this._emitOps(shapes, op, null, stroke);

            return;
        }
        const records: number[] = [];
        const o = this._alloc();
        const at = o + 4;
        const depth = { now: 0, max: 0 };
        const box = this._opRecords(shapes, op, op === OP.union, records, at, depth);

        if (!box || depth.max > OP_STACK) {
            if (box && !warnedOpDepth) {
                warnedOpDepth = true;
                console.warn(`[pixi-silk] shape operations nest deeper than ${OP_STACK} levels and are skipped`);
            }
            this._count--;

            return;
        }
        const start = this._pushTexels(records);
        const frame = { x: box[0], y: box[1], w: Math.max(box[2] - box[0], 0), h: Math.max(box[3] - box[1], 0) };

        this._f.fill(0, at, at + 12);
        this._set4(at, start, records.length / 16, 0, 0);
        this._paintClosed(o, Prim.Union, frame, box, fill, stroke, null);
    }

    /**
     * Appends the records (4 texels each) of `shapes` combined by `op`. The first operand is
     * pushed and each later one folds into it. A boolean shape pushes both its sides and pops them
     * with its own op. Returns the bounds of the result, or null when it has no closed shape.
     * `at` is scratch space for the parameters of one shape.
     */
    private _opRecords(
        shapes: Shape[],
        op: number,
        perSubpath: boolean,
        out: number[],
        at: number,
        depth: { now: number; max: number },
    ): number[] | null {
        let box: number[] | null = null;
        // a shape: pushed as the first operand, folded in by its op after that
        const leaf = (rec: number[], b: number[]) => {
            if (box) {
                rec[1] = op;
                box = opBox(op, box, b);
            } else {
                rec[1] = PUSH;
                depth.now++;
                depth.max = Math.max(depth.max, depth.now);
                box = [...b];
            }
            out.push(...rec);
        };

        for (const shape of shapes) {
            if (shape.kind === 'boolean') {
                const mark = out.length;
                const before = depth.now;
                const ba = this._opRecords(shape.a, OP.union, false, out, at, depth);

                if (!ba) continue;
                const bb = this._opRecords(shape.b, OP.union, false, out, at, depth);
                let b = ba;

                if (bb) {
                    out.push(POP, shape.op, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
                    depth.now--;
                    b = opBox(shape.op, ba, bb);
                } else if (shape.op === OP.intersect) {
                    // nothing to intersect with: nothing is left
                    out.length = mark;
                    depth.now = before;
                    continue;
                }
                // its result is a new operand on the stack: fold it into the result so far
                if (box) {
                    out.push(POP, op, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
                    depth.now--;
                    box = opBox(op, box, b);
                } else box = [...b];
                continue;
            }
            if (shape.kind === 'path') {
                const lists = perSubpath ? shape.subpaths.map((sp) => [sp]) : [shape.subpaths];

                for (const list of lists) {
                    const [start, n] = this._pushEdges(list);

                    if (n === 0) continue;
                    const b = [Infinity, Infinity, -Infinity, -Infinity];

                    for (const sp of list) if (sp.pts.length >= 6) pointsBox(sp.pts, b);
                    leaf([Prim.Poly, 0, 0, 0, start, n, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], b);
                }
                continue;
            }
            if (!CLOSED_KINDS.has(shape.kind)) continue;
            // the record is written where the instance's own shape would go, then copied out
            const type = this._shapeParams(shape, at);

            if (type === -1) continue;
            const fr = this._frame(shape);

            leaf([type, 0, 0, 0, ...this._f.subarray(at, at + 12)], [fr.x, fr.y, fr.x + fr.w, fr.y + fr.h]);
        }

        return box;
    }

    /**
     * One instance per inner shadow: a copy of the shape at `o`, painted only inside it, from the
     * same distance field moved by the offset and shrunk by the spread.
     */
    private _emitInner(o: number, type: Prim, shadows: Inner[], box: number[]): void {
        const m = this._m;
        const [x0, y0, x1, y1] = box;

        for (const s of shadows) {
            const q = this._alloc();
            const f = this._f;

            f.copyWithin(q, o, o + STRIDE);
            this._set4(q, x0, y0, x1, y1);
            this._premul(q + 20, s.rgba);
            // the offset follows the transform, so a rotated icon keeps its light from the same side
            this._set4(q + 24, m.a * s.x + m.c * s.y, m.b * s.x + m.d * s.y, 0, 0);
            this._set4(q + 28, 0, 0, 0, 0);
            this._set4(q + 32, 0, 0, 0, 0);
            this._set4(q + 36, 0, 0, 0, 0);
            this._set4(q + 40, s.spread, 0, 0, 0);
            const flags = Flag.Fill | Flag.Inner | (s.blur > 0 ? Flag.Dither : 0) | (s.add ? Flag.Additive : 0);

            this._set4(q + 16, type, flags, 0, s.blur);
        }
    }

    private _emitArc(shape: Extract<Shape, { kind: 'arc' }>, stroke: Stroke): void {
        const o = this._alloc();
        const hw = stroke.width / 2;
        const sigma = stroke.blur;
        let flags = Flag.Stroke | (stroke.cap << CAP0_SHIFT) | (stroke.cap << CAP1_SHIFT);
        let tipShadow = false;
        let overlapsStart = false;

        if (sigma > 0) flags |= Flag.Dither;
        if (
            (stroke.tipShadow || stroke.gradient instanceof ConicGradient) &&
            stroke.cap === Cap.Round &&
            !stroke.dash &&
            shape.r > hw
        ) {
            const sweep = Math.abs(shape.sweep);
            // Round caps touch when the distance between their centres falls below the stroke width.
            overlapsStart =
                sweep >= TAU || (sweep > Math.PI && 2 * shape.r * Math.sin((TAU - sweep) / 2) < stroke.width);
            tipShadow = stroke.tipShadow && overlapsStart;
        }
        this._set4(o + 4, shape.cx, shape.cy, shape.r, shape.start);
        this._set4(o + 8, shape.sweep, 0, 0, 0);
        const b = this._box;

        b[0] = b[1] = Infinity;
        b[2] = b[3] = -Infinity;
        arcExtent(shape.cx, shape.cy, shape.r, shape.start, shape.sweep, b);
        const pad = hw + SilkGraphics._reach(stroke);

        this._setBounds(o, b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad);
        this._premul(o + 24, stroke.rgba);
        if (stroke.gradient) {
            const gradient = stroke.gradient;

            flags |= this._gradient(o, gradient, this._frame(shape), true);
            if (gradient instanceof ConicGradient) {
                const centerAligned =
                    gradient.units === 'shape'
                        ? gradient.center[0] === 0.5 && gradient.center[1] === 0.5
                        : gradient.center[0] === shape.cx && gradient.center[1] === shape.cy;
                const sweep =
                    gradient.sweep !== undefined && gradient.sweepDirection === 'shape'
                        ? Math.abs(gradient.sweep) * (shape.sweep < 0 ? -1 : 1)
                        : (gradient.sweep ?? shape.sweep);

                if (centerAligned && (gradient.startAngle ?? shape.start) === shape.start && sweep === shape.sweep) {
                    flags |= Flag.GradArcAligned;
                    if (overlapsStart) flags |= Flag.ArcTipOverlap;
                    // Use identical float32 geometry for both centres and angles.
                    this._f[o + 28] = this._f[o + 4];
                    this._f[o + 29] = this._f[o + 5];
                    this._f[o + 30] = this._f[o + 7];
                    this._f[o + 31] = this._f[o + 8];
                }
            }
        }
        if (stroke.dash) {
            let [dash, gap] = stroke.dash;

            if (stroke.dashFit && Math.abs(shape.sweep) >= TAU - 1e-6) {
                const L = TAU * shape.r;
                const n = Math.max(1, Math.round(L / (dash + gap)));
                const s = L / (n * (dash + gap));

                dash *= s;
                gap *= s;
            }
            flags |= Flag.Dash;
            this._set4(o + 36, dash, gap, stroke.dashOffset, 0);
        }
        this._f[o + 35] = tipShadow ? 1 : 0;
        this._set4(o + 16, Prim.Arc, flags | this._fx(o, stroke), stroke.width, sigma);
    }

    private _emitPath(raw: number[], closed: boolean, stroke: Stroke, frameOverride: ShapeFrame | null): void {
        const { pts, keep } = cleanPoints(raw, closed);
        const n = pts.length / 2;

        if (n === 0) return;
        if (n < 3) closed = false;
        const segs = n === 1 ? 1 : closed ? n : n - 1;
        const cum = new Array<number>(segs + 1);

        cum[0] = 0;
        for (let i = 0; i < segs; i++) {
            const j = (i + 1) % n;

            cum[i + 1] = cum[i] + Math.hypot(pts[j * 2] - pts[i * 2], pts[j * 2 + 1] - pts[i * 2 + 1]);
        }
        const total = cum[segs];
        let dash = 0;
        let gap = 0;

        if (stroke.dash) {
            [dash, gap] = stroke.dash;
            if (closed && stroke.dashFit && total > 0) {
                const k = Math.max(1, Math.round(total / (dash + gap)));
                const s = total / (k * (dash + gap));

                dash *= s;
                gap *= s;
            }
        }
        const b = this._box;

        b[0] = b[1] = Infinity;
        b[2] = b[3] = -Infinity;
        pointsBox(pts, b);
        const frame = frameOverride ?? { x: b[0], y: b[1], w: b[2] - b[0], h: b[3] - b[1] };
        const hw = stroke.width / 2;
        // per-point half widths: constant, tapered by length, or one per input point
        const radii = new Array<number>(n);
        const widths = stroke.widths;

        for (let i = 0; i < n; i++) {
            if (widths && widths.length === raw.length / 2 && widths.length > 2) radii[i] = widths[keep[i]] / 2;
            else if (widths && widths.length >= 2) {
                const u = total > 0 ? cum[Math.min(i, segs)] / total : 0;

                radii[i] = (widths[0] + (widths[widths.length - 1] - widths[0]) * u) / 2;
            } else radii[i] = hw;
        }
        const sigma = stroke.blur;
        const pad = hw + SilkGraphics._reach(stroke);
        let base = Flag.Stroke | (stroke.cap << CAP0_SHIFT) | (stroke.cap << CAP1_SHIFT);

        if (sigma > 0) base |= Flag.Dither;
        if (stroke.dash) base |= Flag.Dash;
        if (closed) base |= Flag.Closed;
        let row = -1;
        let gradFlags = 0;

        for (let i = 0; i < segs; i++) {
            const o = this._alloc();
            const ia = i;
            const ib = n === 1 ? 0 : (i + 1) % n;
            const ax = pts[ia * 2];
            const ay = pts[ia * 2 + 1];
            const bx = pts[ib * 2];
            const by = pts[ib * 2 + 1];
            const hasPrev = closed || i > 0;
            const hasNext = closed || i < segs - 1;
            const ip = (ia - 1 + n) % n;
            const inx = (ib + 1) % n;
            let flags = base;

            if (hasPrev) flags |= Flag.Prev;
            if (hasNext) flags |= Flag.Next;
            this._set4(o + 4, ax, ay, bx, by);
            this._set4(
                o + 8,
                hasPrev ? pts[ip * 2] : ax,
                hasPrev ? pts[ip * 2 + 1] : ay,
                hasNext ? pts[inx * 2] : bx,
                hasNext ? pts[inx * 2 + 1] : by,
            );
            this._set4(o + 12, cum[i], total, radii[ia], radii[ib]);
            this._setBounds(
                o,
                Math.min(ax, bx) - pad,
                Math.min(ay, by) - pad,
                Math.max(ax, bx) + pad,
                Math.max(ay, by) + pad,
            );
            this._premul(o + 24, stroke.rgba);
            if (stroke.gradient) {
                if (row < 0) {
                    gradFlags = this._gradient(o, stroke.gradient, frame, true);
                    row = this._f[o + 33];
                } else {
                    stroke.gradient.resolve(frame, this._f, o + 28);
                    this._set4(o + 32, stroke.gradient.kind, row, EXTEND[stroke.gradient.extend] ?? Extend.Pad, 0);
                }
                flags |= gradFlags;
            }
            if (stroke.dash) this._set4(o + 36, dash, gap, stroke.dashOffset, 0);
            // neighbour radii for the ownership test (aDash.w / aPaint.w are free on segments)
            this._f[o + 39] = radii[hasPrev ? ip : ia];
            this._f[o + 35] = radii[hasNext ? inx : ib];
            this._set4(o + 16, Prim.Segment, flags | this._fx(o, stroke), stroke.width, sigma);
        }
    }

    /** Makes room for `n` more texels in the path texture and returns the first one. */
    private _reserve(n: number): number {
        const start = this._polyCount;
        const need = (start + n) * 4;

        if (need > this._poly.length) {
            const rows = Math.ceil((start + n) / POLY_WIDTH);
            const bigger = new Float32Array(Math.max(this._poly.length * 2, rows * POLY_WIDTH * 4));

            bigger.set(this._poly);
            this._poly = bigger;
        }
        this._polyCount = start + n;
        this._polyDirty = true;

        return start;
    }

    /** Appends raw texels (4 floats each) to the path texture. Returns the first texel. */
    private _pushTexels(data: ArrayLike<number>): number {
        const start = this._reserve(data.length / 4);

        this._poly.set(data, start * 4);

        return start;
    }

    /**
     * Strokes paths as one distance field (Prim.Path). Segments go to the path texture behind a
     * header per subpath, with their lengths along the path after them. Instances own windows of
     * segments: runs of short subpaths up to PATH_CHUNK segments in all, or chunks of PATH_CHUNK
     * segments of a long one. Each instance also lists the windows of the other instances that come
     * near its own. So every pixel of the stroke is shaded once, by the nearest segment, even where
     * the path crosses itself far along its length (see `pathSD` in the shader).
     */
    private _emitStroke(subpaths: SubPath[], stroke: Stroke, frameOverride: ShapeFrame | null): void {
        const subs: StrokeSub[] = [];
        const b = this._box;

        b[0] = b[1] = Infinity;
        b[2] = b[3] = -Infinity;
        for (const sp of subpaths) {
            const { pts } = cleanPoints(sp.pts, sp.closed);
            const n = pts.length / 2;

            if (n === 0) continue;
            const closed = sp.closed && n >= 3;
            const segs = n === 1 ? 1 : closed ? n : n - 1;
            const hdr = this._reserve(1 + segs + Math.ceil(segs / 4));
            const e = this._poly;
            const cum = [0];

            for (let i = 0; i < segs; i++) {
                const ia = i * 2;
                const ib = n === 1 ? 0 : ((i + 1) % n) * 2;
                const q = (hdr + 1 + i) * 4;

                e[q] = pts[ia];
                e[q + 1] = pts[ia + 1];
                e[q + 2] = pts[ib];
                e[q + 3] = pts[ib + 1];
                cum.push(cum[i] + Math.hypot(pts[ib] - pts[ia], pts[ib + 1] - pts[ia + 1]));
            }
            // lengths before each segment, four per texel: every instance reads the same values
            const at = (hdr + 1 + segs) * 4;

            for (let i = 0; i < Math.ceil(segs / 4) * 4; i++) e[at + i] = i < segs ? cum[i] : 0;
            let dashScale = 1;

            if (stroke.dash && closed && stroke.dashFit && cum[segs] > 0) {
                const period = stroke.dash[0] + stroke.dash[1];

                dashScale = cum[segs] / (Math.max(1, Math.round(cum[segs] / period)) * period);
            }
            this._set4Poly(hdr, segs, closed ? 1 : 0, cum[segs], dashScale);
            pointsBox(pts, b);
            subs.push({ pts, closed, segs, hdr, cum });
        }
        if (!subs.length) return;
        const frame = frameOverride ?? { x: b[0], y: b[1], w: b[2] - b[0], h: b[3] - b[1] };
        const ctx: StrokeCtx = { stroke, frame, row: -1, gradFlags: 0 };
        // windows each instance owns: runs of short subpaths, chunks of long ones
        const owned: StrokeWin[][] = [];
        let run: StrokeWin[] = [];
        let runSegs = 0;
        const flush = () => {
            if (run.length) owned.push(run);
            run = [];
            runSegs = 0;
        };

        for (const sp of subs) {
            if (sp.segs > PATH_CHUNK) {
                flush();
                for (let s = 0; s < sp.segs; s += PATH_CHUNK) {
                    owned.push([{ sub: sp, s, count: Math.min(PATH_CHUNK, sp.segs - s) }]);
                }
                continue;
            }
            if (runSegs + sp.segs > PATH_CHUNK) flush();
            run.push({ sub: sp, s: 0, count: sp.segs });
            runSegs += sp.segs;
        }
        flush();
        const others = nearWindows(owned, strokeRadius(stroke));

        owned.forEach((wins, key) => {
            this._pathInstance(wins, others[key], key, ctx);
        });
    }

    private _set4Poly(t: number, a: number, b: number, c: number, d: number): void {
        const e = this._poly;

        e[t * 4] = a;
        e[t * 4 + 1] = b;
        e[t * 4 + 2] = c;
        e[t * 4 + 3] = d;
    }

    /**
     * One Prim.Path instance. Its window texels (header texel, first segment, count, owner key)
     * list the windows it owns, then the windows of other instances near them.
     */
    private _pathInstance(own: StrokeWin[], near: StrokeNear[], key: number, ctx: StrokeCtx): void {
        const { stroke, frame } = ctx;
        const win = this._reserve(own.length + near.length);

        own.forEach((w, i) => {
            this._set4Poly(win + i, w.sub.hdr, w.s, w.count, key);
        });
        near.forEach((w, i) => {
            this._set4Poly(win + own.length + i, w.sub.hdr, w.s, w.count, w.key);
        });
        const o = this._alloc();
        const hw = stroke.width / 2;
        const ext = hw * (stroke.cap === Cap.Square ? Math.SQRT2 : 1);
        const b = [Infinity, Infinity, -Infinity, -Infinity];
        const e = this._poly;

        for (const { sub: sp, s, count } of own) {
            const tex = sp.hdr + 1;

            for (let i = s; i < s + count; i++) {
                const q = (tex + i) * 4;

                pointsBox([e[q], e[q + 1], e[q + 2], e[q + 3]], b);
                // miter tips reach past the points
                if (stroke.join === Join.Miter && (sp.closed || i > 0)) {
                    const p = (tex + ((i - 1 + sp.segs) % sp.segs)) * 4;
                    const l0 = Math.hypot(e[p + 2] - e[p], e[p + 3] - e[p + 1]) || 1;
                    const l1 = Math.hypot(e[q + 2] - e[q], e[q + 3] - e[q + 1]) || 1;
                    const poly = joinPolygon(
                        e[q],
                        e[q + 1],
                        (e[p + 2] - e[p]) / l0,
                        (e[p + 3] - e[p + 1]) / l0,
                        (e[q + 2] - e[q]) / l1,
                        (e[q + 3] - e[q + 1]) / l1,
                        hw,
                        stroke.join,
                        stroke.miterLimit,
                    );

                    if (poly) pointsBox(poly, b);
                }
            }
        }
        const pad = ext + SilkGraphics._reach(stroke);
        let flags = Flag.Stroke | (stroke.cap << CAP0_SHIFT) | (stroke.cap << CAP1_SHIFT);

        if (stroke.blur > 0) flags |= Flag.Dither;
        this._setBounds(o, b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad);
        this._set4(o + 4, win, own.length, near.length, key);
        this._set4(o + 8, stroke.join, stroke.miterLimit, 0, 0);
        this._premul(o + 24, stroke.rgba);
        if (stroke.gradient) {
            if (ctx.row < 0) {
                ctx.gradFlags = this._gradient(o, stroke.gradient, frame, true);
                ctx.row = this._f[o + 33];
            } else {
                stroke.gradient.resolve(frame, this._f, o + 28);
                this._set4(o + 32, stroke.gradient.kind, ctx.row, EXTEND[stroke.gradient.extend] ?? Extend.Pad, 0);
            }
            flags |= ctx.gradFlags;
        }
        if (stroke.dash) {
            // closed subpaths stretch the pattern by the factor in their header
            flags |= Flag.Dash;
            this._set4(o + 36, stroke.dash[0], stroke.dash[1], stroke.dashOffset, 0);
        }
        this._set4(o + 16, Prim.Path, flags | this._fx(o, stroke), stroke.width, stroke.blur);
    }

    private _emitArea(shape: Extract<Shape, { kind: 'area' }>, fill: Paint): void {
        const { top, bottom } = shape;
        const n = top.length / 2;

        if (n < 2) return;
        const frame = this._frame(shape);
        const sigma = fill.blur;
        const pad = SilkGraphics._reach(fill);
        const y0 = frame.y - pad;
        const y1 = frame.y + frame.h + pad;
        let base = Flag.Fill;

        if (sigma > 0) base |= Flag.Dither;
        let row = -1;
        let gradFlags = 0;
        let first = -1;
        let lastIdx = -1;

        for (let i = 0; i < n - 1; i++) {
            if (top[(i + 1) * 2] - top[i * 2] > 1e-9) {
                if (first < 0) first = i;
                lastIdx = i;
            }
        }
        for (let i = first; i >= 0 && i <= lastIdx; i++) {
            const xa = top[i * 2];
            const xb = top[(i + 1) * 2];

            if (xb - xa <= 1e-9) continue;
            const o = this._alloc();
            let flags = base;

            if (i === first) flags |= Flag.EdgeLeft;
            if (i === lastIdx) flags |= Flag.EdgeRight;
            this._set4(o + 4, xa, top[i * 2 + 1], xb, top[i * 2 + 3]);
            this._set4(o + 8, bottom[i * 2], bottom[i * 2 + 1], bottom[(i + 1) * 2], bottom[i * 2 + 3]);
            this._setBounds(o, i === first ? xa - pad : xa, y0, i === lastIdx ? xb + pad : xb, y1);
            this._premul(o + 20, fill.rgba);
            if (fill.gradient) {
                if (row < 0) {
                    gradFlags = this._gradient(o, fill.gradient, frame, false);
                    row = this._f[o + 33];
                } else {
                    fill.gradient.resolve(frame, this._f, o + 28);
                    this._set4(o + 32, fill.gradient.kind, row, EXTEND[fill.gradient.extend] ?? Extend.Pad, 0);
                }
                flags |= gradFlags;
            }
            this._set4(o + 16, Prim.Area, flags | this._fx(o, fill), 0, sigma);
        }
    }
}

function reversePairs(pts: number[]): number[] {
    const out: number[] = [];

    for (let i = pts.length - 2; i >= 0; i -= 2) out.push(pts[i], pts[i + 1]);

    return out;
}

/** Shrinks a triangle towards its incenter so that re-inflating by `r` rounds its corners. */
function insetTriangle(p: number[], r: number): number[] {
    if (r <= 0) return [...p, 0];
    const [x0, y0, x1, y1, x2, y2] = p;
    const a = Math.hypot(x2 - x1, y2 - y1);
    const b = Math.hypot(x2 - x0, y2 - y0);
    const c = Math.hypot(x1 - x0, y1 - y0);
    const per = a + b + c;

    if (per <= 0) return [...p, 0];
    const ix = (a * x0 + b * x1 + c * x2) / per;
    const iy = (a * y0 + b * y1 + c * y2) / per;
    const area = Math.abs((x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)) / 2;
    const inr = (2 * area) / per;
    const rr = Math.min(r, inr * 0.95);
    const k = (inr - rr) / inr;

    return [
        ix + (x0 - ix) * k,
        iy + (y0 - iy) * k,
        ix + (x1 - ix) * k,
        iy + (y1 - iy) * k,
        ix + (x2 - ix) * k,
        iy + (y2 - iy) * k,
        rr,
    ];
}

/**
 * Corner points of a shape whose corners are sharp (a rect without radius, a triangle or star
 * without corner rounding), for strokes with miter or bevel joins. Null for every other shape.
 */
function sharpOutline(shape: Shape): number[] | null {
    if (shape.kind === 'rect') {
        if (shape.r.some((r) => r > 0)) return null;
        const c = Math.cos(shape.rot);
        const s = Math.sin(shape.rot);
        const out: number[] = [];

        for (const [x, y] of [
            [-shape.hw, -shape.hh],
            [shape.hw, -shape.hh],
            [shape.hw, shape.hh],
            [-shape.hw, shape.hh],
        ]) {
            out.push(shape.cx + c * x - s * y, shape.cy + s * x + c * y);
        }

        return out;
    }
    if (shape.kind === 'triangle') return shape.corner > 0 ? null : [...shape.pts];
    if (shape.kind === 'star') {
        if (shape.corner > 0) return null;
        const an = Math.PI / shape.n;
        // a regular polygon is a star whose inner points sit on its edges
        const regular = Math.abs(shape.ri - shape.r * Math.cos(an)) < 1e-6 * shape.r;
        const out: number[] = [];

        for (let i = 0; i < shape.n; i++) {
            const a = shape.rot + i * 2 * an;

            out.push(shape.cx + shape.r * Math.sin(a), shape.cy - shape.r * Math.cos(a));
            if (!regular) out.push(shape.cx + shape.ri * Math.sin(a + an), shape.cy - shape.ri * Math.cos(a + an));
        }

        return out;
    }

    return null;
}

/** Moves every edge of a closed polygon outwards by `d` (inwards when negative), keeping sharp corners. */
function offsetPolygon(pts: number[], d: number): number[] {
    const n = pts.length >> 1;
    let area = 0;

    for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;

        area += pts[i * 2] * pts[j * 2 + 1] - pts[j * 2] * pts[i * 2 + 1];
    }
    const sg = area > 0 ? 1 : -1;
    const normal = (i: number, j: number): [number, number] => {
        const tx = pts[j * 2] - pts[i * 2];
        const ty = pts[j * 2 + 1] - pts[i * 2 + 1];
        const len = Math.hypot(tx, ty) || 1;

        return [(sg * ty) / len, (-sg * tx) / len];
    };
    const out: number[] = [];

    for (let i = 0; i < n; i++) {
        const [ax, ay] = normal((i - 1 + n) % n, i);
        const [bx, by] = normal(i, (i + 1) % n);
        const k = d / Math.max(1 + ax * bx + ay * by, 1e-6);

        out.push(pts[i * 2] + (ax + bx) * k, pts[i * 2 + 1] + (ay + by) * k);
    }

    return out;
}

/**
 * How far a stroke paints from its centre line, local units: half its width (more for square caps
 * and miters), its blur and spread, and one unit for the anti-aliasing ramp.
 */
function strokeRadius(stroke: Stroke): number {
    const hw = stroke.width / 2;
    const corner = Math.max(
        stroke.cap === Cap.Square ? Math.SQRT2 : 1,
        stroke.join === Join.Miter ? stroke.miterLimit : 1,
    );

    return hw * corner + 3 * Math.max(stroke.blur, stroke.blurTo) + Math.max(stroke.spread, 0) + 1;
}

/** Bounds of `a op b` for boxes [minX, minY, maxX, maxY]: the first box for a subtraction, the overlap for an intersection. */
function opBox(op: number, a: number[], b: number[]): number[] {
    if (op === OP.subtract) return a;
    if (op === OP.intersect)
        return [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];

    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

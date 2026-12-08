import { Cap, GradKind, Join } from '../constants';
import { sampleMesh } from '../gradient';
import type { GlyphInk } from '../shader-slot';
import { type Geom, type GradRef, type Item, Kind, type PaintRef, type StrokeRef } from './decode';
import { cssColor, gradientSpec, type Stops, sampleStops } from './ramp';
import { replay } from './shapes';

/*
 * Draws decoded items with Canvas 2D. Two routes:
 *
 *  - direct: a path with a flat or gradient paint goes straight to the target as one `fill` or
 *    `stroke`. Inside and outside strokes clip to the shape and stroke at twice the width.
 *  - masked: blur, spread, inner shadows, shape operations and uneven alignments first build the
 *    coverage of the item in an offscreen layer, then paint through it. A level set of the shape's
 *    distance field at offset r is the fill plus (r > 0) or minus (r < 0) a round stroke of width
 *    2r, and the shader's rules for combining distances turn into `destination-in` and
 *    `destination-out`. Blur is a canvas shadow of the layer drawn off screen, which every browser has.
 */

type Ctx = CanvasRenderingContext2D;
/** What Canvas 2D takes as `fillStyle` and `strokeStyle`: a CSS colour, a gradient or a pattern. */
export type CanvasStyle = string | CanvasGradient | CanvasPattern;

/** A device transform: local units to pixels of the target canvas. */
export interface DeviceMatrix {
    /** x scale. */
    a: number;
    /** y skew. */
    b: number;
    /** x skew. */
    c: number;
    /** y scale. */
    d: number;
    /** x translation. */
    tx: number;
    /** y translation. */
    ty: number;
}

interface Layer {
    canvas: HTMLCanvasElement;
    x: Ctx;
}

const CAPS: CanvasLineCap[] = ['butt', 'round', 'square'];
const JOINS: Record<number, CanvasLineJoin> = { [Join.Round]: 'round', [Join.Miter]: 'miter', [Join.Bevel]: 'bevel' };
const WHITE = '#fff';
/** Blur levels a progressive blur is cross-faded from. */
const BLUR_STEPS = 6;
/** Samples of a mesh gradient image per grid cell of the baked 16 x 16 mesh. */
const MESH_SCALE = 4;
/** Largest side of an offscreen layer, device pixels. */
const MAX_LAYER = 8192;

const paths = new WeakMap<number[], Path2D>();

/** The `Path2D` of recorded commands, built once per array. */
function path2d(d: number[]): Path2D {
    let p = paths.get(d);

    if (!p) {
        p = new Path2D();
        replay(d, p);
        paths.set(d, p);
    }

    return p;
}

/** The kept picture of a layered item, see `Painter.cache`. */
interface Kept {
    /** Null until the item was seen twice with the same matrix. */
    canvas: HTMLCanvasElement | null;
    a: number;
    b: number;
    c: number;
    d: number;
    tint: number;
    /** Where the picture goes, relative to the translation of the matrix. */
    x: number;
    y: number;
    w: number;
    h: number;
    /** Time of the last draw, ms. */
    used: number;
}

/** Largest kept picture, in pixels. */
const KEEP_MAX = 1 << 20;
/** Pixels all kept pictures may hold together. */
const KEEP_BUDGET = 16e6;
/** A picture not drawn for this long is dropped, ms. */
const KEEP_MS = 2000;

/** A fill whose half width is under this many blur sigmas is blurred along its distance field. */
const FIELD_NEAR = 2.5;
/** Blur of one level of the field stack, as a share of the full blur. */
const FIELD_SOFT = 0.5;
/** Distance between two levels of the field stack, as a share of the full blur. */
const FIELD_STEP = 0.6;
/** How many sigmas of the falloff the field stack covers to each side. */
const FIELD_REACH = 2.5;

/** The standard normal distribution function, with the error function of the shader. */
function normalCdf(x: number): number {
    const a = Math.abs(x) / Math.SQRT2;
    let t = 1 + (0.278393 + (0.230389 + 0.078108 * (a * a)) * a) * a;

    t *= t;
    const erf = 1 - 1 / (t * t);

    return x < 0 ? 0.5 - 0.5 * erf : 0.5 + 0.5 * erf;
}

/** Operand depth of a region, which bounds the layers its masks need. */
function depth(g: Geom): number {
    return g.t === 'op' ? 1 + Math.max(depth(g.a), depth(g.b)) : 0;
}

/**
 * Draws {@link Item}s on a Canvas 2D context. One painter serves a renderer: it owns the
 * offscreen layers and the gradient styles, and `begin` points it at a target for one object.
 */
export class Painter {
    /** The target context. */
    ctx!: Ctx;
    /** Device pixels per local unit: the uniform scale of the transform. */
    scale = 1;
    /** Opacity of the object, 0 to 1. */
    alpha = 1;
    /** Reduced ramp of an atlas row. Set by the pipe. */
    ramps: (row: number) => Stops = () => [0, 0, 0, 0, 0, 1, 0, 0, 0, 0];
    /** The 16 x 16 samples of a mesh gradient row, premultiplied. Set by the pipe. */
    meshes: (row: number) => Float32Array | null = () => null;
    /** Finds the font and character of a glyph cell. Set by the text module through the slot. */
    glyphs: ((x: number, y: number) => GlyphInk | null) | null = null;
    /**
     * Keeps the picture of every blurred, spread or combined item that holds still (same scale,
     * rotation and tint as the frame before) and copies it instead of drawing it again. Moving
     * such an item is free, turning or scaling it draws it again. Default true.
     */
    cache = true;

    private _m: DeviceMatrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    private readonly _tint = [1, 1, 1];
    private _op: GlobalCompositeOperation = 'source-over';
    private _w = 0;
    private _h = 0;
    private readonly _layers: Layer[] = [];
    private readonly _create: (w: number, h: number) => HTMLCanvasElement;
    /** The open layer rectangle in device pixels. */
    private _lx = 0;
    private _ly = 0;
    private _lw = 0;
    private _lh = 0;
    private readonly _styles = new WeakMap<PaintRef, { key: number; style: CanvasStyle | null }>();
    private readonly _meshImages = new Map<string, HTMLCanvasElement>();
    private readonly _conic: boolean;
    private readonly _filter: boolean;
    private readonly _kept = new Map<Item, Kept>();
    private _keptPixels = 0;
    private _now = 0;
    private _swept = 0;

    /** `create` makes the offscreen canvases (the pipe passes Pixi's DOM adapter). */
    constructor(create: (w: number, h: number) => HTMLCanvasElement) {
        this._create = create;
        const probe = create(1, 1).getContext('2d') as Ctx | null;

        this._conic = !!probe && typeof probe.createConicGradient === 'function';
        this._filter = !!probe && 'filter' in probe;
    }

    /**
     * Points the painter at `ctx` for one object: its device transform, opacity, tint (red,
     * green, blue from 0 to 1) and the composite operation of its blend mode.
     */
    begin(ctx: Ctx, m: DeviceMatrix, alpha: number, r: number, g: number, b: number): void {
        this.ctx = ctx;
        this._m = m;
        this.alpha = alpha;
        this._tint[0] = r;
        this._tint[1] = g;
        this._tint[2] = b;
        this._op = ctx.globalCompositeOperation;
        this._w = ctx.canvas.width;
        this._h = ctx.canvas.height;
        this.scale = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
        this._now = performance.now();
        if (this._now - this._swept > 1000) this._sweep();
    }

    /** Frees the offscreen layers. */
    destroy(): void {
        for (const l of this._layers) l.canvas.width = l.canvas.height = 0;
        this._layers.length = 0;
        this._meshImages.clear();
        this._kept.clear();
        this._keptPixels = 0;
    }

    // ------------------------------------------------------------------- colours and shadows

    /** CSS colour of a straight colour, multiplied by the object's tint. */
    css(r: number, g: number, b: number, a: number): string {
        const t = this._tint;

        return cssColor(r * a, g * a, b * a, a, [t[0], t[1], t[2], 1]);
    }

    /**
     * A fill or stroke style for a gradient of the atlas, or null when Canvas cannot draw that
     * kind. `mul` multiplies the ramp (red, green, blue, alpha), and the tint is applied on top.
     */
    gradient(
        kind: number,
        row: number,
        extend: number,
        g: ArrayLike<number>,
        bounds: ArrayLike<number>,
        mul: ArrayLike<number>,
    ): CanvasStyle | null {
        const t = this._tint;
        const m = [mul[0] * t[0], mul[1] * t[1], mul[2] * t[2], mul[3]];

        if (kind === GradKind.Mesh) return this._mesh(row, g, m);
        const stops = this.ramps(row);
        const spec = gradientSpec(kind, extend, g, stops, bounds);

        if (!spec) return null;
        const ctx = this.ctx;
        let grad: CanvasGradient;

        if (spec.type === 'linear') {
            grad = ctx.createLinearGradient(spec.geo[0], spec.geo[1], spec.geo[2], spec.geo[3]);
        } else if (spec.type === 'radial') {
            grad = ctx.createRadialGradient(
                spec.geo[0],
                spec.geo[1],
                spec.geo[2],
                spec.geo[0],
                spec.geo[1],
                spec.geo[3],
            );
        } else if (this._conic) grad = ctx.createConicGradient(spec.geo[0], spec.geo[1], spec.geo[2]);
        else {
            // no conic gradients in this browser: the middle of the ramp
            const c = sampleStops(stops, 0.5);

            return cssColor(c[0], c[1], c[2], c[3], m);
        }
        addStops(grad, spec.stops, m);

        return grad;
    }

    /**
     * Draws what `draw` paints as a blurred shadow in `color`: `sigma` is the standard deviation
     * and (`dx`, `dy`) the offset, in local units. `draw` gets a context with the local
     * transform and must paint opaque.
     */
    shadow(
        color: string,
        sigma: number,
        dx: number,
        dy: number,
        draw: (ctx: Ctx) => void,
        bounds?: ArrayLike<number>,
    ): void {
        const ctx = this.ctx;
        const m = this._m;

        if (bounds) {
            // one shadow for everything: flatten the drawing on a layer first
            const ddx = m.a * dx + m.c * dy;
            const ddy = m.b * dx + m.d * dy;

            if (!this._openBounds(bounds, 3 * sigma * this.scale + Math.hypot(ddx, ddy) + 2)) return;
            const l = this._layer(0);
            const off = this._far(this._lw);

            this._local(l.x, this._lx, this._ly);
            draw(l.x);
            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.shadowColor = color;
            ctx.shadowBlur = 2 * sigma * this.scale;
            ctx.shadowOffsetX = off + ddx;
            ctx.shadowOffsetY = ddy;
            ctx.drawImage(l.canvas, 0, 0, this._lw, this._lh, this._lx - off, this._ly, this._lw, this._lh);
            ctx.restore();

            return;
        }
        const far = this._far(this._w);

        ctx.save();
        ctx.setTransform(m.a, m.b, m.c, m.d, m.tx - far, m.ty);
        ctx.shadowColor = color;
        ctx.shadowBlur = 2 * sigma * this.scale;
        ctx.shadowOffsetX = far + m.a * dx + m.c * dy;
        ctx.shadowOffsetY = m.b * dx + m.d * dy;
        ctx.fillStyle = ctx.strokeStyle = '#000';
        draw(ctx);
        ctx.restore();
    }

    // ----------------------------------------------------------------------------------- items

    /** Draws one item on the target. */
    draw(item: Item): void {
        const ctx = this.ctx;

        ctx.globalCompositeOperation = item.add ? 'lighter' : this._op;
        ctx.globalAlpha = this.alpha;
        const layered = item.kind === Kind.Inner || item.blur > 0 || item.blurTo >= 0 || item.spread !== 0;

        if ((layered || !this._direct(item)) && !this._still(item)) this._layered(item);
        ctx.globalCompositeOperation = this._op;
    }

    /** The route through offscreen layers. */
    private _layered(item: Item): void {
        if (item.kind === Kind.Inner) this._inner(item);
        else this._masked(item);
    }

    /**
     * Draws a layered item from its kept picture. An item seen twice in a row with the same
     * scale, rotation and tint holds still. Its picture is then drawn once into a canvas of its
     * own and copied from then on, moved by whole pixels. False when the item has to be drawn.
     */
    private _still(item: Item): boolean {
        if (!this.cache) return false;
        const m = this._m;
        const t = this._tint;
        const tint = ((t[0] * 255) << 16) | ((t[1] * 255) << 8) | (t[2] * 255);
        let e = this._kept.get(item);

        if (!e || e.a !== m.a || e.b !== m.b || e.c !== m.c || e.d !== m.d || e.tint !== tint) {
            if (e) this._keptPixels -= e.w * e.h;
            e = { canvas: null, a: m.a, b: m.b, c: m.c, d: m.d, tint, x: 0, y: 0, w: 0, h: 0, used: this._now };
            this._kept.set(item, e);

            return false;
        }
        e.used = this._now;
        if (!e.canvas) {
            const b = item.bounds;
            let x0 = Infinity;
            let y0 = Infinity;
            let x1 = -Infinity;
            let y1 = -Infinity;

            for (let i = 0; i < 4; i++) {
                const lx = i & 1 ? b[2] : b[0];
                const ly = i & 2 ? b[3] : b[1];
                const dx = m.a * lx + m.c * ly + m.tx;
                const dy = m.b * lx + m.d * ly + m.ty;

                x0 = Math.min(x0, dx);
                y0 = Math.min(y0, dy);
                x1 = Math.max(x1, dx);
                y1 = Math.max(y1, dy);
            }
            x0 = Math.floor(x0) - 2;
            y0 = Math.floor(y0) - 2;
            const w = Math.ceil(x1) + 2 - x0;
            const h = Math.ceil(y1) + 2 - y0;

            if (!(w > 0 && h > 0) || w * h > KEEP_MAX || this._keptPixels + w * h > KEEP_BUDGET) return false;
            const canvas = this._create(w, h);
            const { ctx, alpha } = this;
            const op = this._op;
            const tw = this._w;
            const th = this._h;

            // the same drawing, on the item's own canvas
            this.ctx = canvas.getContext('2d') as Ctx;
            this._m = { a: m.a, b: m.b, c: m.c, d: m.d, tx: m.tx - x0, ty: m.ty - y0 };
            this.alpha = 1;
            this._op = 'source-over';
            this._w = w;
            this._h = h;
            this._layered(item);
            this.ctx = ctx;
            this._m = m;
            this.alpha = alpha;
            this._op = op;
            this._w = tw;
            this._h = th;
            e.canvas = canvas;
            e.x = x0 - m.tx;
            e.y = y0 - m.ty;
            e.w = w;
            e.h = h;
            this._keptPixels += w * h;
        }
        const ctx = this.ctx;

        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(e.canvas, Math.round(e.x + m.tx), Math.round(e.y + m.ty));

        return true;
    }

    /** Forgets the pictures of items that were not drawn for a while. */
    private _sweep(): void {
        this._swept = this._now;
        for (const [item, e] of this._kept) {
            if (this._now - e.used < KEEP_MS) continue;
            this._keptPixels -= e.w * e.h;
            this._kept.delete(item);
        }
    }

    /** The direct route. False when the item needs a mask. */
    private _direct(item: Item): boolean {
        const g = item.geom;
        const ctx = this.ctx;
        const st = item.stroke;

        if (g.t === 'op') return false;
        // an uneven alignment is a band between two level sets
        const band = item.kind === Kind.Closed && st !== null && st.align !== 0 && Math.abs(st.align) !== 1;

        if (g.t === 'glyph') {
            const turned = g.rot !== 0 && (item.fill?.grad || st?.paint.grad);

            if (turned || (st && st.align !== 0)) return false;
            const ink = this.glyphs?.(g.cell[0], g.cell[1]);

            if (!ink) return true;
            if (item.fill) {
                ctx.fillStyle = this._style(item.fill, item);
                this._text(ctx, g, ink, false, 0, 0);
            }
            if (st) {
                ctx.strokeStyle = this._style(st.paint, item);
                this._strokeSetup(ctx, st, st.width);
                this._text(ctx, g, ink, true, 0, 0);
            }

            return true;
        }
        const p = path2d(g.d);

        this._local(ctx, 0, 0);
        if (item.kind === Kind.Taper && st) {
            if (st.paint.grad?.kind === GradKind.Path && item.taper) this._taperAlong(ctx, item.taper, st.paint);
            else {
                ctx.fillStyle = this._style(st.paint, item);
                ctx.fill(p);
            }

            return true;
        }
        if (item.fill) {
            ctx.fillStyle = this._style(item.fill, item);
            ctx.fill(p, g.evenodd ? 'evenodd' : 'nonzero');
        }
        if (st && band) this._maskedStroke(item, st);
        else if (st) this._stroke(ctx, item, st, this._strokeStyle(st, item), 0, 0, 0);

        return true;
    }

    /**
     * Strokes the item's path on `x` (the target or a layer at `ox`, `oy`). `style` null means a
     * gradient along the path, which is drawn in pieces. `grow` widens the line on both sides.
     */
    private _stroke(
        x: Ctx,
        item: Item,
        st: StrokeRef,
        style: CanvasStyle | null,
        ox: number,
        oy: number,
        grow: number,
    ): void {
        const g = item.geom;

        if (g.t !== 'path') return;
        const p = path2d(g.d);
        const width = st.width + 2 * grow;

        this._local(x, ox, oy);
        if (style === null) {
            this._along(x, item, st, width);

            return;
        }
        x.strokeStyle = style;
        if (item.kind === Kind.Closed && st.align !== 0) {
            // inside: clip to the shape. Outside: clip to everything else. Then twice the width.
            x.save();
            if (st.align < 0) x.clip(p, g.evenodd ? 'evenodd' : 'nonzero');
            else {
                const outside = new Path2D(p);
                const b = item.bounds;
                const pad = st.width * 2 + 4 / this.scale;

                outside.rect(b[0] - pad, b[1] - pad, b[2] - b[0] + 2 * pad, b[3] - b[1] + 2 * pad);
                x.clip(outside, 'evenodd');
            }
            this._strokeSetup(x, st, width * 2);
            x.stroke(p);
            x.restore();

            return;
        }
        const lines = item.lines;

        if (st.dash && lines?.some((l) => l.dashScale !== 1)) {
            // closed subpaths stretch the pattern by their own factor
            for (const l of lines) {
                const one = new Path2D();

                one.moveTo(l.pts[0], l.pts[1]);
                for (let k = 2; k < l.pts.length; k += 2) one.lineTo(l.pts[k], l.pts[k + 1]);
                if (l.closed) one.closePath();
                this._strokeSetup(x, st, width, l.dashScale);
                x.stroke(one);
            }

            return;
        }
        this._strokeSetup(x, st, width);
        x.stroke(p);
    }

    private _strokeSetup(x: Ctx, st: StrokeRef, width: number, dashScale = 1): void {
        x.lineWidth = width;
        x.lineCap = CAPS[st.cap0] ?? 'butt';
        x.lineJoin = JOINS[st.join] ?? 'round';
        x.miterLimit = st.miterLimit;
        if (st.dash) {
            // a zero dash with round caps is a dot: keep a sliver so every browser draws its caps
            x.setLineDash([Math.max(st.dash[0] * dashScale, 1e-3), Math.max(st.dash[1] * dashScale, 1e-3)]);
            x.lineDashOffset = st.dashOffset;
        } else x.setLineDash([]);
    }

    /**
     * A stroke whose gradient runs along its length. Canvas has no such paint, so the line is cut
     * at the middle of its segments into pieces a few pixels long, each with a linear gradient
     * between its ends. Pieces overlap by half a pixel, which hides the seams of opaque lines.
     */
    private _along(x: Ctx, item: Item, st: StrokeRef, width: number): void {
        const lines = item.lines;

        if (!lines) return;
        const grad = st.paint.grad as GradRef;
        const stops = this.ramps(grad.row);
        const t = this._tint;
        const mul = [st.paint.r * t[0], st.paint.g * t[1], st.paint.b * t[2], st.paint.a];
        const c = [0, 0, 0, 0];
        const colorAt = (u: number): string => {
            sampleStops(stops, u, c);

            return cssColor(c[0], c[1], c[2], c[3], mul);
        };
        const lap = 0.5 / this.scale;

        this._strokeSetup(x, st, width);
        x.setLineDash([]);
        for (const { pts, closed } of lines) {
            const n = pts.length >> 1;
            const segs = closed ? n : n - 1;

            if (segs < 1) {
                // a lone point: its caps in the first colour
                x.strokeStyle = colorAt(0);
                x.beginPath();
                x.moveTo(pts[0], pts[1]);
                x.lineTo(pts[0], pts[1]);
                x.stroke();
                continue;
            }
            const cum = [0];

            for (let i = 0; i < segs; i++) {
                const j = ((i + 1) % n) * 2;

                cum.push(cum[i] + Math.hypot(pts[j] - pts[i * 2], pts[j + 1] - pts[i * 2 + 1]));
            }
            const total = cum[segs] || 1;
            const step = Math.max(total / 96, 3 / this.scale);
            // a point at length `u` along segment `i`
            const at = (i: number, u: number): [number, number] => {
                const j = ((i + 1) % n) * 2;
                const len = cum[i + 1] - cum[i] || 1;
                const f = (u - cum[i]) / len;

                return [pts[i * 2] + (pts[j] - pts[i * 2]) * f, pts[i * 2 + 1] + (pts[j + 1] - pts[i * 2 + 1]) * f];
            };
            let from = 0;
            let seg = 0;

            // the ends keep their caps: draw them first, the pieces cover their inner halves
            if (!closed && st.cap0 !== Cap.Butt) {
                for (const [u, i] of [
                    [0, 0],
                    [total, segs - 1],
                ]) {
                    const [px, py] = at(i, u);
                    const [qx, qy] = at(i, u === 0 ? Math.min(lap, total) : Math.max(total - lap, 0));

                    x.strokeStyle = colorAt(u / total);
                    x.beginPath();
                    x.moveTo(qx, qy);
                    x.lineTo(px, py);
                    x.stroke();
                }
            }
            x.lineCap = 'butt';
            while (from < total - 1e-9) {
                // to the middle of the first segment that ends at least one step on, or to the end
                let last = seg;

                while (last < segs - 1 && (cum[last] + cum[last + 1]) / 2 < from + step) last++;
                let to = last >= segs - 1 ? total : (cum[last] + cum[last + 1]) / 2;

                if (to <= from + 1e-9 || total - to < step * 0.25) to = total;
                const endSeg = to >= total ? segs - 1 : last;
                const [ax, ay] = at(seg, from);
                const [bx, by] = at(endSeg, Math.min(to + (to < total ? lap : 0), cum[endSeg + 1]));
                const [ex, ey] = at(endSeg, to);
                const g = x.createLinearGradient(ax, ay, ex, ey);

                g.addColorStop(0, colorAt(from / total));
                g.addColorStop(1, colorAt(to / total));
                // a piece that ends where it began (a closed loop in one piece) has no direction
                x.strokeStyle = Math.hypot(ex - ax, ey - ay) > 1e-6 ? g : colorAt((from + to) / 2 / total);
                x.beginPath();
                x.moveTo(ax, ay);
                for (let i = seg + 1; i <= endSeg; i++) x.lineTo(pts[(i % n) * 2], pts[(i % n) * 2 + 1]);
                x.lineTo(bx, by);
                x.stroke();
                from = to;
                seg = endSeg;
            }
            x.lineCap = CAPS[st.cap0] ?? 'butt';
        }
    }

    /** A tapered stroke with a gradient along it: each wedge with a linear gradient between its ends. */
    private _taperAlong(x: Ctx, taper: number[], paint: PaintRef): void {
        const stops = this.ramps((paint.grad as GradRef).row);
        const t = this._tint;
        const mul = [paint.r * t[0], paint.g * t[1], paint.b * t[2], paint.a];
        const c = [0, 0, 0, 0];

        for (let i = 0; i < taper.length; i += 8) {
            const g = x.createLinearGradient(taper[i], taper[i + 1], taper[i + 3], taper[i + 4]);

            sampleStops(stops, taper[i + 6], c);
            g.addColorStop(0, cssColor(c[0], c[1], c[2], c[3], mul));
            sampleStops(stops, taper[i + 7], c);
            g.addColorStop(1, cssColor(c[0], c[1], c[2], c[3], mul));
            x.fillStyle = g;
            x.beginPath();
            // round both ends: neighbours overlap in the same colour
            x.arc(taper[i], taper[i + 1], taper[i + 2], 0, Math.PI * 2);
            x.fill();
            x.beginPath();
            x.arc(taper[i + 3], taper[i + 4], taper[i + 5], 0, Math.PI * 2);
            const dx = taper[i + 3] - taper[i];
            const dy = taper[i + 4] - taper[i + 1];
            const len = Math.hypot(dx, dy) || 1;
            const nx = -dy / len;
            const ny = dx / len;

            x.moveTo(taper[i] + nx * taper[i + 2], taper[i + 1] + ny * taper[i + 2]);
            x.lineTo(taper[i + 3] + nx * taper[i + 5], taper[i + 4] + ny * taper[i + 5]);
            x.lineTo(taper[i + 3] - nx * taper[i + 5], taper[i + 4] - ny * taper[i + 5]);
            x.lineTo(taper[i] - nx * taper[i + 2], taper[i + 1] - ny * taper[i + 2]);
            x.closePath();
            x.fill();
        }
    }

    /** Draws a glyph cell as text, on the target or on a layer at (`ox`, `oy`). */
    private _text(
        x: Ctx,
        g: Extract<Geom, { t: 'glyph' }>,
        ink: GlyphInk,
        stroke: boolean,
        ox: number,
        oy: number,
    ): void {
        const k = (2 * g.hw) / Math.max(g.cell[2] - g.cell[0], 1e-6);
        const font = ink.font(ink.size * k);

        this._local(x, ox, oy);
        if (g.rot !== 0) {
            x.translate(g.cx, g.cy);
            x.rotate(g.rot);
            x.translate(-g.cx, -g.cy);
        }
        if (x.font !== font) x.font = font;
        x.textBaseline = 'alphabetic';
        x.textAlign = 'left';
        if (stroke) x.strokeText(ink.char, g.cx - g.hw - ink.left * k, g.cy - g.hh - ink.top * k);
        else x.fillText(ink.char, g.cx - g.hw - ink.left * k, g.cy - g.hh - ink.top * k);
    }

    // ---------------------------------------------------------------------------------- styles

    /** Fill style of a paint: a colour, a gradient or a mesh pattern. A path gradient falls back to its middle colour. */
    private _style(paint: PaintRef, item: Item): CanvasStyle {
        const t = this._tint;
        const key = ((t[0] * 255) << 16) | ((t[1] * 255) << 8) | (t[2] * 255);
        const hit = this._styles.get(paint);

        if (hit && hit.key === key && hit.style) return hit.style;
        let style: CanvasStyle | null = null;
        const grad = paint.grad;

        if (grad) {
            let kind = grad.kind;
            let g: ArrayLike<number> = grad.g;

            // along an arc is a conic gradient around its centre
            if (kind === GradKind.Path && item.arc) {
                kind = GradKind.Conic;
                g = [item.arc[0], item.arc[1], item.arc[3], item.arc[4]];
            }
            style = this.gradient(kind, grad.row, grad.extend, g, item.bounds, [paint.r, paint.g, paint.b, paint.a]);
            if (!style) {
                const c = sampleStops(this.ramps(grad.row), 0.5);

                style = cssColor(c[0], c[1], c[2], c[3], [paint.r * t[0], paint.g * t[1], paint.b * t[2], paint.a]);
            }
        } else style = this.css(paint.r, paint.g, paint.b, paint.a);
        this._styles.set(paint, { key, style });

        return style;
    }

    /** Stroke style, or null for a gradient along a path, which `_along` draws in pieces. */
    private _strokeStyle(st: StrokeRef, item: Item): CanvasStyle | null {
        if (st.paint.grad?.kind === GradKind.Path && item.lines) return null;

        return this._style(st.paint, item);
    }

    /** A mesh gradient as a pattern: the baked 16 x 16 grid, resampled with the shader's bicubic filter. */
    private _mesh(row: number, g: ArrayLike<number>, mul: number[]): CanvasStyle | null {
        const data = this.meshes(row);

        if (!data) return null;
        const key = `${row}|${mul.map((v) => v.toFixed(3)).join(',')}|${data[0]},${data[511]},${data[1023]}`;
        let image = this._meshImages.get(key);
        const n = 15 * MESH_SCALE + 1;

        if (!image) {
            image = this._create(n, n);
            const x = image.getContext('2d') as Ctx;
            const px = x.createImageData(n, n);
            const values: number[][] = [];

            for (let i = 0; i < 256; i++) values.push([data[i * 4], data[i * 4 + 1], data[i * 4 + 2], data[i * 4 + 3]]);
            for (let j = 0; j < n; j++) {
                for (let i = 0; i < n; i++) {
                    const v = sampleMesh(values, 16, 16, i / MESH_SCALE, j / MESH_SCALE);
                    const a = Math.min(1, Math.max(0, v[3]));
                    const o = (j * n + i) * 4;
                    const inv = a > 1e-6 ? 255 / a : 0;

                    px.data[o] = Math.min(255, Math.max(0, v[0] * inv * mul[0]));
                    px.data[o + 1] = Math.min(255, Math.max(0, v[1] * inv * mul[1]));
                    px.data[o + 2] = Math.min(255, Math.max(0, v[2] * inv * mul[2]));
                    px.data[o + 3] = a * mul[3] * 255;
                }
            }
            x.putImageData(px, 0, 0);
            if (this._meshImages.size > 64) this._meshImages.clear();
            this._meshImages.set(key, image);
        }
        const pattern = this.ctx.createPattern(image, 'no-repeat');

        if (!pattern) return null;
        const sx = (g[2] - g[0]) / (n - 1);
        const sy = (g[3] - g[1]) / (n - 1);

        // pixel centres sit on the grid points: the first on the box's corner
        pattern.setTransform(new DOMMatrix([sx, 0, 0, sy, g[0] - sx / 2, g[1] - sy / 2]));

        return pattern;
    }

    // ---------------------------------------------------------------------------------- layers

    private _local(x: Ctx, ox: number, oy: number): void {
        const m = this._m;

        x.setTransform(m.a, m.b, m.c, m.d, m.tx - ox, m.ty - oy);
    }

    /** An offset that puts anything `size` wide off the target, for shadows of things drawn off screen. */
    private _far(size: number): number {
        return Math.ceil(size + this._lw + Math.abs(this._lx)) + 64;
    }

    /**
     * Opens the layer rectangle: the bounds of `item` on the target, in device pixels, cut to the
     * target plus `reach` (how far off-screen coverage still matters, for blurs). False when
     * nothing of it is on the target.
     */
    private _open(item: Item, reach: number): boolean {
        return this._openBounds(item.bounds, reach);
    }

    private _openBounds(b: ArrayLike<number>, reach: number): boolean {
        const m = this._m;
        let x0 = Infinity;
        let y0 = Infinity;
        let x1 = -Infinity;
        let y1 = -Infinity;

        for (let i = 0; i < 4; i++) {
            const lx = i & 1 ? b[2] : b[0];
            const ly = i & 2 ? b[3] : b[1];
            const dx = m.a * lx + m.c * ly + m.tx;
            const dy = m.b * lx + m.d * ly + m.ty;

            x0 = Math.min(x0, dx);
            y0 = Math.min(y0, dy);
            x1 = Math.max(x1, dx);
            y1 = Math.max(y1, dy);
        }
        const pad = 2;

        x0 = Math.max(Math.floor(x0 - pad), -Math.ceil(reach));
        y0 = Math.max(Math.floor(y0 - pad), -Math.ceil(reach));
        x1 = Math.min(Math.ceil(x1 + pad), this._w + Math.ceil(reach));
        y1 = Math.min(Math.ceil(y1 + pad), this._h + Math.ceil(reach));
        if (!(x1 > x0 && y1 > y0)) return false;
        this._lx = x0;
        this._ly = y0;
        this._lw = Math.min(x1 - x0, MAX_LAYER);
        this._lh = Math.min(y1 - y0, MAX_LAYER);

        return true;
    }

    /** Layer `i`, cleared over the open rectangle, with its state reset. */
    private _layer(i: number): Layer {
        let l = this._layers[i];

        if (!l) {
            const canvas = this._create(Math.max(this._lw, 64), Math.max(this._lh, 64));

            l = { canvas, x: canvas.getContext('2d') as Ctx };
            this._layers[i] = l;
        }
        const { canvas, x } = l;

        if (canvas.width < this._lw || canvas.height < this._lh) {
            // growing resets the context
            canvas.width = Math.max(canvas.width, this._lw);
            canvas.height = Math.max(canvas.height, this._lh);
        } else {
            x.setTransform(1, 0, 0, 1, 0, 0);
            x.globalCompositeOperation = 'source-over';
            x.globalAlpha = 1;
            x.clearRect(0, 0, this._lw, this._lh);
        }
        x.fillStyle = x.strokeStyle = WHITE;

        return l;
    }

    /** Copies layer `from` onto `x` with a composite operation, both at the open rectangle. */
    private _blit(x: Ctx, from: Layer, op: GlobalCompositeOperation): void {
        x.setTransform(1, 0, 0, 1, 0, 0);
        x.globalCompositeOperation = op;
        x.drawImage(from.canvas, 0, 0, this._lw, this._lh, 0, 0, this._lw, this._lh);
        x.globalCompositeOperation = 'source-over';
    }

    /**
     * Fills layer `i` with the coverage of `{ distance < r }` for a region. Operands follow the
     * shader's `combineSD`. A union is either side. A subtraction is the first at r minus the
     * second at -r. An intersection is both. An exclusion is the union minus the intersection
     * at -r. Uses layers up to `i + 2 * depth`.
     */
    private _level(i: number, g: Geom, r: number): Layer {
        const l = this._layer(i);

        this._levelInto(l.x, i, g, r);

        return l;
    }

    private _levelInto(x: Ctx, i: number, g: Geom, r: number): void {
        if (g.t !== 'op') {
            this._leaf(x, g, r);

            return;
        }
        this._levelInto(x, i, g.a, r);
        if (g.op === 1) this._blit(x, this._level(i + 1, g.b, -r), 'destination-out');
        else if (g.op === 2) this._blit(x, this._level(i + 1, g.b, r), 'destination-in');
        else {
            // union: a leaf that only adds coverage goes straight in
            if (g.b.t !== 'op' && r >= 0) this._leaf(x, g.b, r);
            else this._blit(x, this._level(i + 1, g.b, r), 'source-over');
            if (g.op === 3) {
                const both = this._level(i + 1, g.a, -r);

                this._blit(both.x, this._level(i + 2, g.b, -r), 'destination-in');
                this._blit(x, both, 'destination-out');
            }
        }
    }

    /** A path or glyph at offset `r` on a layer: the fill, plus or minus a round stroke of width 2r. */
    private _leaf(x: Ctx, g: Exclude<Geom, { t: 'op' }>, r: number): void {
        const width = 2 * Math.abs(r);

        x.fillStyle = x.strokeStyle = WHITE;
        x.lineWidth = width;
        x.lineJoin = 'round';
        x.setLineDash([]);
        if (g.t === 'glyph') {
            const ink = this.glyphs?.(g.cell[0], g.cell[1]);

            if (!ink) return;
            this._text(x, g, ink, false, this._lx, this._ly);
            if (r === 0) return;
            if (r < 0) x.globalCompositeOperation = 'destination-out';
            this._text(x, g, ink, true, this._lx, this._ly);
            x.globalCompositeOperation = 'source-over';

            return;
        }
        const p = path2d(g.d);

        this._local(x, this._lx, this._ly);
        x.fill(p, g.evenodd ? 'evenodd' : 'nonzero');
        if (r === 0) return;
        if (r < 0) x.globalCompositeOperation = 'destination-out';
        x.stroke(p);
        x.globalCompositeOperation = 'source-over';
    }

    // ---------------------------------------------------------------------------------- masked

    private _reach(item: Item): number {
        return 3 * Math.max(item.blur, item.blurTo) * this.scale + 2;
    }

    private _masked(item: Item): void {
        const g = item.geom;
        const st = item.stroke;

        if (item.kind === Kind.Closed && item.fill) {
            if (!this._open(item, this._reach(item))) return;
            const spare = 2 * depth(g) + 1;

            if (this._wide(item)) this._paint(item, this._field(item, spare), item.fill, spare, true);
            else this._paint(item, this._level(0, g, item.spread), item.fill, spare);
        }
        if (st) this._maskedStroke(item, st);
    }

    /**
     * Whether a blurred fill is small next to its blur. The shader blurs along the distance
     * field, and a Gaussian blur of the picture only matches that while the far edge of the shape
     * is out of the blur's reach.
     */
    private _wide(item: Item): boolean {
        if (item.blur <= 0 || item.blurTo >= 0) return false;
        const b = item.bounds;
        // the bounds carry the room for the blur
        const ins = 3 * item.blur + Math.max(item.spread, 0);
        const half = Math.min(b[2] - b[0], b[3] - b[1]) / 2 - ins + item.spread;

        return half < FIELD_NEAR * item.blur;
    }

    /**
     * The blurred coverage of a fill as the shader defines it, in layer `spare`: a function of
     * the distance to the shape alone. It is stacked from the level sets of the region, each
     * blurred by half the blur, so the falloff follows the outline at any size.
     */
    private _field(item: Item, spare: number): Layer {
        const sigma = item.blur;
        const soft = FIELD_SOFT * sigma;
        const step = FIELD_STEP * sigma;
        // the stack and the blur of each level add up to the full blur
        const stack = sigma * Math.sqrt(Math.max(1 - FIELD_SOFT * FIELD_SOFT - (FIELD_STEP * FIELD_STEP) / 12, 0.01));
        const n = Math.ceil((2 * FIELD_REACH * stack) / step) + 1;
        const weights: number[] = [];
        let sum = 0;

        for (let i = 0; i < n; i++) {
            const r = (i - (n - 1) / 2) * step;
            const w = normalCdf((r + step / 2) / stack) - normalCdf((r - step / 2) / stack);

            weights.push(w);
            sum += w;
        }
        const acc = this._layer(spare);
        const x = acc.x;
        const far = this._far(this._lw);

        for (let i = 0; i < n; i++) {
            const mask = this._level(0, item.geom, item.spread + (i - (n - 1) / 2) * step);

            x.save();
            x.setTransform(1, 0, 0, 1, 0, 0);
            x.globalCompositeOperation = 'lighter';
            x.globalAlpha = weights[i] / sum;
            x.shadowColor = WHITE;
            x.shadowBlur = 2 * soft * this.scale;
            x.shadowOffsetX = far;
            x.shadowOffsetY = 0;
            x.drawImage(mask.canvas, 0, 0, this._lw, this._lh, -far, 0, this._lw, this._lh);
            x.restore();
        }

        return acc;
    }

    /** The coverage of a stroke in layer 0, then its paint. */
    private _maskedStroke(item: Item, st: StrokeRef): void {
        const g = item.geom;

        if (!this._open(item, this._reach(item))) return;
        let mask: Layer;
        const closed = item.kind === Kind.Closed;

        if (item.kind === Kind.Taper && g.t === 'path') {
            mask = this._level(0, g, item.spread);
        } else if (g.t === 'path' && (!closed || (item.spread === 0 && Math.abs(st.align) % 1 === 0))) {
            // a real stroke keeps its caps, joins and dashes
            mask = this._layer(0);
            // a gradient along a blurred line has no canvas paint: draw its colours, blur them below
            const along = st.paint.grad?.kind === GradKind.Path && item.lines && this._filter;

            this._stroke(mask.x, item, st, along ? null : WHITE, this._lx, this._ly, item.spread);
            if (along) {
                this._paintColoured(item, mask);

                return;
            }
        } else {
            // the band between two level sets of the region
            const off = (st.align * st.width) / 2 + item.spread;
            const next = 2 * depth(g) + 1;

            mask = this._level(0, g, off + st.width / 2);
            this._blit(mask.x, this._level(next, g, off - st.width / 2), 'destination-out');
        }
        this._paint(item, mask, st.paint, 2 * depth(g) + 2);
    }

    /** A layer that already holds colours, drawn through a blur filter. */
    private _paintColoured(item: Item, layer: Layer): void {
        const ctx = this.ctx;

        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        if (item.blur > 0) ctx.filter = `blur(${item.blur * this.scale}px)`;
        ctx.drawImage(layer.canvas, 0, 0, this._lw, this._lh, this._lx, this._ly, this._lw, this._lh);
        ctx.restore();
    }

    /**
     * Paints through the coverage in `mask` onto the target: tinted as it is, or as a blurred
     * shadow of it. A gradient with blur blurs the coverage into layer `spare` first. `soft`
     * says the coverage is blurred already.
     */
    private _paint(item: Item, mask: Layer, paint: PaintRef, spare: number, soft = false): void {
        const ctx = this.ctx;

        if (!soft && item.blurTo >= 0) {
            mask = this._progressive(item, mask, spare);
            soft = true;
        }
        const blurred = !soft && item.blur > 0;
        const flat = !paint.grad || (paint.grad.kind === GradKind.Path && !item.arc);

        if (blurred && flat) {
            this._shadows(ctx, mask, this._style(paint, item) as string, item, this._lx, this._ly, this._w);

            return;
        }
        let layer = mask;

        if (blurred) {
            layer = this._layer(spare);
            this._shadows(layer.x, mask, WHITE, item, 0, 0, this._lw);
        }
        // colour in: the paint where the coverage is
        const x = layer.x;

        this._local(x, this._lx, this._ly);
        x.globalCompositeOperation = 'source-in';
        x.fillStyle = this._style(paint, item);
        this._fillAll(x);
        x.globalCompositeOperation = 'source-over';
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(layer.canvas, 0, 0, this._lw, this._lh, this._lx, this._ly, this._lw, this._lh);
    }

    /** Fills the whole open rectangle with the current style, under the local transform. */
    private _fillAll(x: Ctx): void {
        const m = this._m;
        const det = m.a * m.d - m.b * m.c || 1;
        let x0 = Infinity;
        let y0 = Infinity;
        let x1 = -Infinity;
        let y1 = -Infinity;

        // the layer rectangle back in local units
        for (let i = 0; i < 4; i++) {
            const dx = this._lx + (i & 1 ? this._lw : 0) - m.tx;
            const dy = this._ly + (i & 2 ? this._lh : 0) - m.ty;
            const lx = (m.d * dx - m.c * dy) / det;
            const ly = (-m.b * dx + m.a * dy) / det;

            x0 = Math.min(x0, lx);
            y0 = Math.min(y0, ly);
            x1 = Math.max(x1, lx);
            y1 = Math.max(y1, ly);
        }
        x.fillRect(x0, y0, x1 - x0, y1 - y0);
    }

    /**
     * Draws `mask` on `x` as a shadow in `color`, blurred by the item's blur. The layer itself
     * lands off the canvas, and its shadow lands at (`ox`, `oy`).
     */
    private _shadows(x: Ctx, mask: Layer, color: string, item: Item, ox: number, oy: number, size: number): void {
        const far = this._far(size);

        x.save();
        x.setTransform(1, 0, 0, 1, 0, 0);
        x.shadowColor = color;
        x.shadowBlur = 2 * item.blur * this.scale;
        x.shadowOffsetX = far;
        x.shadowOffsetY = 0;
        x.drawImage(mask.canvas, 0, 0, this._lw, this._lh, ox - far, oy, this._lw, this._lh);
        x.restore();
    }

    /**
     * The coverage of a progressive blur in layer `spare`: copies of `mask` at a few blurs from
     * one end to the other, cross-faded along the angle. Uses layer `spare + 1` too.
     */
    private _progressive(item: Item, mask: Layer, spare: number): Layer {
        // as the vertex shader: 0 at the shape's near edge along the angle, 1 at its far edge
        const cos = Math.cos(item.blurAngle);
        const sin = Math.sin(item.blurAngle);
        const ins = 3 * Math.max(item.blur, item.blurTo) + Math.max(item.spread, 0);
        const b = item.bounds;
        const w = Math.max(b[2] - b[0] - 2 * ins, 0);
        const h = Math.max(b[3] - b[1] - 2 * ins, 0);
        const lo = (b[0] + ins) * cos + (b[1] + ins) * sin - (cos < 0 ? -cos * w : 0) - (sin < 0 ? -sin * h : 0);
        const span = Math.max(Math.abs(cos) * w + Math.abs(sin) * h, 1e-6);
        const acc = this._layer(spare);
        const far = this._far(this._lw);
        const last = BLUR_STEPS - 1;

        for (let k = 0; k <= last; k++) {
            const t = this._layer(spare + 1);
            const x = t.x;
            const sigma = item.blur + (item.blurTo - item.blur) * (k / last);

            x.save();
            x.shadowColor = WHITE;
            x.shadowBlur = 2 * sigma * this.scale;
            x.shadowOffsetX = far;
            x.shadowOffsetY = 0;
            x.drawImage(mask.canvas, 0, 0, this._lw, this._lh, -far, 0, this._lw, this._lh);
            x.restore();
            // this copy's share: full at its own place along the angle, none at its neighbours'
            const s0 = lo + (Math.max(k - 1, 0) / last) * span;
            const s1 = lo + (Math.min(k + 1, last) / last) * span;
            const grad = x.createLinearGradient(cos * s0, sin * s0, cos * s1, sin * s1);

            if (k === 0) {
                grad.addColorStop(0, '#fff');
                grad.addColorStop(1, 'rgba(255,255,255,0)');
            } else if (k === last) {
                grad.addColorStop(0, 'rgba(255,255,255,0)');
                grad.addColorStop(1, '#fff');
            } else {
                grad.addColorStop(0, 'rgba(255,255,255,0)');
                grad.addColorStop(0.5, '#fff');
                grad.addColorStop(1, 'rgba(255,255,255,0)');
            }
            this._local(x, this._lx, this._ly);
            x.globalCompositeOperation = 'destination-in';
            x.fillStyle = grad;
            this._fillAll(x);
            x.globalCompositeOperation = 'source-over';
            // the shares add up to one
            this._blit(acc.x, t, 'lighter');
        }

        return acc;
    }

    /**
     * An inner shadow: the shape, minus a copy of it moved by the offset, shrunk by the spread
     * and blurred. What the copy no longer covers is shaded.
     */
    private _inner(item: Item): void {
        const paint = item.fill;
        const m = this._m;

        if (!paint) return;
        const ddx = m.a * item.dx + m.c * item.dy;
        const ddy = m.b * item.dx + m.d * item.dy;

        if (!this._open(item, 3 * item.blur * this.scale + Math.hypot(ddx, ddy) + 2)) return;
        const span = 2 * depth(item.geom) + 1;
        const shape = this._level(0, item.geom, 0);
        const copy = this._level(span, item.geom, -item.spread);
        const lit = this._layer(2 * span);
        const far = this._far(this._lw);
        const x = lit.x;

        // everything, minus the blurred copy at its offset
        x.fillRect(0, 0, this._lw, this._lh);
        x.save();
        x.globalCompositeOperation = 'destination-out';
        x.shadowColor = '#000';
        x.shadowBlur = 2 * item.blur * this.scale;
        x.shadowOffsetX = far + ddx;
        x.shadowOffsetY = ddy;
        x.drawImage(copy.canvas, 0, 0, this._lw, this._lh, -far, 0, this._lw, this._lh);
        x.restore();
        this._blit(shape.x, lit, 'destination-in');
        shape.x.globalCompositeOperation = 'source-in';
        shape.x.fillStyle = this.css(paint.r, paint.g, paint.b, paint.a);
        shape.x.fillRect(0, 0, this._lw, this._lh);
        shape.x.globalCompositeOperation = 'source-over';
        const ctx = this.ctx;

        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(shape.canvas, 0, 0, this._lw, this._lh, this._lx, this._ly, this._lw, this._lh);
    }
}

/** Adds premultiplied stops to a canvas gradient, multiplied by `mul`. */
function addStops(grad: CanvasGradient, stops: Stops, mul: ArrayLike<number>): void {
    const n = stops.length / 5;

    for (let k = 0; k < n; k++) {
        let c = k * 5;
        const a = stops[c + 4];

        // a clear stop has no colour of its own: take its neighbour's, so the fade keeps its hue
        if (a <= 1e-4) {
            const near = k + 1 < n && stops[(k + 1) * 5 + 4] > 1e-4 ? k + 1 : k > 0 ? k - 1 : k;
            const q = near * 5;
            const na = stops[q + 4];

            grad.addColorStop(
                Math.min(1, Math.max(0, stops[c])),
                na > 1e-4
                    ? cssColor(stops[q + 1] / na, stops[q + 2] / na, stops[q + 3] / na, 1, [mul[0], mul[1], mul[2], 0])
                    : 'rgba(0,0,0,0)',
            );
            continue;
        }
        c = k * 5;
        grad.addColorStop(
            Math.min(1, Math.max(0, stops[c])),
            cssColor(stops[c + 1], stops[c + 2], stops[c + 3], a, mul),
        );
    }
}

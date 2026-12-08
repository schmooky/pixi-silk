import { CAP0_SHIFT, CAP1_SHIFT, Flag, GradKind, Join, Prim, STRIDE } from '../constants';
import {
    edgesPath,
    ellipsePath,
    heartPath,
    PathData,
    rectPath,
    roundedPolygon,
    sectorPath,
    starPath,
    taperPath,
} from './shapes';

/*
 * Reads the instance records a SilkGraphics packs for the shader (44 floats each, see
 * constants.ts) and its path texels, and turns them into a list of things Canvas 2D can draw:
 * a region or a centre line as path commands, with its paints and effects. The records are the
 * same ones the WebGL and WebGPU programs read and the hit test walks, so nothing has to be
 * recorded twice. No DOM here: the tests decode in node.
 */

/** A gradient of a record: its kind, atlas row, extend mode and geometry, as the shader gets them. */
export interface GradRef {
    /** A `GradKind` id. */
    kind: number;
    /** Row of the gradient atlas that holds the baked ramp. */
    row: number;
    /** An `Extend` id: pad, repeat or reflect. */
    extend: number;
    /** Geometry in local units, as `Gradient.resolve` wrote it. */
    g: [number, number, number, number];
}

/** A colour of a record, not premultiplied, 0 to 1, and the gradient it tints if it has one. */
export interface PaintRef {
    /** Red. */
    r: number;
    /** Green. */
    g: number;
    /** Blue. */
    b: number;
    /** Opacity. */
    a: number;
    /** Gradient this colour multiplies, or null for a flat colour. */
    grad: GradRef | null;
}

/** The stroke of a record. */
export interface StrokeRef {
    /** Colour or gradient. */
    paint: PaintRef;
    /** Width in local units. */
    width: number;
    /** -1 inside, 0 centred, +1 outside the outline of a closed shape. */
    align: number;
    /** Start cap, a `Cap` id. Dashes use it at both ends. */
    cap0: number;
    /** End cap, a `Cap` id. */
    cap1: number;
    /** A `Join` id. Outlines of closed shapes are round: they follow the distance field. */
    join: number;
    /** Miter limit, in half widths as in Canvas 2D. */
    miterLimit: number;
    /** Dash and gap lengths, or null for a solid line. */
    dash: [number, number] | null;
    /** Shift of the dash pattern along the path. */
    dashOffset: number;
}

/** What a record covers: a path, a glyph cell of the text atlas, or two of them combined. */
export type Geom =
    | {
          /** Path commands (see `Cmd`). */
          t: 'path';
          /** The commands, flat. */
          d: number[];
          /** Fill rule: true for paths and rings, which fill even-odd. */
          evenodd: boolean;
      }
    | {
          /** A cell of the glyph atlas. */
          t: 'glyph';
          /** Centre x of the cell, local units. */
          cx: number;
          /** Centre y. */
          cy: number;
          /** Half width. */
          hw: number;
          /** Half height. */
          hh: number;
          /** Rotation in radians. */
          rot: number;
          /** The cell in atlas texels: x0, y0, x1, y1. */
          cell: [number, number, number, number];
      }
    | {
          /** Two operands combined. */
          t: 'op';
          /** 0 union, 1 subtract, 2 intersect, 3 exclude. */
          op: number;
          /** First operand. */
          a: Geom;
          /** Second operand. */
          b: Geom;
      };

/** A subpath of a stroked path, kept for dashes that stretch and for gradients along the line. */
export interface Line {
    /** Points, x and y in turn. */
    pts: number[];
    /** Whether the last point joins the first. */
    closed: boolean;
    /** Factor the dash pattern is stretched by so it tiles on a closed subpath. */
    dashScale: number;
}

/** Item kinds of {@link Item.kind}. */
export const Kind = {
    /** A closed region with a fill, a stroke along its outline, or both. */
    Closed: 0,
    /** A centre line with a stroke: an arc or a path. */
    Open: 1,
    /** An inner shadow of a closed region. */
    Inner: 2,
    /** A tapered stroke: a region made of round-ended wedges, filled with the stroke paint. */
    Taper: 3,
} as const;

/** One thing to draw: a decoded record, or a run of records that make one shape. */
export interface Item {
    /** One of {@link Kind}. */
    kind: number;
    /** The region (closed, inner, taper) or the centre line (open). */
    geom: Geom;
    /** Fill paint, or null. An inner shadow keeps its colour here. */
    fill: PaintRef | null;
    /** Stroke, or null. */
    stroke: StrokeRef | null;
    /** Gaussian blur, standard deviation in local units. */
    blur: number;
    /** End of a progressive blur, or -1 for a uniform one. */
    blurTo: number;
    /** Direction of a progressive blur, radians. */
    blurAngle: number;
    /** Grows the shape before it is blurred. Negative shrinks it. */
    spread: number;
    /** Plus-lighter blending. */
    add: boolean;
    /** Bounds in local units, with stroke and blur: minX, minY, maxX, maxY. */
    bounds: [number, number, number, number];
    /** Offset of an inner shadow. */
    dx: number;
    /** Offset of an inner shadow. */
    dy: number;
    /** Subpaths of a stroked path (open items made from `Prim.Path`), else null. */
    lines: Line[] | null;
    /** Centre, radius, start and sweep of an arc (open items made from `Prim.Arc`), else null. */
    arc: [number, number, number, number, number] | null;
    /**
     * Segments of a tapered stroke, eight numbers each: ax, ay, ra, bx, by, rb, and the lengths
     * along the path at a and b as fractions of the whole. Null for other items.
     */
    taper: number[] | null;
}

function path(d: PathData, evenodd = false): Geom {
    return { t: 'path', d: d.d, evenodd };
}

/**
 * The region of a closed primitive: `type` with its twelve parameters at `s[at]`, which is an
 * instance's aShape0..2 or a union record. Null for a type that has no closed outline.
 */
export function leafGeom(type: number, s: ArrayLike<number>, at: number, poly: ArrayLike<number>): Geom | null {
    const d = new PathData();

    switch (type) {
        case Prim.Rect:
            rectPath(
                d,
                s[at],
                s[at + 1],
                s[at + 2],
                s[at + 3],
                s[at + 4],
                s[at + 5],
                s[at + 6],
                s[at + 7],
                s[at + 8],
                s[at + 11],
            );

            return path(d);
        case Prim.Ellipse:
            ellipsePath(d, s[at], s[at + 1], s[at + 2], s[at + 3], s[at + 11]);

            return path(d);
        case Prim.Sector:
            sectorPath(d, s[at], s[at + 1], s[at + 2], s[at + 3], s[at + 4], s[at + 5], s[at + 6]);

            // a ring is two circles
            return path(d, true);
        case Prim.Heart:
            heartPath(d, s[at], s[at + 1], s[at + 2], s[at + 3], s[at + 11]);

            return path(d);
        case Prim.Star:
            starPath(d, s[at], s[at + 1], s[at + 2], s[at + 3], s[at + 4], s[at + 5], s[at + 6]);

            return path(d);
        case Prim.Triangle:
            roundedPolygon(d, [s[at], s[at + 1], s[at + 2], s[at + 3], s[at + 4], s[at + 5]], s[at + 6]);

            return path(d);
        case Prim.Poly:
            edgesPath(d, poly, Math.round(s[at]), Math.round(s[at + 1]));

            return path(d, true);
        case Prim.Glyph:
            return {
                t: 'glyph',
                cx: s[at],
                cy: s[at + 1],
                hw: s[at + 2],
                hh: s[at + 3],
                rot: s[at + 11],
                cell: [s[at + 4], s[at + 5], s[at + 6], s[at + 7]],
            };
        default:
            return null;
    }
}

/**
 * The region of a `Prim.Union`: `n` records of 4 texels from texel `start`, folded on a stack the
 * way the shader's `closedSD` folds their distances. Op 4 pushes a shape, ops 0 to 3 fold it into
 * the top of the stack, and type 255 pops two operands and combines them.
 */
export function unionGeom(poly: ArrayLike<number>, start: number, n: number): Geom | null {
    const st: Geom[] = [];

    for (let r = 0; r < n; r++) {
        const t = (start + r * 4) * 4;
        const type = Math.round(poly[t]);
        const op = Math.round(poly[t + 1]);

        if (type === 255) {
            const b = st.pop();
            const a = st.pop();

            if (a && b) st.push({ t: 'op', op, a, b });
            else if (a ?? b) st.push((a ?? b) as Geom);
            continue;
        }
        const leaf = leafGeom(type, poly, t + 4, poly);

        if (!leaf) continue;
        if (op === 4 || !st.length) st.push(leaf);
        else st[st.length - 1] = { t: 'op', op, a: st[st.length - 1], b: leaf };
    }

    return st[0] ?? null;
}

function color(f: Float32Array, o: number): PaintRef {
    const a = f[o + 3];

    return a > 0
        ? { r: f[o] / a, g: f[o + 1] / a, b: f[o + 2] / a, a, grad: null }
        : { r: 0, g: 0, b: 0, a: 0, grad: null };
}

function gradient(f: Float32Array, o: number): GradRef | null {
    const kind = Math.round(f[o + 32]);

    if (kind === GradKind.None) return null;

    return {
        kind,
        row: Math.round(f[o + 33]),
        extend: Math.round(f[o + 34]),
        g: [f[o + 28], f[o + 29], f[o + 30], f[o + 31]],
    };
}

function boundsOf(f: Float32Array, o: number): [number, number, number, number] {
    return [f[o], f[o + 1], f[o + 2], f[o + 3]];
}

function grow(b: [number, number, number, number], f: Float32Array, o: number): void {
    b[0] = Math.min(b[0], f[o]);
    b[1] = Math.min(b[1], f[o + 1]);
    b[2] = Math.max(b[2], f[o + 2]);
    b[3] = Math.max(b[3], f[o + 3]);
}

/** The stroke of the record at `o`, with `join` for the corners. */
function strokeOf(f: Float32Array, o: number, flags: number, join: number, miterLimit: number): StrokeRef {
    const paint = color(f, o + 24);

    if (flags & Flag.GradStroke) paint.grad = gradient(f, o);
    const dashed = (flags & Flag.Dash) !== 0 && f[o + 36] + f[o + 37] > 0;

    return {
        paint,
        width: f[o + 18],
        align: 0,
        cap0: (flags >> CAP0_SHIFT) & 3,
        cap1: (flags >> CAP1_SHIFT) & 3,
        join,
        miterLimit,
        dash: dashed ? [f[o + 36], f[o + 37]] : null,
        dashOffset: dashed ? f[o + 38] : 0,
    };
}

/**
 * The dashes of a tapered polyline as tapered pieces: `taper` holds eight numbers per segment
 * (both ends with their radii, and where the segment starts and ends as a share of `total`).
 * The pattern runs as in the shader's `dashSD`: dash k covers `k * period - offset` and the dash
 * length after it, cut to the line. `cap` is the cap of the record (0 butt, 1 round, 2 square).
 */
function dashTaper(
    d: PathData,
    taper: readonly number[],
    total: number,
    dash: readonly number[],
    offset: number,
    cap: number,
): void {
    const period = Math.max(dash[0] + dash[1], 1e-5);
    const flat = cap === 1 ? 0 : cap === 2 ? 2 : 1;

    for (let k = Math.floor(offset / period) - 1; ; k++) {
        const s0 = Math.max(k * period - offset, 0);
        const s1 = Math.min(k * period - offset + dash[0], total);

        if (s0 > total) break;
        // a dash of no length shows only as the two round caps of a dot
        if (s1 < s0 || (s1 === s0 && flat !== 0)) continue;
        for (let q = 0; q < taper.length; q += 8) {
            const u0 = taper[q + 6] * total;
            const u1 = taper[q + 7] * total;
            const from = Math.max(s0, u0);
            const to = Math.min(s1, u1);

            if (to < from || u1 <= u0) continue;
            const ta = (from - u0) / (u1 - u0);
            const tb = (to - u0) / (u1 - u0);
            const at = (i: number, t: number) => taper[q + i] + (taper[q + 3 + i] - taper[q + i]) * t;

            // flat where the dash ends, round where it only passes a vertex of the line
            taperPath(
                d,
                at(0, ta),
                at(1, ta),
                at(2, ta),
                at(0, tb),
                at(1, tb),
                at(2, tb),
                from === s0 ? flat : 0,
                to === s1 ? flat : 0,
            );
        }
    }
}

function item(
    kind: number,
    geom: Geom,
    f: Float32Array,
    o: number,
    flags: number,
    fill: PaintRef | null,
    stroke: StrokeRef | null,
): Item {
    return {
        kind,
        geom,
        fill,
        stroke,
        blur: f[o + 19],
        blurTo: flags & Flag.Progressive ? f[o + 41] : -1,
        blurAngle: f[o + 42],
        spread: f[o + 40],
        add: (flags & Flag.Additive) !== 0,
        bounds: boundsOf(f, o),
        dx: 0,
        dy: 0,
        lines: null,
        arc: null,
        taper: null,
    };
}

/** Whether two paints are the same colour and gradient, so their records can share one draw. */
function samePaint(f: Float32Array, a: number, b: number): boolean {
    for (let i = 24; i < 35; i++) if (f[a + i] !== f[b + i]) return false;

    return f[a + 19] === f[b + 19] && f[a + 40] === f[b + 40];
}

/**
 * Decodes `count` instance records of `f` with the path texels `poly` into draw items, in paint
 * order. Runs of records that make one shape come out as one item: the columns of an area, the
 * segments of a tapered polyline and the chunks of a stroked path.
 */
export function decode(f: Float32Array, count: number, poly: Float32Array): Item[] {
    const out: Item[] = [];

    for (let i = 0; i < count; i++) {
        const o = i * STRIDE;
        const type = Math.round(f[o + 16]);
        const flags = Math.round(f[o + 17]);

        if (type === Prim.Arc) {
            const d = new PathData();
            const start = f[o + 7];
            const sweep = f[o + 8];
            const full = Math.abs(sweep) >= Math.PI * 2 - 1e-4;

            d.moveTo(f[o + 4] + f[o + 6] * Math.cos(start), f[o + 5] + f[o + 6] * Math.sin(start));
            d.arc(f[o + 4], f[o + 5], f[o + 6], start, start + sweep, sweep < 0);
            // a full turn has no ends: close it so no cap shows
            if (full) d.closePath();
            const it = item(Kind.Open, path(d), f, o, flags, null, strokeOf(f, o, flags, Join.Round, 10));

            it.arc = [f[o + 4], f[o + 5], f[o + 6], start, sweep];
            out.push(it);
            continue;
        }
        if (type === Prim.Segment) {
            // a tapered polyline: one record per segment, joined round
            const d = new PathData();
            const taper: number[] = [];
            const total = f[o + 13] || 1;
            const first = item(Kind.Taper, path(d), f, o, flags, null, strokeOf(f, o, flags, Join.Round, 10));
            let j = i;

            for (;;) {
                const q = j * STRIDE;
                const fl = Math.round(f[q + 17]);
                const cap0 = (fl >> CAP0_SHIFT) & 3;
                const cap1 = (fl >> CAP1_SHIFT) & 3;
                // butt and square ends are flat; ends that meet a neighbour stay round
                const flatA = fl & Flag.Prev || cap0 === 1 ? 0 : cap0 === 2 ? 2 : 1;
                const flatB = fl & Flag.Next || cap1 === 1 ? 0 : cap1 === 2 ? 2 : 1;
                const len = Math.hypot(f[q + 6] - f[q + 4], f[q + 7] - f[q + 5]);

                taperPath(d, f[q + 4], f[q + 5], f[q + 14], f[q + 6], f[q + 7], f[q + 15], flatA, flatB);
                taper.push(
                    f[q + 4],
                    f[q + 5],
                    f[q + 14],
                    f[q + 6],
                    f[q + 7],
                    f[q + 15],
                    f[q + 12] / total,
                    (f[q + 12] + len) / total,
                );
                grow(first.bounds, f, q);
                const next = q + STRIDE;

                if (
                    j + 1 >= count ||
                    Math.round(f[next + 16]) !== Prim.Segment ||
                    !(Math.round(f[next + 17]) & Flag.Prev) ||
                    !(fl & Flag.Next) ||
                    f[next + 12] <= f[q + 12] ||
                    !samePaint(f, o, next)
                )
                    break;
                j++;
            }
            first.taper = taper;
            if (first.stroke?.dash) {
                // the region is the dashes, each a tapered piece of its own
                const dashes = new PathData();

                dashTaper(dashes, taper, total, first.stroke.dash, first.stroke.dashOffset, first.stroke.cap0);
                first.geom = path(dashes);
            }
            out.push(first);
            i = j;
            continue;
        }
        if (type === Prim.Area) {
            // columns from the left edge to the right edge are one polygon
            const top: number[] = [f[o + 4], f[o + 5]];
            const bottom: number[] = [f[o + 8], f[o + 9]];
            const fill = color(f, o + 20);
            const it = item(Kind.Closed, { t: 'path', d: [], evenodd: false }, f, o, flags, fill, null);
            let j = i;

            fill.grad = gradient(f, o);
            for (;;) {
                const q = j * STRIDE;

                top.push(f[q + 6], f[q + 7]);
                bottom.push(f[q + 10], f[q + 11]);
                grow(it.bounds, f, q);
                if (
                    Math.round(f[q + 17]) & Flag.EdgeRight ||
                    j + 1 >= count ||
                    Math.round(f[q + STRIDE + 16]) !== Prim.Area ||
                    Math.round(f[q + STRIDE + 17]) & Flag.EdgeLeft
                )
                    break;
                j++;
            }
            const d = new PathData();

            d.moveTo(top[0], top[1]);
            for (let k = 2; k < top.length; k += 2) d.lineTo(top[k], top[k + 1]);
            for (let k = bottom.length - 2; k >= 0; k -= 2) d.lineTo(bottom[k], bottom[k + 1]);
            d.closePath();
            it.geom = path(d);
            out.push(it);
            i = j;
            continue;
        }
        if (type === Prim.Path) {
            // the chunks of one stroke carry keys 0, 1, 2: put its subpaths back together
            const headers: number[] = [];
            const it = item(
                Kind.Open,
                { t: 'path', d: [], evenodd: false },
                f,
                o,
                flags,
                null,
                strokeOf(f, o, flags, Math.round(f[o + 8]), f[o + 9]),
            );
            let j = i;

            for (;;) {
                const q = j * STRIDE;
                const win = Math.round(f[q + 4]);
                const own = Math.round(f[q + 5]);

                for (let w = 0; w < own; w++) {
                    const hdr = Math.round(poly[(win + w) * 4]);

                    if (!headers.includes(hdr)) headers.push(hdr);
                }
                grow(it.bounds, f, q);
                if (
                    j + 1 >= count ||
                    Math.round(f[q + STRIDE + 16]) !== Prim.Path ||
                    Math.round(f[q + STRIDE + 7]) !== Math.round(f[q + 7]) + 1
                )
                    break;
                j++;
            }
            const d = new PathData();
            const lines: Line[] = [];

            for (const hdr of headers) {
                const segs = Math.round(poly[hdr * 4]);
                const closed = poly[hdr * 4 + 1] > 0.5;
                const pts: number[] = [];

                for (let k = 0; k < segs; k++) {
                    const e = (hdr + 1 + k) * 4;

                    pts.push(poly[e], poly[e + 1]);
                    if (k === segs - 1 && !closed) pts.push(poly[e + 2], poly[e + 3]);
                }
                if (pts.length < 2) continue;
                d.moveTo(pts[0], pts[1]);
                // a single point still draws its caps
                if (pts.length === 2) d.lineTo(pts[0], pts[1]);
                for (let k = 2; k < pts.length; k += 2) d.lineTo(pts[k], pts[k + 1]);
                if (closed) d.closePath();
                lines.push({ pts, closed, dashScale: poly[hdr * 4 + 3] || 1 });
            }
            it.geom = path(d);
            it.lines = lines;
            if (lines.length) out.push(it);
            i = j;
            continue;
        }
        const geom =
            type === Prim.Union
                ? unionGeom(poly, Math.round(f[o + 4]), Math.round(f[o + 5]))
                : leafGeom(type, f, o + 4, poly);

        if (!geom) continue;
        if (flags & Flag.Inner) {
            const it = item(Kind.Inner, geom, f, o, flags, color(f, o + 20), null);

            it.dx = f[o + 24];
            it.dy = f[o + 25];
            out.push(it);
            continue;
        }
        let fill: PaintRef | null = null;
        let stroke: StrokeRef | null = null;

        if (flags & Flag.Fill) {
            fill = color(f, o + 20);
            if (!(flags & Flag.GradStroke)) fill.grad = gradient(f, o);
        }
        if (flags & Flag.Stroke && f[o + 18] > 0) {
            stroke = strokeOf(f, o, flags, Join.Round, 10);
            stroke.align = f[o + 39];
        }
        if (fill || stroke) out.push(item(Kind.Closed, geom, f, o, flags, fill, stroke));
    }

    return out;
}

import { Extend, GradKind, RAMP_WIDTH, TAU } from '../constants';

/*
 * Gradients for Canvas 2D. The shader samples a baked ramp of 256 colours per gradient, already
 * interpolated in OKLab with its easing. Canvas interpolates colour stops in sRGB, so the ramp is
 * reduced to the fewest stops that reproduce it within a tolerance: a plain sRGB ramp keeps its own
 * stops, an OKLab ramp gets about a dozen. Repeat and reflect do not exist in Canvas, so the
 * stops are tiled over the part of the gradient the shape can reach. No DOM in this file.
 */

/** Stops as flat numbers, five per stop: position, then premultiplied red, green, blue, alpha. */
export type Stops = number[];

/** Decodes an IEEE half float. */
export function fromHalf(h: number): number {
    const sign = h & 0x8000 ? -1 : 1;
    const exp = (h >> 10) & 0x1f;
    const mant = h & 0x3ff;

    if (exp === 0) return sign * 2 ** -14 * (mant / 1024);
    if (exp === 31) return mant ? Number.NaN : sign * Number.POSITIVE_INFINITY;

    return sign * 2 ** (exp - 15) * (1 + mant / 1024);
}

/** Reads row `row` of the gradient atlas (half floats) as 256 premultiplied RGBA samples. */
export function readRamp(data: Uint16Array, row: number): Float32Array {
    const out = new Float32Array(RAMP_WIDTH * 4);
    const base = row * RAMP_WIDTH * 4;

    for (let i = 0; i < out.length; i++) out[i] = fromHalf(data[base + i]);

    return out;
}

/**
 * Reduces a ramp of 256 premultiplied samples to colour stops. Between two stops a straight line
 * stays within `tolerance` of every sample in every channel, so hard edges keep both their sides
 * and smooth ramps need few stops. At most `max` stops.
 */
export function rampStops(ramp: ArrayLike<number>, tolerance: number = 1.5 / 255, max = 64): Stops {
    const n = ramp.length >> 2;
    const keep = new Uint8Array(n);
    const stack: [number, number][] = [[0, n - 1]];
    let kept = 2;

    keep[0] = keep[n - 1] = 1;
    while (stack.length && kept < max) {
        const [i, j] = stack.pop() as [number, number];
        let worst = tolerance;
        let at = -1;

        for (let k = i + 1; k < j; k++) {
            const t = (k - i) / (j - i);

            for (let c = 0; c < 4; c++) {
                const e = Math.abs(ramp[k * 4 + c] - (ramp[i * 4 + c] + (ramp[j * 4 + c] - ramp[i * 4 + c]) * t));

                if (e > worst) {
                    worst = e;
                    at = k;
                }
            }
        }
        if (at < 0) continue;
        keep[at] = 1;
        kept++;
        stack.push([i, at], [at, j]);
    }
    const out: Stops = [];

    for (let k = 0; k < n; k++) {
        if (keep[k]) out.push(k / (n - 1), ramp[k * 4], ramp[k * 4 + 1], ramp[k * 4 + 2], ramp[k * 4 + 3]);
    }

    return out;
}

/** The colour of `stops` at `t` in 0 to 1 (premultiplied), written to `out`. */
export function sampleStops(stops: Stops, t: number, out: number[] = [0, 0, 0, 0]): number[] {
    const n = stops.length / 5;
    let k = 0;

    t = Math.min(1, Math.max(0, t));
    while (k < n - 2 && t > stops[(k + 1) * 5]) k++;
    const a = k * 5;
    const b = a + 5;
    const span = stops[b] - stops[a];
    const s = span > 1e-9 ? Math.min(1, Math.max(0, (t - stops[a]) / span)) : t >= stops[b] ? 1 : 0;

    for (let c = 1; c < 5; c++) out[c - 1] = stops[a + c] + (stops[b + c] - stops[a + c]) * s;

    return out;
}

/** Folds a gradient parameter into 0 to 1 by an extend mode, as the shader's `rampColor` does. */
export function wrap(t: number, extend: number): number {
    if (extend === Extend.Repeat) return t - Math.floor(t);
    if (extend === Extend.Reflect) return 1 - Math.abs((((t % 2) + 2) % 2) - 1);

    return Math.min(1, Math.max(0, t));
}

/** Periods a tiled gradient is unrolled over at most. Past that it holds its last colour. */
const MAX_PERIODS = 48;

/**
 * Unrolls `stops` over the parameter range `t0 .. t1` by an extend mode: the stops of every
 * period in range, mirrored on odd periods for reflect, with a sampled stop at both ends.
 * Positions in the result are parameters, not fractions.
 */
export function unroll(stops: Stops, extend: number, t0: number, t1: number): Stops {
    const out: Stops = [];
    const c = [0, 0, 0, 0];
    const push = (t: number, from: ArrayLike<number>, at: number) => {
        out.push(t, from[at], from[at + 1], from[at + 2], from[at + 3]);
    };
    const n = stops.length / 5;

    if (extend !== Extend.Repeat && extend !== Extend.Reflect) {
        // pad: the ramp, cut to the range
        push(t0, sampleStops(stops, t0, c), 0);
        for (let k = 0; k < n; k++) if (stops[k * 5] > t0 && stops[k * 5] < t1) push(stops[k * 5], stops, k * 5 + 1);
        push(t1, sampleStops(stops, t1, c), 0);

        return out;
    }
    t1 = Math.min(t1, t0 + MAX_PERIODS);
    push(t0, sampleStops(stops, wrap(t0, extend), c), 0);
    for (let p = Math.floor(t0); p < t1; p++) {
        const flip = extend === Extend.Reflect && ((p % 2) + 2) % 2 === 1;

        for (let i = 0; i < n; i++) {
            const k = flip ? n - 1 - i : i;
            const t = p + (flip ? 1 - stops[k * 5] : stops[k * 5]);

            if (t > t0 && t < t1) push(t, stops, k * 5 + 1);
        }
    }
    // a hair short of the end, so the end of a period does not wrap to its start
    const end = t1 - Math.floor(t1) < 1e-9 && t1 > t0 ? t1 - 1e-7 : t1;

    push(t1, sampleStops(stops, wrap(end, extend), c), 0);

    return out;
}

/** A gradient ready for Canvas: which constructor to call, its arguments and its stops. */
export interface GradientSpec {
    /** `linear`, `radial` or `conic`. */
    type: 'linear' | 'radial' | 'conic';
    /**
     * Constructor arguments. Linear: x0, y0, x1, y1. Radial: cx, cy, r0, r1 (both circles share
     * the centre). Conic: start angle, cx, cy.
     */
    geo: number[];
    /** Stops with positions as fractions from 0 to 1, in order. */
    stops: Stops;
}

function fractions(stops: Stops, t0: number, t1: number): Stops {
    const span = Math.max(t1 - t0, 1e-9);

    for (let i = 0; i < stops.length; i += 5) stops[i] = Math.min(1, Math.max(0, (stops[i] - t0) / span));

    return stops;
}

/**
 * Maps a gradient of a record to Canvas. `kind` (a `GradKind`), `extend` and the geometry `g`
 * are as the shader reads them, and `stops` is the reduced ramp. `bounds` is what is painted, in
 * local units: it says how far a tiled gradient has to reach. Returns null for kinds Canvas has
 * no gradient for (path and mesh gradients are drawn another way).
 */
export function gradientSpec(
    kind: number,
    extend: number,
    g: ArrayLike<number>,
    stops: Stops,
    bounds: ArrayLike<number>,
): GradientSpec | null {
    const tiled = extend === Extend.Repeat || extend === Extend.Reflect;
    const corners = [bounds[0], bounds[1], bounds[2], bounds[1], bounds[2], bounds[3], bounds[0], bounds[3]];

    if (kind === GradKind.Linear) {
        const dx = g[2] - g[0];
        const dy = g[3] - g[1];

        if (!tiled) return { type: 'linear', geo: [g[0], g[1], g[2], g[3]], stops: [...stops] };
        const len2 = Math.max(dx * dx + dy * dy, 1e-12);
        let t0 = Infinity;
        let t1 = -Infinity;

        for (let i = 0; i < 8; i += 2) {
            const t = ((corners[i] - g[0]) * dx + (corners[i + 1] - g[1]) * dy) / len2;

            t0 = Math.min(t0, t);
            t1 = Math.max(t1, t);
        }
        t0 = Math.floor(t0);
        t1 = Math.min(Math.max(Math.ceil(t1), t0 + 1), t0 + MAX_PERIODS);

        return {
            type: 'linear',
            geo: [g[0] + dx * t0, g[1] + dy * t0, g[0] + dx * t1, g[1] + dy * t1],
            stops: fractions(unroll(stops, extend, t0, t1), t0, t1),
        };
    }
    if (kind === GradKind.Radial) {
        const inner = Math.max(0, g[3]);
        const outer = Math.max(g[2], inner + 1e-6);

        if (!tiled) return { type: 'radial', geo: [g[0], g[1], inner, outer], stops: [...stops] };
        let far = 0;

        for (let i = 0; i < 8; i += 2) far = Math.max(far, Math.hypot(corners[i] - g[0], corners[i + 1] - g[1]));
        const span = outer - inner;
        const t0 = -inner / span;
        const t1 = Math.min(Math.max((far - inner) / span, t0 + 1e-3), t0 + MAX_PERIODS);

        return {
            type: 'radial',
            geo: [g[0], g[1], 0, inner + t1 * span],
            stops: fractions(unroll(stops, extend, t0, t1), t0, t1),
        };
    }
    if (kind === GradKind.Conic) {
        const sweep = g[3];
        const as = Math.max(Math.abs(sweep), 1e-9);
        const turns = TAU / as;
        let list: Stops;

        if (!tiled && as < TAU - 1e-4) {
            // the ramp over the sweep, then its last colour up to the middle of the rest, then its first
            const mid = (as + TAU) / 2 / as;

            list = unroll(stops, Extend.Pad, 0, 1);
            list.push(mid, ...list.slice(-4), mid, ...list.slice(1, 5), turns, ...list.slice(1, 5));
        } else list = unroll(stops, tiled ? extend : Extend.Pad, 0, Math.min(turns, MAX_PERIODS));
        fractions(list, 0, turns);
        if (sweep < 0) {
            // Canvas turns clockwise only: mirror the stops
            const rev: Stops = [];

            for (let i = list.length - 5; i >= 0; i -= 5) rev.push(1 - list[i], ...list.slice(i + 1, i + 5));
            list = rev;
        }

        return { type: 'conic', geo: [g[2], g[0], g[1]], stops: list };
    }

    return null;
}

/** CSS colour of a premultiplied colour multiplied by a straight `mul` (red, green, blue, alpha). */
export function cssColor(r: number, g: number, b: number, a: number, mul: ArrayLike<number>): string {
    const inv = a > 1e-6 ? 255 / a : 0;
    const ch = (v: number, m: number) => Math.round(Math.min(255, Math.max(0, v * inv * m)));

    return `rgba(${ch(r, mul[0])},${ch(g, mul[1])},${ch(b, mul[2])},${Math.min(1, Math.max(0, a * mul[3])).toFixed(4)})`;
}

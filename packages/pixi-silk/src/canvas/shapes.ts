import { TAU } from '../constants';

/*
 * Outlines of the closed primitives as Canvas path commands. Each builder takes the parameters the
 * packer wrote for the shader (an instance's aShape0..2, or a union record) and traces the zero
 * level of that primitive's distance field: same corners, same rounding, same start point for
 * dashes. Nothing here touches the DOM, so the tests run it in node against the CPU distance
 * functions.
 */

/** The subset of `Path2D` and `CanvasRenderingContext2D` the builders call. */
export interface PathSink {
    /** Starts a subpath at (x, y). */
    moveTo(x: number, y: number): void;
    /** Straight line to (x, y). */
    lineTo(x: number, y: number): void;
    /** Cubic Bezier through two control points to (x, y). */
    bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void;
    /** Circular arc around (cx, cy), radians, clockwise on screen unless `ccw`. */
    arc(cx: number, cy: number, r: number, a0: number, a1: number, ccw?: boolean): void;
    /** Elliptical arc around (cx, cy) with its axes turned by `rot`. */
    ellipse(cx: number, cy: number, rx: number, ry: number, rot: number, a0: number, a1: number, ccw?: boolean): void;
    /** Closes the current subpath. */
    closePath(): void;
}

/** Command ids of a {@link PathData} array. Each is followed by its arguments. */
export const Cmd = {
    /** x, y */
    Move: 0,
    /** x, y */
    Line: 1,
    /** c1x, c1y, c2x, c2y, x, y */
    Cubic: 2,
    /** cx, cy, r, a0, a1, ccw (0 or 1) */
    Arc: 3,
    /** cx, cy, rx, ry, rot, a0, a1, ccw (0 or 1) */
    Ellipse: 4,
    /** no arguments */
    Close: 5,
} as const;

/** Arguments after each command id. */
const ARITY = [2, 2, 6, 6, 8, 0];

/**
 * A path recorded as numbers: a command id from {@link Cmd}, then its arguments. It is what the
 * decoder keeps per record, so a path costs one array, and `Path2D` objects are made from it only
 * in a browser.
 */
export class PathData implements PathSink {
    /** The commands, flat. */
    readonly d: number[] = [];

    /** Starts a subpath at (x, y). */
    moveTo(x: number, y: number): void {
        this.d.push(Cmd.Move, x, y);
    }

    /** Straight line to (x, y). */
    lineTo(x: number, y: number): void {
        this.d.push(Cmd.Line, x, y);
    }

    /** Cubic Bezier through two control points to (x, y). */
    bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void {
        this.d.push(Cmd.Cubic, c1x, c1y, c2x, c2y, x, y);
    }

    /** Circular arc around (cx, cy), radians. */
    arc(cx: number, cy: number, r: number, a0: number, a1: number, ccw = false): void {
        this.d.push(Cmd.Arc, cx, cy, r, a0, a1, ccw ? 1 : 0);
    }

    /** Elliptical arc around (cx, cy) with its axes turned by `rot`. */
    ellipse(cx: number, cy: number, rx: number, ry: number, rot: number, a0: number, a1: number, ccw = false): void {
        this.d.push(Cmd.Ellipse, cx, cy, rx, ry, rot, a0, a1, ccw ? 1 : 0);
    }

    /** Closes the current subpath. */
    closePath(): void {
        this.d.push(Cmd.Close);
    }

    /** True when nothing was recorded. */
    get empty(): boolean {
        return this.d.length === 0;
    }
}

/** Plays recorded commands into `sink`: a `Path2D`, a context or another {@link PathData}. */
export function replay(d: readonly number[], sink: PathSink): void {
    for (let i = 0; i < d.length; ) {
        const c = d[i];

        switch (c) {
            case Cmd.Move:
                sink.moveTo(d[i + 1], d[i + 2]);
                break;
            case Cmd.Line:
                sink.lineTo(d[i + 1], d[i + 2]);
                break;
            case Cmd.Cubic:
                sink.bezierCurveTo(d[i + 1], d[i + 2], d[i + 3], d[i + 4], d[i + 5], d[i + 6]);
                break;
            case Cmd.Arc:
                sink.arc(d[i + 1], d[i + 2], d[i + 3], d[i + 4], d[i + 5], d[i + 6] === 1);
                break;
            case Cmd.Ellipse:
                sink.ellipse(d[i + 1], d[i + 2], d[i + 3], d[i + 4], d[i + 5], d[i + 6], d[i + 7], d[i + 8] === 1);
                break;
            default:
                sink.closePath();
        }
        i += 1 + ARITY[c];
    }
}

/**
 * Points along recorded commands, for tests and bounds: every end point, and `steps` samples of
 * each curve and arc.
 */
export function samplePath(d: readonly number[], steps = 8): number[] {
    const out: number[] = [];
    let x = 0;
    let y = 0;

    for (let i = 0; i < d.length; ) {
        const c = d[i];

        if (c === Cmd.Move || c === Cmd.Line) {
            x = d[i + 1];
            y = d[i + 2];
            out.push(x, y);
        } else if (c === Cmd.Cubic) {
            for (let k = 1; k <= steps; k++) {
                const t = k / steps;
                const u = 1 - t;
                const a = u * u * u;
                const b = 3 * u * u * t;
                const e = 3 * u * t * t;
                const f = t * t * t;

                out.push(
                    a * x + b * d[i + 1] + e * d[i + 3] + f * d[i + 5],
                    a * y + b * d[i + 2] + e * d[i + 4] + f * d[i + 6],
                );
            }
            x = d[i + 5];
            y = d[i + 6];
        } else if (c === Cmd.Arc || c === Cmd.Ellipse) {
            const ell = c === Cmd.Ellipse;
            const rx = d[i + 3];
            const ry = ell ? d[i + 4] : rx;
            const rot = ell ? d[i + 5] : 0;
            const a0 = d[i + (ell ? 6 : 4)];
            const a1 = d[i + (ell ? 7 : 5)];
            const ccw = d[i + (ell ? 8 : 6)] === 1;
            let sweep = a1 - a0;

            // as Canvas: a sweep the other way round goes the long way
            if (!ccw && sweep < 0) sweep = (sweep % TAU) + TAU;
            if (ccw && sweep > 0) sweep = (sweep % TAU) - TAU;
            sweep = Math.max(-TAU, Math.min(TAU, sweep));
            const cr = Math.cos(rot);
            const sr = Math.sin(rot);

            for (let k = 0; k <= steps; k++) {
                const a = a0 + (sweep * k) / steps;
                const px = rx * Math.cos(a);
                const py = ry * Math.sin(a);

                x = d[i + 1] + cr * px - sr * py;
                y = d[i + 2] + sr * px + cr * py;
                out.push(x, y);
            }
        }
        i += 1 + ARITY[c];
    }

    return out;
}

/** Segments per squircle corner. Each is a cubic fitted to the superellipse. */
const SQUIRCLE_PIECES = 6;

/**
 * A corner of a rounded rect: a quarter circle, or for `n` above 2 a quarter superellipse
 * `|x|^n + |y|^n = r^n`, the curve `sdRoundBox` draws. It runs from angle `a0` to `a0 + PI / 2`
 * around the corner centre (`ox`, `oy`), in the rect's own axes, then turned by `rot` about (`cx`, `cy`).
 */
function corner(
    sink: PathSink,
    cx: number,
    cy: number,
    cr: number,
    sr: number,
    ox: number,
    oy: number,
    r: number,
    n: number,
    a0: number,
    rot: number,
): void {
    if (r <= 0) return;
    if (n <= 2.001) {
        sink.arc(cx + cr * ox - sr * oy, cy + sr * ox + cr * oy, r, a0 + rot, a0 + rot + Math.PI / 2);

        return;
    }
    // quarter superellipse in its first quadrant, then turned to the corner's quadrant
    const e = 2 / n;
    const qc = Math.cos(a0);
    const qs = Math.sin(a0);
    const at = (t: number): [number, number, number, number] => {
        const c = Math.cos(t);
        const s = Math.sin(t);
        const x = r * c ** e;
        const y = r * s ** e;
        // tangent: the derivative, which keeps a finite direction at both ends
        let tx = -(c ** (e - 1)) * s;
        let ty = s ** (e - 1) * c;

        if (t <= 0) {
            tx = 0;
            ty = 1;
        } else if (t >= Math.PI / 2) {
            tx = -1;
            ty = 0;
        }
        const len = Math.hypot(tx, ty) || 1;

        return [x, y, tx / len, ty / len];
    };
    const place = (x: number, y: number): [number, number] => {
        const lx = ox + qc * x - qs * y;
        const ly = oy + qs * x + qc * y;

        return [cx + cr * lx - sr * ly, cy + sr * lx + cr * ly];
    };
    const dir = (x: number, y: number): [number, number] => {
        const lx = qc * x - qs * y;
        const ly = qs * x + qc * y;

        return [cr * lx - sr * ly, sr * lx + cr * ly];
    };
    let prev = at(0);

    for (let k = 1; k <= SQUIRCLE_PIECES; k++) {
        // even steps in the angle of the point, not of the parameter: the curve turns fastest in the middle
        const phi = (k / SQUIRCLE_PIECES) * (Math.PI / 2);
        const t = k === SQUIRCLE_PIECES ? Math.PI / 2 : Math.atan(Math.tan(phi) ** (n / 2));
        const next = at(t);
        const chord = Math.hypot(next[0] - prev[0], next[1] - prev[1]);
        // handle length of the circular arc with the same chord and the same turn
        const turn = Math.acos(Math.max(-1, Math.min(1, prev[2] * next[2] + prev[3] * next[3])));
        const h = turn > 1e-6 ? (chord * (4 / 3) * Math.tan(turn / 4)) / (2 * Math.sin(turn / 2)) : chord / 3;
        const [d0x, d0y] = dir(prev[2], prev[3]);
        const [d1x, d1y] = dir(next[2], next[3]);
        const [p0x, p0y] = place(prev[0], prev[1]);
        const [p1x, p1y] = place(next[0], next[1]);

        sink.bezierCurveTo(p0x + d0x * h, p0y + d0y * h, p1x - d1x * h, p1y - d1y * h, p1x, p1y);
        prev = next;
    }
}

/**
 * Rounded rect of `Prim.Rect`: centre, half size, radii in the packer's order
 * (bottom right, top right, bottom left, top left), the squircle exponent and the rotation.
 */
export function rectPath(
    sink: PathSink,
    cx: number,
    cy: number,
    hw: number,
    hh: number,
    br: number,
    tr: number,
    bl: number,
    tl: number,
    n: number,
    rot: number,
): void {
    const lim = Math.min(hw, hh);
    const cr = Math.cos(rot);
    const sr = Math.sin(rot);
    const pt = (x: number, y: number): [number, number] => [cx + cr * x - sr * y, cy + sr * x + cr * y];

    br = Math.min(br, lim);
    tr = Math.min(tr, lim);
    bl = Math.min(bl, lim);
    tl = Math.min(tl, lim);
    // clockwise from the end of the top-left corner
    sink.moveTo(...pt(-hw + tl, -hh));
    sink.lineTo(...pt(hw - tr, -hh));
    corner(sink, cx, cy, cr, sr, hw - tr, -hh + tr, tr, n, -Math.PI / 2, rot);
    sink.lineTo(...pt(hw, hh - br));
    corner(sink, cx, cy, cr, sr, hw - br, hh - br, br, n, 0, rot);
    sink.lineTo(...pt(-hw + bl, hh));
    corner(sink, cx, cy, cr, sr, -hw + bl, hh - bl, bl, n, Math.PI / 2, rot);
    sink.lineTo(...pt(-hw, -hh + tl));
    corner(sink, cx, cy, cr, sr, -hw + tl, -hh + tl, tl, n, Math.PI, rot);
    sink.closePath();
}

/** Ellipse of `Prim.Ellipse`. It starts at 12 o'clock and runs clockwise, where the shader starts its dashes. */
export function ellipsePath(sink: PathSink, cx: number, cy: number, rx: number, ry: number, rot: number): void {
    if (rx === ry) {
        sink.moveTo(cx + rx * Math.sin(rot), cy - rx * Math.cos(rot));
        sink.arc(cx, cy, rx, rot - Math.PI / 2, rot + Math.PI * 1.5);
    } else {
        sink.moveTo(cx + ry * Math.sin(rot), cy - ry * Math.cos(rot));
        sink.ellipse(cx, cy, rx, ry, rot, -Math.PI / 2, Math.PI * 1.5);
    }
    sink.closePath();
}

/**
 * Annular sector of `Prim.Sector`: outer radius `r1`, inner radius `r0` (0 for a pie slice), from
 * `start` over `sweep`, every convex corner rounded by `rc`. A sweep of one turn is a ring (two
 * circles, to be filled even-odd) or a disc.
 */
export function sectorPath(
    sink: PathSink,
    cx: number,
    cy: number,
    r1: number,
    start: number,
    sweep: number,
    r0: number,
    rc: number,
): void {
    const h = Math.min(Math.abs(sweep) / 2, Math.PI);

    if (h >= Math.PI - 1e-4) {
        sink.moveTo(cx + r1, cy);
        sink.arc(cx, cy, r1, 0, TAU);
        sink.closePath();
        if (r0 > 0) {
            sink.moveTo(cx + r0, cy);
            sink.arc(cx, cy, r0, 0, TAU, true);
            sink.closePath();
        }

        return;
    }
    const s = sweep < 0 ? -1 : 1;
    const ccw = s < 0;
    const a = start;
    const b = start + sweep;
    const sinH = Math.sin(h);

    // a corner circle has to fit between the two straight sides
    rc = Math.max(0, Math.min(rc, (r1 - r0) / 2, (r1 * sinH) / (1 + sinH)));
    const polar = (r: number, ang: number): [number, number] => [cx + r * Math.cos(ang), cy + r * Math.sin(ang)];

    if (rc <= 1e-9) {
        sink.moveTo(...polar(r1, a));
        sink.arc(cx, cy, r1, a, b, ccw);
        if (r0 > 0) {
            sink.lineTo(...polar(r0, b));
            sink.arc(cx, cy, r0, b, a, !ccw);
        } else sink.lineTo(cx, cy);
        sink.closePath();

        return;
    }
    // outer corners: circles of radius rc inside the outer arc, touching it and a straight side
    const dOut = Math.asin(Math.min(1, rc / (r1 - rc)));
    const lenOut = (r1 - rc) * Math.cos(dOut);
    const quarter = (s * Math.PI) / 2;

    sink.moveTo(...polar(lenOut, a));
    sink.arc(...polar(r1 - rc, a + s * dOut), rc, a - quarter, a + s * dOut, ccw);
    sink.arc(cx, cy, r1, a + s * dOut, b - s * dOut, ccw);
    sink.arc(...polar(r1 - rc, b - s * dOut), rc, b - s * dOut, b + quarter, ccw);
    if (r0 > 0) {
        const dIn = Math.asin(Math.min(1, rc / (r0 + rc)));

        sink.arc(...polar(r0 + rc, b - s * dIn), rc, b + quarter, b - s * dIn + Math.PI, ccw);
        sink.arc(cx, cy, r0, b - s * dIn, a + s * dIn, !ccw);
        sink.arc(...polar(r0 + rc, a + s * dIn), rc, a + s * dIn + Math.PI, a - quarter, ccw);
    } else if (h < Math.PI / 2 - 1e-6) {
        // the apex of a slice narrower than a half turn is convex: round it too
        sink.arc(...polar(rc / sinH, a + sweep / 2), rc, b + quarter, a - quarter + s * TAU, ccw);
    } else sink.lineTo(cx, cy);
    sink.closePath();
}

/** Radius of the two lobes of the unit heart. */
const HEART_R = Math.SQRT2 / 4;

/**
 * Heart of `Prim.Heart`: the unit heart scaled by `k`, grown by `round` (in unit-heart units) and
 * turned by `rot`. The unit heart has its tip at (0, 0), lobes of radius sqrt(2) / 4 centred on
 * (+-0.25, 0.75), y up, and sits 0.552 below the centre.
 */
export function heartPath(sink: PathSink, cx: number, cy: number, k: number, round: number, rot: number): void {
    const cr = Math.cos(rot);
    const sr = Math.sin(rot);
    // unit heart (y up) to local units (y down)
    const pt = (hx: number, hy: number): [number, number] => {
        const x = k * hx;
        const y = k * (0.552 - hy);

        return [cx + cr * x - sr * y, cy + sr * x + cr * y];
    };
    const R = HEART_R + round;
    // where the two grown lobes meet above the notch
    const notch = Math.atan2(Math.sqrt(Math.max(R * R - 0.0625, 0)), -0.25);
    const q = Math.PI / 4;
    const o = round * Math.SQRT1_2;

    // counter-clockwise in the heart's own axes, which is `ccw` on screen after the y flip
    sink.moveTo(...pt(o, -o));
    sink.lineTo(...pt(0.5 + o, 0.5 - o));
    sink.arc(...pt(0.25, 0.75), k * R, q + rot, -notch + rot, true);
    sink.arc(...pt(-0.25, 0.75), k * R, -(Math.PI - notch) + rot, -5 * q + rot, true);
    if (round > 0) {
        sink.lineTo(...pt(-o, -o));
        sink.arc(...pt(0, 0), k * round, -5 * q + rot, -7 * q + rot, true);
    }
    sink.closePath();
}

/**
 * A closed polygon grown by `r`: convex corners become arcs of radius `r`, concave corners stay
 * sharp where the moved edges meet. This is the outline of `sdf(polygon) - r`, which is how the
 * shader rounds stars and triangles.
 */
export function roundedPolygon(sink: PathSink, pts: readonly number[], r: number): void {
    const n = pts.length >> 1;

    if (n < 3) return;
    if (r <= 1e-9) {
        sink.moveTo(pts[0], pts[1]);
        for (let i = 1; i < n; i++) sink.lineTo(pts[i * 2], pts[i * 2 + 1]);
        sink.closePath();

        return;
    }
    let area = 0;

    for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;

        area += pts[i * 2] * pts[j * 2 + 1] - pts[j * 2] * pts[i * 2 + 1];
    }
    // positive area is clockwise on screen (y down)
    const sg = area > 0 ? 1 : -1;
    const normal = (i: number): [number, number] => {
        const j = (i + 1) % n;
        const tx = pts[j * 2] - pts[i * 2];
        const ty = pts[j * 2 + 1] - pts[i * 2 + 1];
        const len = Math.hypot(tx, ty) || 1;

        return [(sg * ty) / len, (-sg * tx) / len];
    };
    let first = true;

    for (let i = 0; i < n; i++) {
        const [ax, ay] = normal((i - 1 + n) % n);
        const [bx, by] = normal(i);
        const x = pts[i * 2];
        const y = pts[i * 2 + 1];
        const convex = sg * (ax * by - ay * bx) > 1e-9;

        if (convex) {
            const a0 = Math.atan2(ay, ax);
            const a1 = Math.atan2(by, bx);

            if (first) sink.moveTo(x + ax * r, y + ay * r);
            else sink.lineTo(x + ax * r, y + ay * r);
            sink.arc(x, y, r, a0, a1, sg < 0);
        } else {
            // concave: the two moved edges cross on the bisector
            const k = r / Math.max(1 + ax * bx + ay * by, 1e-6);
            const px = x + (ax + bx) * k;
            const py = y + (ay + by) * k;

            if (first) sink.moveTo(px, py);
            else sink.lineTo(px, py);
        }
        first = false;
    }
    sink.closePath();
}

/**
 * Star or regular polygon of `Prim.Star`: `n` tips at radius `r`, edge angle `en`, turned by
 * `rot`, corners rounded by `rc`. The first tip points up.
 */
export function starPath(
    sink: PathSink,
    cx: number,
    cy: number,
    r: number,
    rot: number,
    n: number,
    en: number,
    rc: number,
): void {
    const an = Math.PI / n;
    const ro = r - rc;
    // inner radius of the star the shader builds from the edge angle
    const ri = ro * (Math.cos(an) - Math.sin(an) / Math.tan(en));
    const regular = Math.abs(ri - ro * Math.cos(an)) < 1e-6 * ro;
    const pts: number[] = [];

    for (let i = 0; i < n; i++) {
        const a = rot + i * 2 * an;

        pts.push(cx + ro * Math.sin(a), cy - ro * Math.cos(a));
        if (!regular) pts.push(cx + ri * Math.sin(a + an), cy - ri * Math.cos(a + an));
    }
    roundedPolygon(sink, pts, rc);
}

/**
 * Closed loops from path edges: texels `start .. start + n` of the path texture, one edge
 * (ax, ay, bx, by) each. A new loop starts where an edge does not begin at the end of the last.
 */
export function edgesPath(sink: PathSink, poly: ArrayLike<number>, start: number, n: number): void {
    let open = false;
    let lx = Number.NaN;
    let ly = Number.NaN;

    for (let i = start; i < start + n; i++) {
        const ax = poly[i * 4];
        const ay = poly[i * 4 + 1];

        if (ax !== lx || ay !== ly) {
            if (open) sink.closePath();
            sink.moveTo(ax, ay);
            open = true;
        }
        lx = poly[i * 4 + 2];
        ly = poly[i * 4 + 3];
        sink.lineTo(lx, ly);
    }
    if (open) sink.closePath();
}

/**
 * Outline of a tapered segment: the hull of a circle of radius `ra` at a and one of radius `rb`
 * at b. `flatA` and `flatB` cut that end flat instead (0 keeps it round, 1 is a butt cap, 2 a
 * square cap, which reaches one radius past the point). Always clockwise, so several of them
 * filled non-zero in one path paint their overlaps once.
 */
export function taperPath(
    sink: PathSink,
    ax: number,
    ay: number,
    ra: number,
    bx: number,
    by: number,
    rb: number,
    flatA: number,
    flatB: number,
): void {
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);

    if (len < 1e-9 || Math.abs(ra - rb) >= len) {
        // one circle holds the other
        const big = ra >= rb;

        sink.moveTo((big ? ax : bx) + Math.max(ra, rb), big ? ay : by);
        sink.arc(big ? ax : bx, big ? ay : by, Math.max(ra, rb), 0, TAU);
        sink.closePath();

        return;
    }
    const base = Math.atan2(dy, dx);
    const ux = dx / len;
    const uy = dy / len;
    // the tangent lines lean by this much when the radii differ
    const lean = Math.asin((ra - rb) / len);
    const up = base - Math.PI / 2 + lean;
    const down = base + Math.PI / 2 - lean;
    const on = (x: number, y: number, r: number, a: number): [number, number] => [
        x + r * Math.cos(a),
        y + r * Math.sin(a),
    ];

    if (flatA) {
        const e = flatA === 2 ? ra : 0;

        sink.moveTo(ax - ux * e + uy * ra, ay - uy * e - ux * ra);
    } else sink.moveTo(...on(ax, ay, ra, up));
    if (flatB) {
        const e = flatB === 2 ? rb : 0;

        sink.lineTo(bx + ux * e + uy * rb, by + uy * e - ux * rb);
        sink.lineTo(bx + ux * e - uy * rb, by + uy * e + ux * rb);
    } else {
        sink.lineTo(...on(bx, by, rb, up));
        sink.arc(bx, by, rb, up, down);
    }
    if (flatA) {
        const e = flatA === 2 ? ra : 0;

        sink.lineTo(ax - ux * e - uy * ra, ay - uy * e + ux * ra);
    } else {
        sink.lineTo(...on(ax, ay, ra, down));
        sink.arc(ax, ay, ra, down, up + TAU);
    }
    sink.closePath();
}

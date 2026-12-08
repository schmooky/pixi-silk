import type { Renderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { enableCanvas, isCanvas, isCanvasEnabled } from '../src/canvas';
import { decode, type Geom, type Item, Kind } from '../src/canvas/decode';
import { gradientSpec, rampStops, sampleStops, wrap } from '../src/canvas/ramp';
import { Cmd, PathData, replay, samplePath } from '../src/canvas/shapes';
import { Extend, GradKind } from '../src/constants';
import { linear } from '../src/gradient';
import { SilkGraphics } from '../src/SilkGraphics';
import { routePipe, silkCanvas } from '../src/shader-slot';

type Source = { f: Float32Array; count: number; poly: Float32Array };

const items = (g: SilkGraphics): Item[] => {
    const s = (g as unknown as { _batchSource: Source })._batchSource;

    return decode(s.f, s.count, s.poly);
};
const pathOf = (geom: Geom): number[] => {
    if (geom.t !== 'path') throw new Error(`expected a path, got ${geom.t}`);

    return geom.d;
};

/** Even-odd point in polygon. */
function inside(poly: number[], x: number, y: number): boolean {
    let hit = false;

    for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
        const xi = poly[i];
        const yi = poly[i + 1];
        const xj = poly[j];
        const yj = poly[j + 1];

        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
    }

    return hit;
}

/** Distance from a point to the outline of a polygon. */
function toOutline(poly: number[], x: number, y: number): number {
    let best = Infinity;

    for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
        const ax = poly[j];
        const ay = poly[j + 1];
        const dx = poly[i] - ax;
        const dy = poly[i + 1] - ay;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));

        best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
    }

    return best;
}

/**
 * Compares the path the Canvas renderer fills with the CPU hit test, which follows the shader's
 * distance field: every grid point further than `slack` from the outline must agree.
 */
function expectSameRegion(g: SilkGraphics, slack = 0.6): void {
    const list = items(g);

    expect(list).toHaveLength(1);
    expect(list[0].kind).toBe(Kind.Closed);
    const poly = samplePath(pathOf(list[0].geom), 24);
    const b = list[0].bounds;
    let checked = 0;

    for (let y = b[1] - 3; y <= b[3] + 3; y += 1.7) {
        for (let x = b[0] - 3; x <= b[2] + 3; x += 1.7) {
            if (toOutline(poly, x, y) < slack) continue;
            checked++;
            if (inside(poly, x, y) !== g.containsPoint({ x, y })) {
                throw new Error(`the path and the hit test disagree at (${x.toFixed(1)}, ${y.toFixed(1)})`);
            }
        }
    }
    expect(checked).toBeGreaterThan(200);
}

describe('canvas: paths of the closed shapes', () => {
    const shapes: [string, (g: SilkGraphics) => SilkGraphics][] = [
        ['rect', (g) => g.rect(10, 20, 120, 70)],
        ['round rect', (g) => g.roundRect(10, 20, 120, 70, 18)],
        ['pill', (g) => g.pill(10, 20, 140, 50)],
        ['circle', (g) => g.circle(80, 80, 55)],
        ['ellipse', (g) => g.ellipse(100, 70, 90, 40)],
        ['pie slice', (g) => g.sector(90, 90, 70, -0.6, 2.2)],
        ['donut segment', (g) => g.sector(90, 90, 70, 0.3, 4.6, 34)],
        ['rounded donut segment', (g) => g.sector(90, 90, 70, 0.3, 4.6, 34, 8)],
        ['heart', (g) => g.heart(90, 90, 120, 0.2)],
        ['star', (g) => g.star(90, 90, 5, 70, 32)],
        ['rounded star', (g) => g.star(90, 90, 6, 70, 40, 0.3, 6)],
        ['hexagon', (g) => g.regularPoly(90, 90, 60, 6, 0.2)],
        ['rounded triangle', (g) => g.triangle(20, 150, 160, 150, 90, 30, 12)],
        ['polygon', (g) => g.poly([20, 20, 160, 40, 140, 130, 70, 150, 10, 90])],
    ];

    for (const [name, draw] of shapes) {
        it(`${name} covers what the distance field covers`, () => {
            expectSameRegion(draw(new SilkGraphics()).fill(0xffffff));
        });
    }

    it('keeps the transform of the drawing in the path', () => {
        const g = new SilkGraphics();

        g.translateTransform(100, 80).rotateTransform(0.5).scaleTransform(1.4);
        expectSameRegion(g.roundRect(-40, -25, 80, 50, 12).fill(0xffffff));
    });

    it('gives every corner of a round rect its own radius', () => {
        const g = new SilkGraphics();

        // top left, top right, bottom right, bottom left
        g.roundRect(10, 20, 120, 90, [30, 6, 40, 0]).fill(0xffffff);
        const d = pathOf(items(g)[0].geom);
        const arcs: number[][] = [];

        for (let i = 0; i < d.length; i++) {
            if (d[i] === Cmd.Arc && (i === 0 || d[i - 3] === Cmd.Line || d[i - 3] === Cmd.Move))
                arcs.push(d.slice(i + 1, i + 4));
        }
        // centre x, centre y, radius, clockwise from the top right corner. The sharp corner has no arc.
        expect(arcs).toEqual([
            [124, 26, 6],
            [90, 70, 40],
            [40, 50, 30],
        ]);
    });

    // the hit test treats a squircle as a round rect, so these follow the shader's superellipse
    for (const [name, smoothing] of [
        ['squircle', 1],
        ['half smoothed squircle', 0.6],
    ] as const) {
        it(`${name} corners lie on the superellipse of the shader`, () => {
            const g = new SilkGraphics();

            g.roundRect(10, 20, 140, 120, 44, smoothing).fill(0xffffff);
            const f = (g as unknown as { _batchSource: Source })._batchSource.f;
            const [cx, cy, hw, hh, rad] = Array.from(f.subarray(4, 9));
            const n = f[12];
            const outline = samplePath(pathOf(items(g)[0].geom), 24);
            let worst = 0;

            expect(n).toBeGreaterThan(2);
            for (let i = 0; i < outline.length; i += 2) {
                // as sdRoundBox: the corner frame, in units of the radius
                const mx = Math.max(Math.abs(outline[i] - cx) - hw + rad, 0) / rad;
                const my = Math.max(Math.abs(outline[i + 1] - cy) - hh + rad, 0) / rad;

                worst = Math.max(worst, Math.abs((mx ** n + my ** n) ** (1 / n) - 1) * rad);
            }
            expect(worst).toBeLessThan(0.25);
        });
    }

    it('builds a path with a hole even-odd', () => {
        const g = new SilkGraphics();

        g.svgPath('M 20 20 H 120 V 110 H 20 Z M 44 42 H 96 V 88 H 44 Z').fill(0xffffff);
        const [item] = items(g);

        expect(item.geom).toMatchObject({ t: 'path', evenodd: true });
        expect(
            pathOf(item.geom).filter((v, i, d) => v === Cmd.Move && (i === 0 || d[i - 1] === Cmd.Close)),
        ).toHaveLength(2);
    });
});

describe('canvas: decoding instance records', () => {
    it('reads the paint, the stroke and the dash of a record', () => {
        const g = new SilkGraphics();

        g.roundRect(0, 0, 100, 60, 12)
            .fill({ color: 0xff0000, alpha: 0.5 })
            .stroke({ width: 6, color: 0x00ff00, alignment: 'inside' });
        g.circle(50, 50, 30).stroke({ width: 4, color: 0x0000ff, dash: [8, 4], dashOffset: 3, dashFit: false });
        const [card, ring] = items(g);

        // a fill and a stroke of one shape share a record
        expect(card.fill).toMatchObject({ r: 1, g: 0, b: 0, grad: null });
        expect(card.fill?.a).toBeCloseTo(0.5, 5);
        expect(card.stroke).toMatchObject({ width: 6, dash: null });
        expect(card.stroke?.paint).toMatchObject({ r: 0, g: 1, b: 0, a: 1 });
        // inside: the band lies on the negative side of the distance field
        expect(card.stroke?.align).toBe(-1);
        expect(ring.fill).toBeNull();
        expect(ring.stroke).toMatchObject({ width: 4, align: 0, dash: [8, 4], dashOffset: 3 });
        expect(ring.stroke?.paint).toMatchObject({ r: 0, g: 0, b: 1, a: 1 });
    });

    it('reads blur, spread, blend and a progressive blur', () => {
        const g = new SilkGraphics();

        g.circle(0, 0, 40).fill({ color: 0xffffff, blur: 6, spread: 3, blend: 'add' });
        g.circle(0, 0, 40).fill({ color: 0xffffff, blur: { from: 2, to: 9, angle: 0 } });
        const [glow, fade] = items(g);

        expect(glow).toMatchObject({ blur: 6, spread: 3, add: true, blurTo: -1 });
        expect(fade.blur).toBe(2);
        expect(fade.blurTo).toBe(9);
        expect(fade.blurAngle).toBe(0);
        expect(fade.add).toBe(false);
    });

    it('reads an inner shadow as its own item', () => {
        const g = new SilkGraphics();

        g.circle(0, 0, 40).fill({ color: 0x808080, innerShadow: { x: 3, y: 4, blur: 5, spread: 2, alpha: 0.5 } });
        const [base, shadow] = items(g);

        expect(base.kind).toBe(Kind.Closed);
        expect(shadow).toMatchObject({ kind: Kind.Inner, dx: 3, dy: 4, blur: 5, spread: 2 });
        expect(shadow.fill?.a).toBeCloseTo(0.5, 5);
    });

    it('reads a gradient with its kind, extend mode and geometry', () => {
        const g = new SilkGraphics();

        g.rect(0, 0, 200, 100).fill(linear([0xff0000, 0x0000ff], { from: [0, 0], to: [0.5, 0], extend: 'reflect' }));
        const grad = items(g)[0].fill?.grad;

        expect(grad).toMatchObject({ kind: GradKind.Linear, extend: Extend.Reflect });
        expect(Array.from(grad?.g ?? [])).toEqual([0, 0, 100, 0]);
    });

    it('turns a shape operation into a tree of regions', () => {
        const g = new SilkGraphics();

        g.circle(50, 50, 40).roundRect(40, 30, 80, 40, 8).fill({ color: 0xffffff, op: 'subtract' });
        const [item] = items(g);

        expect(item.geom.t).toBe('op');
        if (item.geom.t !== 'op') return;
        expect(item.geom.op).toBe(1);
        expect(item.geom.a.t).toBe('path');
        expect(item.geom.b.t).toBe('path');
    });

    it('nests operations', () => {
        const g = new SilkGraphics();

        g.boolean(
            'intersect',
            (s) =>
                s.boolean(
                    'union',
                    (a) => a.circle(40, 50, 30),
                    (b) => b.circle(80, 50, 30),
                ),
            (s) => s.rect(30, 40, 60, 20),
        ).fill(0xffffff);
        const geom = items(g)[0].geom;

        expect(geom).toMatchObject({ t: 'op', op: 2, a: { t: 'op', op: 0 }, b: { t: 'path' } });
    });

    it('joins the segments of a tapered polyline into one item', () => {
        const g = new SilkGraphics();

        g.polyline([0, 0, 50, 20, 100, 0, 150, 20]).stroke({ width: [4, 16], color: 0xffffff, cap: 'round' });
        const list = items(g);

        expect(g.primitiveCount).toBe(3);
        expect(list).toHaveLength(1);
        expect(list[0].kind).toBe(Kind.Taper);
        // per segment: both ends with their radii, and where it starts and ends along the line
        expect(list[0].taper).toHaveLength(3 * 8);
        expect(list[0].taper?.[2]).toBeCloseTo(2, 5);
        expect(list[0].taper?.[3 * 8 - 3]).toBeCloseTo(8, 5);
        expect(list[0].taper?.[3 * 8 - 1]).toBeCloseTo(1, 5);
    });

    it('cuts a dashed tapered polyline into one tapered piece per dash', () => {
        const g = new SilkGraphics();

        g.polyline([0, 0, 100, 0]).stroke({ width: [4, 12], color: 0xffffff, dash: [20, 5], cap: 'butt' });
        const d = pathOf(items(g)[0].geom);
        const starts: number[] = [];

        for (let i = 0; i < d.length; i++) {
            if (d[i] === Cmd.Move && (i === 0 || d[i - 1] === Cmd.Close)) starts.push(d[i + 1], d[i + 2]);
        }
        // dashes of 20 every 25 along 100 units, each as wide as the line is there: 4, 6, 8 and 10
        expect(starts.map((v) => Math.round(v * 1e4) / 1e4)).toEqual([0, -2, 25, -3, 50, -4, 75, -5]);
    });

    it('joins the columns of an area into one polygon', () => {
        const g = new SilkGraphics();

        g.area([0, 40, 50, 10, 100, 30, 150, 5], 80).fill(0xffffff);
        const list = items(g);

        expect(g.primitiveCount).toBe(3);
        expect(list).toHaveLength(1);
        expect(samplePath(pathOf(list[0].geom))).toEqual([
            0, 40, 50, 10, 100, 30, 150, 5, 150, 80, 100, 80, 50, 80, 0, 80,
        ]);
    });

    it('joins the chunks of a long stroke into one open line', () => {
        const g = new SilkGraphics();
        const pts: number[] = [];

        for (let i = 0; i <= 200; i++) pts.push(i * 3, Math.sin(i / 6) * 40);
        g.polyline(pts).stroke({ width: 4, color: 0xffffff, join: 'round', cap: 'round' });
        const list = items(g);

        expect(g.primitiveCount).toBeGreaterThan(1);
        expect(list).toHaveLength(1);
        expect(list[0].kind).toBe(Kind.Open);
        expect(list[0].lines).toHaveLength(1);
        expect(list[0].lines?.[0].closed).toBe(false);
        const line = list[0].lines?.[0].pts ?? [];

        expect(line.slice(0, 2)).toEqual([0, 0]);
        expect(line.at(-2)).toBeCloseTo(600, 3);
    });

    it('keeps an arc as an arc', () => {
        const g = new SilkGraphics();

        g.arc(50, 50, 30, 0, Math.PI).stroke({ width: 8, color: 0xffffff, cap: 'round' });
        const [item] = items(g);

        expect(item.kind).toBe(Kind.Open);
        expect(item.arc?.slice(0, 3)).toEqual([50, 50, 30]);
        expect(pathOf(item.geom)[0]).toBe(Cmd.Move);
        expect(pathOf(item.geom)).toContain(Cmd.Arc);
    });
});

describe('canvas: path data', () => {
    it('records commands and replays them', () => {
        const a = new PathData();

        a.moveTo(1, 2);
        a.lineTo(3, 4);
        a.bezierCurveTo(5, 6, 7, 8, 9, 10);
        a.arc(0, 0, 5, 0, 1, false);
        a.ellipse(0, 0, 5, 3, 0.2, 0, 1, true);
        a.closePath();
        const b = new PathData();

        replay(a.d, b);
        expect(b.d).toEqual(a.d);
        expect(a.empty).toBe(false);
        expect(new PathData().empty).toBe(true);
    });
});

describe('canvas: gradient ramps', () => {
    const ramp = (fn: (t: number) => number[]): Float32Array => {
        const out = new Float32Array(256 * 4);

        for (let i = 0; i < 256; i++) out.set(fn(i / 255), i * 4);

        return out;
    };

    it('reduces a straight ramp to its two ends', () => {
        const stops = rampStops(ramp((t) => [t, 0, 1 - t, 1]));

        expect(stops).toHaveLength(2 * 5);
        expect(stops.slice(0, 5)).toEqual([0, 0, 0, 1, 1]);
        expect(stops.slice(5)).toEqual([1, 1, 0, 0, 1]);
    });

    it('keeps a curved ramp within the tolerance with few stops', () => {
        const curve = (t: number) => [t * t, Math.sin(t * Math.PI) * 0.5, 1 - t ** 3, 1];
        const stops = rampStops(ramp(curve));

        expect(stops.length / 5).toBeLessThanOrEqual(24);
        for (let i = 0; i < 256; i++) {
            const want = curve(i / 255);
            const got = sampleStops(stops, i / 255);

            for (let c = 0; c < 4; c++) expect(Math.abs(got[c] - want[c])).toBeLessThan(2.5 / 255);
        }
    });

    it('wraps a position as the shader does', () => {
        expect(wrap(1.25, Extend.Pad)).toBe(1);
        expect(wrap(1.25, Extend.Repeat)).toBeCloseTo(0.25, 6);
        expect(wrap(1.25, Extend.Reflect)).toBeCloseTo(0.75, 6);
        expect(wrap(-0.25, Extend.Reflect)).toBeCloseTo(0.25, 6);
    });

    it('unrolls a repeating gradient over the bounds it has to cover', () => {
        const stops = [0, 1, 0, 0, 1, 1, 0, 0, 1, 1];
        const pad = gradientSpec(GradKind.Linear, Extend.Pad, [0, 0, 20, 0], stops, [0, 0, 100, 10]);
        const repeat = gradientSpec(GradKind.Linear, Extend.Repeat, [0, 0, 20, 0], stops, [0, 0, 100, 10]);

        expect(pad).toMatchObject({ type: 'linear', geo: [0, 0, 20, 0], stops });
        expect(repeat?.type).toBe('linear');
        // five periods of 20 across 100 units, on one gradient line
        expect(repeat?.geo[0]).toBeLessThanOrEqual(0);
        expect(repeat?.geo[2]).toBeGreaterThanOrEqual(100);
        expect((repeat?.stops.length ?? 0) / 5).toBeGreaterThanOrEqual(10);
        // halfway through the third period the ramp is halfway again
        const span = (repeat?.geo[2] ?? 0) - (repeat?.geo[0] ?? 0);
        const at = (50 - (repeat?.geo[0] ?? 0)) / span;

        expect(sampleStops(repeat?.stops ?? [], at)[0]).toBeCloseTo(0.5, 1);
    });

    it('has no canvas gradient for mesh and path gradients', () => {
        expect(gradientSpec(GradKind.Mesh, Extend.Pad, [0, 0, 1, 1], [], [0, 0, 1, 1])).toBeNull();
        expect(gradientSpec(GradKind.Path, Extend.Pad, [0, 0, 1, 1], [], [0, 0, 1, 1])).toBeNull();
    });
});

describe('canvas: routing', () => {
    const fake = (type: number, name: string) =>
        ({ type, name, renderPipes: {} as Record<string, unknown> }) as unknown as Renderer;

    it('sends a silk object to the silk pipe on the Canvas renderer only', () => {
        const view = { renderPipeId: 'mesh' };
        const gl = fake(1, 'webgl');
        const canvas = fake(4, 'canvas');
        const installed: Renderer[] = [];
        const before = silkCanvas.install;

        silkCanvas.install = (r) => {
            installed.push(r);
            (r.renderPipes as unknown as Record<string, unknown>).silk = {};
        };
        try {
            expect(routePipe(view, gl, 'mesh')).toBe(false);
            expect(view.renderPipeId).toBe('mesh');
            expect(routePipe(view, canvas, 'mesh')).toBe(true);
            expect(view.renderPipeId).toBe('silk');
            // the pipe is made once per renderer
            routePipe(view, canvas, 'mesh');
            expect(installed).toEqual([canvas]);
            // and the object goes back to its own pipe on a GPU renderer
            routePipe(view, gl, 'silk-batch');
            expect(view.renderPipeId).toBe('silk-batch');
        } finally {
            silkCanvas.install = before;
        }
    });

    it('enableCanvas fills the slot and nothing else', () => {
        const before = silkCanvas.install;

        try {
            silkCanvas.install = null;
            expect(isCanvasEnabled()).toBe(false);
            enableCanvas();
            expect(isCanvasEnabled()).toBe(true);
            expect(isCanvas(fake(4, 'canvas'))).toBe(true);
            expect(isCanvas(fake(1, 'webgl'))).toBe(false);
        } finally {
            silkCanvas.install = before;
        }
    });
});

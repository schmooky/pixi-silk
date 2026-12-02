/*
 * Browser half of scripts/check-render.mjs: the scenes and the pixel checks. It runs as a module in
 * headless Chrome against the built library, on the renderer named by `?renderer=`.
 */

import { Glass } from '/packages/pixi-silk/dist/glass.js';
import { SilkBundle } from '/packages/pixi-silk/dist/i18n.js';
import { Silk, SilkMessage, SilkMessageLayer } from '/packages/pixi-silk/dist/i18n-pixi.js';
import { conic, enableSilkBatching, linear, radial, SilkGraphics } from '/packages/pixi-silk/dist/index.js';
import { silkGl1 } from '/packages/pixi-silk/dist/shader-slot.js';
import { pathStrokeDist } from '/packages/pixi-silk/dist/stroke.js';
import { drawText, SilkText } from '/packages/pixi-silk/dist/text.js';
import { Island, IslandFrame, IslandGauge } from '/packages/pixi-silk/dist/ui/island.js';
import { enableWebGL1 } from '/packages/pixi-silk/dist/webgl1.js';
import { enableWebGPU } from '/packages/pixi-silk/dist/webgpu.js';
import { Application, Container, RenderTexture } from '/packages/pixi-silk/node_modules/pixi.js/dist/pixi.mjs';

const mode = new URLSearchParams(location.search).get('renderer');
const preference = mode === 'webgpu' ? 'webgpu' : 'webgl';
// webgl1: Pixi's WebGL renderer on a WebGL1 context, with the GLSL ES 1.00 programs
// webgl1-nearest: as on a device without OES_texture_half_float_linear
const gl1 = mode === 'webgl1' || mode === 'webgl1-nearest';
const preferWebGLVersion = gl1 ? 1 : 2;
const W = 256;
const H = 256;
/** The application the cases render with, made on first use by renderer(). */
let app;

if (preference === 'webgpu') enableWebGPU();
// every case renders through the batching pipe; the batch cases compare it with `batch: false`
enableSilkBatching();

/** Draw calls of the last render, counted on the GL context or the WebGPU render pass encoder. */
const draws = { count: 0 };

// both, since a browser without WebGPU falls back to WebGL2
const counted = [
    [globalThis.GPURenderPassEncoder, ['draw', 'drawIndexed']],
    [globalThis.WebGL2RenderingContext, ['drawElements', 'drawElementsInstanced', 'drawArrays', 'drawArraysInstanced']],
];

for (const [type, names] of counted) {
    if (!type) continue;
    for (const name of names) {
        const fn = type.prototype[name];

        type.prototype[name] = function (...a) {
            draws.count++;

            return fn.apply(this, a);
        };
    }
}

/** Points of a curve sampled at `n` steps of `t` in [0, 1]. */
function sample(n, fn) {
    const pts = [];

    for (let i = 0; i <= n; i++) pts.push(...fn(i / n));

    return pts;
}

/** Splits a polyline into dash subpaths of `dash` long every `dash + gap`, like a dashed stroke. */
function dashPieces(pts, dash, gap) {
    const out = [];
    const period = dash + gap;
    let cur = null;
    let at = 0;

    for (let i = 0; i + 2 < pts.length; i += 2) {
        const ax = pts[i];
        const ay = pts[i + 1];
        const bx = pts[i + 2];
        const by = pts[i + 3];
        const len = Math.hypot(bx - ax, by - ay);
        let s = 0;

        while (s < len) {
            const ph = (at + s) % period;
            const inDash = ph < dash;
            const step = Math.min(len - s, inDash ? dash - ph : period - ph);
            const x0 = ax + ((bx - ax) * s) / len;
            const y0 = ay + ((by - ay) * s) / len;
            const x1 = ax + ((bx - ax) * (s + step)) / len;
            const y1 = ay + ((by - ay) * (s + step)) / len;

            if (inDash) {
                if (!cur) {
                    cur = [x0, y0];
                    out.push(cur);
                }
                cur.push(x1, y1);
            } else cur = null;
            if (inDash && ph + step >= dash - 1e-9) cur = null;
            s += step;
        }
        at += len;
    }

    return out;
}

const lissajous = (n, cx, cy, r) =>
    sample(n, (t) => [cx + r * Math.sin(3 * Math.PI * 2 * t + 0.3), cy + r * Math.sin(2 * Math.PI * 2 * t)]);

/*
 * Each case returns { scene, kind, ... }. kind 'alpha' checks that nothing is darker than `alpha`.
 * 'interior' checks deep pixels against the hit test of `hit`. 'same' compares with `ref`.
 */
const cases = {
    // a long translucent path that crosses itself far along its length, across chunk boundaries
    'cross-chunks': () => {
        const g = new SilkGraphics().polyline(lissajous(400, 128, 128, 110)).stroke({ width: 9, alpha: 0.5 });

        return { scene: g, kind: 'alpha', alpha: 0.5 };
    },
    // the same seen at 4x, opaque: coverage follows the exact distance across chunk boundaries
    ...Object.fromEntries(
        ['miter', 'bevel', 'round'].map((join) => [
            `cross-zoom-${join}`,
            () => {
                const pts = [];

                for (let i = 0; i <= 400; i++) {
                    const u = (i / 400) * Math.PI * 2;

                    pts.push(240 + 200 * Math.sin(3 * u + 0.3), 140 + 120 * Math.sin(2 * u));
                }
                const g = new SilkGraphics().polyline(pts).stroke({ width: 14, join });

                g.scale.set(4);
                g.position.set(128 - 240 * 4, 128 - 140 * 4);

                return { scene: g, kind: 'exact', hit: g, scale: 4 };
            },
        ]),
    ),
    // and on the screen canvas, which rebuilds pixel positions differently than a texture
    'cross-zoom-screen': () => {
        const pts = [];

        for (let i = 0; i <= 400; i++) {
            const u = (i / 400) * Math.PI * 2;

            pts.push(240 + 200 * Math.sin(3 * u + 0.3), 140 + 120 * Math.sin(2 * u));
        }
        const g = new SilkGraphics().polyline(pts).stroke({ width: 14 });

        g.scale.set(4);
        g.position.set(128 - 240 * 4, 128 - 140 * 4);

        return { scene: g, kind: 'exact', hit: g, scale: 4, screen: true };
    },
    // the docs demo: a fitted stage scale on top of the zoom, translucent
    ...Object.fromEntries(
        [false, true].map((screen) => [
            `cross-demo${screen ? '-screen' : ''}`,
            () => {
                const pts = [];

                // closed: an open path that ends where it starts has two butt ends meeting in a seam
                for (let i = 0; i < 400; i++) {
                    const u = (i / 400) * Math.PI * 2;

                    pts.push(240 + 200 * Math.sin(3 * u + 0.3), 140 + 120 * Math.sin(2 * u));
                }
                const g = new SilkGraphics().polyline(pts, { closed: true }).stroke({ width: 14, alpha: 0.5 });
                const stage = new Container();

                g.scale.set(4);
                g.position.set(240 - 240 * 4, 140 - 140 * 4);
                stage.addChild(g);
                stage.scale.set(1.4375);
                stage.position.set(-200 - 245, -120);

                return { scene: stage, kind: 'alpha', alpha: 0.5, min: true, screen };
            },
        ]),
    ),
    // the same loop closed, dashed, and two long subpaths with short ones across them
    'cross-closed': () => {
        const g = new SilkGraphics()
            .poly(lissajous(300, 128, 128, 110).slice(0, -2), true)
            .stroke({ width: 7, alpha: 0.5, join: 'round' });

        return { scene: g, kind: 'alpha', alpha: 0.5 };
    },
    'cross-subpaths': () => {
        const g = new SilkGraphics();
        const a = sample(120, (t) => [10 + t * 236, 128 + Math.sin(t * 12) * 60]);
        const b = sample(120, (t) => [128 + Math.sin(t * 10) * 70, 10 + t * 236]);

        g.moveTo(a[0], a[1]);
        for (let i = 2; i < a.length; i += 2) g.lineTo(a[i], a[i + 1]);
        g.moveTo(b[0], b[1]);
        for (let i = 2; i < b.length; i += 2) g.lineTo(b[i], b[i + 1]);
        for (let k = 0; k < 12; k++) {
            const y = 20 + k * 19;

            g.moveTo(20, y)
                .lineTo(128, y + 8)
                .lineTo(236, y);
        }
        g.stroke({ width: 6, alpha: 0.5 });

        return { scene: g, kind: 'alpha', alpha: 0.5 };
    },
    'cross-dashed': () => {
        const g = new SilkGraphics()
            .polyline(lissajous(400, 128, 128, 110))
            .stroke({ width: 8, alpha: 0.5, dash: [18, 6], cap: 'round' });

        return { scene: g, kind: 'alpha', alpha: 0.5 };
    },
    // fold-backs: turns of 179 to 180 degrees, seen at 4x, inside a chunk and on a chunk boundary
    ...Object.fromEntries(
        ['miter', 'bevel', 'round'].flatMap((join) =>
            [1, 0.3, 0.05, 0.01, 0.002, 0].flatMap((off, i) =>
                ['mid', 'edge'].map((where) => [
                    `foldback-${join}-${where}-${off}`,
                    () => {
                        const g = new SilkGraphics();
                        const a = (off * Math.PI) / 180;
                        const L = 40;
                        // 'edge' splits the way in into a full chunk, so the fold starts the next one
                        const steps = where === 'edge' ? 32 : 1;

                        g.moveTo(4, 32);
                        for (let k = 1; k <= steps; k++) g.lineTo(4 + (L * k) / steps, 32);
                        g.lineTo(4 + L - L * Math.cos(a), 32 + L * Math.sin(a)).stroke({
                            width: 14,
                            join,
                            miterLimit: 10,
                        });
                        g.scale.set(4);
                        g.position.set(10 + i * 0.3, -40 + i * 0.37);

                        return { scene: g, kind: 'exact', hit: g, scale: 4 };
                    },
                ]),
            ),
        ),
    ),
    'foldback-translucent': () => {
        const g = new SilkGraphics();
        const pts = [];

        for (let i = 0; i < 12; i++) {
            const a = ((i % 4) * 0.4 * Math.PI) / 180;

            pts.push(20 + (i % 2) * 200, 20 + i * 18 + Math.sin(a) * 200);
        }
        g.polyline(pts).stroke({ width: 12, alpha: 0.5, join: 'bevel' });
        g.polyline(pts.map((v, i) => (i % 2 ? v + 4 : v))).stroke({ width: 12, alpha: 0.5, join: 'miter' });

        return { scene: g, kind: 'alpha', alpha: 0.75 };
    },
    // square dash caps that overlap their neighbours on a tight curve
    'dash-square-curve': () => {
        const g = new SilkGraphics();

        g.moveTo(128 + 70, 128);
        for (let k = 0; k < 4; k++) {
            const a0 = (k * Math.PI) / 2;
            const a1 = a0 + Math.PI / 2;
            const c = (4 / 3) * Math.tan(Math.PI / 8) * 70;

            g.bezierCurveTo(
                128 + 70 * Math.cos(a0) - c * Math.sin(a0),
                128 + 70 * Math.sin(a0) + c * Math.cos(a0),
                128 + 70 * Math.cos(a1) + c * Math.sin(a1),
                128 + 70 * Math.sin(a1) - c * Math.cos(a1),
                128 + 70 * Math.cos(a1),
                128 + 70 * Math.sin(a1),
            );
        }
        g.stroke({ width: 16, alpha: 0.5, dash: [5, 4], cap: 'square' });

        return { scene: g, kind: 'alpha', alpha: 0.5 };
    },
    'dash-square-wave': () => {
        const pts = sample(240, (t) => [10 + t * 236, 128 + Math.sin(t * 30) * 40]);
        const g = new SilkGraphics().polyline(pts).stroke({ width: 10, alpha: 0.5, dash: [3, 5], cap: 'square' });

        return { scene: g, kind: 'alpha', alpha: 0.5 };
    },
    'dash-square-shapes': () => {
        const g = new SilkGraphics()
            .circle(70, 70, 26)
            .stroke({ width: 14, alpha: 0.5, dash: [4, 3], cap: 'square' })
            .roundRect(130, 30, 100, 80, 30)
            .stroke({ width: 14, alpha: 0.5, dash: [4, 3], cap: 'square' })
            .arc(80, 190, 40, 0, 4)
            .stroke({ width: 14, alpha: 0.5, dash: [4, 3], cap: 'square' });

        return { scene: g, kind: 'alpha', alpha: 0.5 };
    },
    // dashes with square caps are the same as their pieces drawn as subpaths with square caps
    ...Object.fromEntries(
        [
            ['curve', 240, 14, 6],
            ['coarse', 24, 14, 6],
            ['tight', 240, 6, 4],
        ].map(([label, n, dash, gap]) => [
            `dash-square-pieces-${label}`,
            () => {
                const pts = sample(n, (t) => [20 + t * 216, 128 + Math.sin(t * 14) * 60]);
                const style = { width: 10, cap: 'square', join: 'round' };
                const g = new SilkGraphics().polyline(pts).stroke({ ...style, dash: [dash, gap] });
                const ref = new SilkGraphics();

                for (const piece of dashPieces(pts, dash, gap)) {
                    ref.moveTo(piece[0], piece[1]);
                    for (let i = 2; i < piece.length; i += 2) ref.lineTo(piece[i], piece[i + 1]);
                }
                ref.stroke(style);

                return { scene: g, kind: 'same', ref, tolerance: 24 };
            },
        ]),
    ),
    // shape operations: exact outlines match the shapes they make
    'op-ring-exact': () => {
        const g = new SilkGraphics().circle(128, 128, 100).circle(128, 128, 61.3).fill({ op: 'subtract' });

        return {
            scene: g,
            kind: 'same',
            ref: new SilkGraphics().sector(128, 128, 100, 0, Math.PI * 2, 61.3).fill(),
            tolerance: 3,
        };
    },
    'op-intersect-exact': () => {
        const g = new SilkGraphics().rect(20.3, 30.6, 150, 160).rect(60.1, 10.2, 170, 120).fill({ op: 'intersect' });

        // the max of two edges is exact along the edges; at the four corner pixels it is a box, not a disc
        return { scene: g, kind: 'same', ref: new SilkGraphics().rect(60.1, 30.6, 110.2, 99.6).fill(), tolerance: 16 };
    },
    'op-exclude-exact': () => {
        const g = new SilkGraphics().rect(20.5, 20.5, 200, 200).rect(70.25, 60.75, 90, 80).fill({ op: 'exclude' });
        const ref = new SilkGraphics()
            .svgPath('M20.5 20.5 H220.5 V220.5 H20.5 Z M70.25 60.75 H160.25 V140.75 H70.25 Z')
            .fill();

        return { scene: g, kind: 'same', ref, tolerance: 3 };
    },
    'op-translucent': () => {
        const g = new SilkGraphics()
            .circle(100, 128, 70)
            .circle(156, 128, 70)
            .star(128, 128, 5, 60, 25)
            .fill({ alpha: 0.5, op: 'exclude' });

        g.circle(128, 60, 40).roundRect(80, 40, 96, 40, 12).fill({ alpha: 0.5, op: 'union' });

        return { scene: g, kind: 'alpha', alpha: 0.75 };
    },
    'op-icon': () => {
        const g = new SilkGraphics();

        // a ring with a notch and a dot, at 2x: deep pixels follow the hit test
        g.boolean(
            'union',
            (g) =>
                g.boolean(
                    'subtract',
                    (g) => g.circle(64, 64, 56),
                    (g) => g.circle(64, 64, 36).rect(58, 0, 12, 40),
                ),
            (g) => g.heart(64, 66, 34).star(64, 64, 5, 14, 6),
        ).fill();
        g.scale.set(2);

        return { scene: g, kind: 'interior', hit: g, scale: 2 };
    },
    'op-stroke': () => {
        const g = new SilkGraphics()
            .circle(128, 128, 90)
            .circle(128, 128, 50)
            .rect(118, 20, 20, 120)
            .stroke({ width: 10, alpha: 0.5, op: 'subtract' });

        return { scene: g, kind: 'alpha', alpha: 0.5 };
    },
    'op-effects': () => {
        const g = new SilkGraphics();

        g.circle(80, 80, 60)
            .circle(110, 70, 36)
            .fill({ color: 0x30d158, op: 'subtract', blur: { from: 0, to: 8 }, spread: 2 })
            .rect(140, 140, 100, 100)
            .svgPath('M150 230 L190 150 L230 230 Z')
            .fill({
                color: 0x0a84ff,
                op: 'exclude',
                innerShadow: { x: 3, y: 4, blur: 4, color: 0xffffff, alpha: 0.6 },
            });

        return { scene: g, kind: 'none' };
    },
    // batching: many objects in one draw, pixel for pixel the same as one draw each
    ...Object.fromEntries(
        ['shapes', 'paths', 'paint'].map((kind) => [
            `batch-${kind}`,
            () => {
                const make = (batch) => {
                    const root = new Container();

                    // opaque ground: plus-lighter paint on a transparent one reads back differently on WebGPU
                    if (kind === 'paint') root.addChild(new SilkGraphics({ batch }).rect(0, 0, W, H).fill(0x101418));

                    for (let i = 0; i < 60; i++) {
                        const g = new SilkGraphics({ batch });
                        const x = 16 + (i % 8) * 31;
                        const y = 16 + Math.floor(i / 8) * 31;

                        if (kind === 'shapes') {
                            if (i % 3 === 0) g.circle(0, 0, 11).fill({ color: 0x0a84ff, alpha: 0.7 });
                            else if (i % 3 === 1)
                                g.roundRect(-11, -9, 22, 18, 5, 0.6).stroke({ width: 2, color: 0x30d158 });
                            else g.star(0, 0, 5, 12, 5).fill(0xffd60a);
                        } else if (kind === 'paths') {
                            const pts = [];

                            for (let k = 0; k <= 40; k++) pts.push(-12 + k * 0.6, Math.sin(k * 0.6 + i) * 9);
                            g.polyline(pts).stroke({
                                width: 2.5,
                                alpha: 0.6,
                                color: 0xff375f,
                                dash: i % 2 ? [4, 2] : undefined,
                            });
                            g.svgPath('M-8 -8 L8 -8 L0 8 Z').fill({ color: 0xbf5af2, alpha: 0.5 });
                        } else {
                            g.circle(0, 0, 12)
                                .circle(5, -3, 6)
                                .fill({
                                    gradient: radial([0xff9f0a, 0xff375f]),
                                    op: 'subtract',
                                    innerShadow: { y: 2, blur: 2, alpha: 0.5 },
                                })
                                .stroke({ width: 1, color: 0xffffff, alpha: 0.8 });
                            if (i % 4 === 0)
                                g.circle(0, 0, 14).fill({ color: 0x30d158, blur: 4, blend: 'add', alpha: 0.4 });
                        }
                        g.position.set(x, y);
                        g.rotation = i * 0.37;
                        g.alpha = 0.6 + (i % 5) * 0.08;
                        root.addChild(g);
                    }

                    return root;
                };

                return { scene: make(true), kind: 'same', ref: make(false), tolerance: 0, counts: true };
            },
        ]),
    ),
    // glass panes under rotation and uneven scale: over an empty backdrop the pane's alpha is its
    // coverage. It must match the transformed outline, with round corners at the smaller scale.
    ...Object.fromEntries(
        [
            ['glass-upright', 0, 1, 1],
            ['glass-rotated', 0.5, 1, 1],
            ['glass-rotated-steep', 2.2, 1, 1],
            ['glass-scaled', 0, 1.6, 0.7],
            ['glass-rotated-scaled', -0.6, 0.8, 1.5],
        ].map(([name, rotation, sx, sy]) => [
            name,
            () => {
                const pane = new Glass({
                    width: 140,
                    height: 80,
                    radius: 18,
                    smoothing: 0,
                    shadow: 0,
                    blur: 0,
                    grain: 0,
                });
                const ref = new SilkGraphics().roundRect(0, 0, 140 * sx, 80 * sy, 18 * Math.min(sx, sy)).fill(0xffffff);

                pane.pivot.set(70, 40);
                pane.scale.set(sx, sy);
                ref.pivot.set(70 * sx, 40 * sy);
                for (const o of [pane, ref]) {
                    o.position.set(128, 128);
                    o.rotation = rotation;
                }

                // Glass reads its world transform while it renders, so the first frame sizes it
                return { scene: pane, kind: 'coverage', ref, warm: true };
            },
        ]),
    ),
    // a rotated pane over stripes: the rim bends the backdrop along the rotated outline
    'glass-rotated-backdrop': () => {
        const root = new Container();
        const stripes = new SilkGraphics().rect(0, 0, W, H).fill(0x101418);

        for (let x = 0; x < W; x += 16) stripes.rect(x, 0, 8, H).fill(x % 32 ? 0x0a84ff : 0xffd60a);
        const pane = new Glass({ width: 150, height: 90, radius: 24, shadow: 0, grain: 0, refraction: 18 });

        pane.pivot.set(75, 45);
        pane.position.set(128, 128);
        pane.rotation = 0.6;
        root.addChild(stripes, pane);

        return { scene: root, kind: 'none', warm: true };
    },
    // outlined text in several scripts, tight enough that outlines meet: every outline goes under
    // every fill, and stacked marks stay inside their glyph quads (compared between renderers)
    'text-outline-scripts': () => {
        const root = new Container();
        const lines = ['AVAWA Type', 'Cài đặt', 'မင်္ဂလာပါ', 'สวัสดี', 'مرحبا 1,250'];

        lines.forEach((text, i) => {
            const t = new SilkText({
                text,
                fontSize: 26,
                fontWeight: 800,
                letterSpacing: -1,
                fill: 0xffffff,
                outline: { width: 3, color: 0x0b2a6b },
            });

            t.position.set(8, 6 + i * 48);
            root.addChild(t);
        });

        return { scene: root, kind: 'none' };
    },
    // wide gradient ramps on shapes and text: on WebGL1 without OES_texture_half_float_linear the
    // ramps filter nearest and the shaders blend them (compared between renderers)
    'gradient-ramps': () => {
        const root = new Container();
        const g = new SilkGraphics();
        const ramp = [0x0a84ff, 0xff375f, 0xffd60a, 0x30d158];

        g.rect(8, 8, 240, 60).fill({ gradient: linear(ramp, { from: [0, 0], to: [1, 0] }) });
        g.circle(64, 140, 56).fill({ gradient: radial([0xffffff, 0x5e5ce6, 0x000000]) });
        const text = new SilkText({ text: 'Ramp', fontSize: 64, fontWeight: 800, fill: linear(ramp) });

        text.position.set(124, 100);
        root.addChild(g, text);

        return { scene: root, kind: 'none' };
    },
    // colour emoji from the colour texture, a justified Arabic paragraph with kashida, and a line
    // cut with an ellipsis (compared between renderers)
    'text-color-justify': () => {
        const root = new Container();
        const emoji = new SilkText({ text: 'OK \u{1f600}\u{1f44d}\u{1f3fd}', fontSize: 28, fill: 0xffffff });
        const justified = new SilkText({
            text: '\u0645\u0631\u062d\u0628\u0627 \u0628\u0643\u0645 \u0641\u064a \u0627\u0644\u0645\u0643\u062a\u0628\u0629 \u0627\u0644\u0639\u0627\u0645\u0629',
            fontSize: 20,
            fill: 0xffffff,
            wordWrap: true,
            wordWrapWidth: 200,
            align: 'justify',
        });
        const cut = new SilkText({ text: 'A line far too long to fit', fontSize: 18, fill: 0xffffff, maxWidth: 150 });

        emoji.position.set(8, 8);
        justified.position.set(8, 60);
        cut.position.set(8, 200);
        root.addChild(emoji, justified, cut);

        return { scene: root, kind: 'none' };
    },
    // text as SilkGraphics glyphs (Prim.Glyph, drawText): outline pass then fill, a blurred shadow,
    // a gradient, rotation and 9 px text with the four-tap path (compared between renderers)
    'glyph-paint': () => {
        const g = new SilkGraphics();
        const big = { fontSize: 40, fontWeight: 800 };

        g.roundRect(4, 4, 248, 248, 20).fill(0x1c2030);
        g.save();
        g.translateTransform(2, 3);
        drawText(g, 'Win 1,234', 14, 16, big).fill({ color: 0x000000, alpha: 0.7, blur: 3 });
        g.restore();
        drawText(g, 'Win 1,234', 14, 16, big).stroke({ width: 4, color: 0x3a1d00, alignment: 'outside' });
        drawText(g, 'Win 1,234', 14, 16, big).fill(linear([0xffe08a, 0xff9f1c], { from: [0, 0], to: [0, 1] }));
        g.save();
        g.translateTransform(128, 150);
        g.rotateTransform(-0.3);
        drawText(g, 'ROTATED', 0, 0, { fontSize: 28, fontWeight: 700, anchor: 0.5 }).fill(0x5ac8fa);
        g.restore();
        drawText(g, 'nine pixel text, four taps per pixel', 12, 220, { fontSize: 9 }).fill(0xffffff);

        return { scene: g, kind: 'none' };
    },
    // glyphs and shapes of several objects in one batched draw: same pixels as unbatched
    'glyph-batch': () => {
        const make = (batch) => {
            const root = new Container();

            for (let i = 0; i < 3; i++) {
                const g = new SilkGraphics({ batch });

                g.roundRect(8, 8 + i * 80, 240, 68, 18).fill(0x262a38);
                drawText(g, `BALANCE ${i}`, 24, 24 + i * 80, { fontSize: 14, fontWeight: 700 }).fill(0x8e93a6);
                drawText(g, `$${(1234.5 * (i + 1)).toFixed(2)}`, 24, 42 + i * 80, {
                    fontSize: 26,
                    fontWeight: 700,
                    tabularNumbers: true,
                }).fill(0xffffff);
                root.addChild(g);
            }

            return root;
        };

        return { scene: make(true), kind: 'same', ref: make(false), tolerance: 0, counts: true };
    },
    // the fast path for the inside of solid rectangles and ellipses, against the full shader: a union
    // with a small rectangle inside each shape takes the slow path and has the same distance field
    // conic rings: the round end cap over the start cap near a full turn (tip shadow), past one
    // turn (latest lap on top), with the shadow off, a short arc and split half arcs with `range`.
    'conic-ring-tips': () => {
        const g = new SilkGraphics().rect(0, 0, W, H).fill(0x101418);
        const ring = conic([0xfa114f, 0xff5e8a]);
        const stops = [0xff375f, 0xffd60a, 0x30d158];
        const first = conic(stops, { range: [0, 0.5], sweep: Math.PI, sweepDirection: 'shape' });
        const second = conic(stops, { range: [0.5, 1], sweep: Math.PI, sweepDirection: 'shape' });
        const top = -Math.PI / 2;

        g.arcSweep(64, 64, 40, top, Math.PI * 2 * 0.97).stroke({ width: 16, cap: 'round', gradient: ring });
        g.arcSweep(192, 64, 40, top, Math.PI * 2 * 1.3).stroke({ width: 16, cap: 'round', gradient: ring });
        g.arcSweep(64, 192, 40, top, -Math.PI * 2 * 0.97).stroke({
            width: 16,
            cap: 'round',
            color: 0x30d158,
            tipShadow: false,
        });
        g.arcSweep(150, 160, 30, top, 0.2).stroke({ width: 14, cap: 'round', gradient: ring });
        g.arcSweep(200, 200, 34, top, Math.PI).stroke({ width: 12, cap: 'round', gradient: first });
        g.arcSweep(200, 200, 34, Math.PI / 2, Math.PI * 0.8).stroke({ width: 12, cap: 'round', gradient: second });

        return { scene: g, kind: 'none' };
    },
    // island widgets (pixi-silk/ui/island): a frame with a rail band, an open island and a gauge,
    // settled by hand. Compared between renderers, WebGL1 included.
    'island-widgets': () => {
        const root = new Container();
        const view = { x: 0, y: 0, width: W, height: H };
        const frame = new IslandFrame({
            viewport: view,
            bands: { left: 40, top: 12, right: 12, bottom: 12 },
            ticker: null,
        });
        const dot = new SilkGraphics().circle(20, 20, 14).fill(0x0a84ff);
        const island = new Island({
            viewport: view,
            edge: 'top',
            ticker: null,
            length: 160,
            depth: 70,
            views: { open: dot },
        });
        const gauge = new IslandGauge({ value: 0.68, size: 64, thickness: 7, caption: false, ticker: null });

        island.go('open', true);
        for (let i = 0; i < 120 && gauge.tick(1 / 60); i++);
        gauge.position.set(130, 150);
        // a light backdrop, so the dark island and bands show
        root.addChild(new SilkGraphics().rect(0, 0, W, H).fill(0x8a94a6), frame, island, gauge);

        return { scene: root, kind: 'none' };
    },
    'solid-fast-path': () => {
        const make = (slow) => {
            const g = new SilkGraphics();
            const shape = (draw, inner, paint) => {
                draw();
                if (slow) g.rect(...inner);
                g.fill({ ...paint, ...(slow ? { union: true } : {}) });
            };
            const grad = linear(
                [
                    [0, 0x6b55c0],
                    [1, 0x1a1030],
                ],
                { from: [0, 0], to: [0, 1] },
            );

            shape(() => g.roundRect(6, 6, 300, 90, 28, 0.6), [140, 40, 4, 4], { color: 0x10131c, alpha: 0.94 });
            shape(() => g.rect(14, 104, 120, 90), [60, 140, 4, 4], { color: 0xff5a5f });
            shape(() => g.roundRect(150, 104, 156, 90, 20), [220, 140, 4, 4], { gradient: grad, color: 0xffffff });
            shape(() => g.circle(70, 250, 46), [68, 248, 4, 4], { color: 0x2fd27a });
            shape(() => g.ellipse(220, 250, 80, 40), [218, 248, 4, 4], { color: 0x5ac8fa, alpha: 0.6 });
            // stroked: the fast path stays inside the stroke band
            g.roundRect(14, 310, 290, 60, 16);
            if (slow) g.rect(150, 338, 4, 4);
            g.fill({ color: 0x262a38, ...(slow ? { union: true } : {}) }).stroke({
                width: 6,
                color: 0xffc94d,
                alignment: 'inside',
                ...(slow ? { union: true } : {}),
            });

            return g;
        };

        return { scene: make(false), kind: 'same', ref: make(true), tolerance: 2 };
    },
};

// baked localized text (pixi-silk/i18n): the shop example the site compiles, in three locales.
// WebGL1 has no SilkMessage program, so these cases run on WebGL2 and WebGPU only.
const i18n = gl1
    ? null
    : await (async () => {
          const base = '/apps/site/public/i18n';
          const silk = await Silk.create({ devEvents: false });
          const load = async (l) =>
              new SilkBundle(await (await fetch(`${base}/${l}.silk`)).arrayBuffer(), `${base}/${l}.silk`);
          const theme = silk.createTheme(await (await fetch(`${base}/theme.json`)).json());

          for (const l of ['en', 'ar', 'he']) await silk.addBundle(await load(l));
          return { silk, theme };
      })();

if (i18n) {
    for (const locale of ['en', 'ar', 'he']) {
        cases[`i18n-${locale}`] = () => {
            const root = new Container();
            const messages = [
                ['shop.title', 30, {}],
                ['shop.coins', 18, { count: 1250 }],
                ['shop.terms', 14, {}],
            ];

            messages.forEach(([key, size, values], i) => {
                // prepare is async only by signature: the bundles are in use already
                const prepared = {
                    silk: i18n.silk,
                    bundle: i18n.silk.bundles.get(locale),
                    index: i18n.silk.bundles.get(locale).message(key),
                    theme: i18n.theme,
                    spec: { key, size, maxWidth: 240, align: 'start', lineHeight: 1.35, style: '', values },
                };
                const m = new SilkMessage(prepared);

                m.position.set(8, 16 + i * 70);
                root.addChild(m);
            });

            return { scene: root, kind: 'none' };
        };
    }
    // 50 messages in a SilkMessageLayer: one draw for the glyphs, the same pixels as 50 draws
    const fifty = (layered) => {
        const root = layered ? new SilkMessageLayer() : new Container();
        const bundle = i18n.silk.bundles.get('en');

        for (let i = 0; i < 50; i++) {
            const m = new SilkMessage({
                silk: i18n.silk,
                bundle,
                index: bundle.message(i % 2 ? 'shop.terms' : 'shop.coins'),
                theme: i18n.theme,
                spec: {
                    key: 'x',
                    size: 10,
                    maxWidth: 0,
                    align: 'start',
                    lineHeight: 1.2,
                    style: '',
                    values: { count: i * 37 },
                },
            });

            m.position.set(4 + (i % 2) * 124, 4 + Math.floor(i / 2) * 10);
            if (i % 5 === 0) m.alpha = 0.5;
            root.addChild(m);
        }
        return root;
    };

    // glyph kinds: the same Arabic and English lines from sdf and mtsdf pages, against msdf
    const kinds = {};

    for (const kind of ['msdf', 'sdf', 'mtsdf', 'many']) {
        const base = `/packages/compiler/.cache/render/${kind}`;
        const response = await fetch(`${base}/ar.silk`);

        if (!response.ok) continue;
        // the renderer lets Silk bind more than four pages as one array texture
        const silk = await Silk.create({ devEvents: false, renderer: await renderer() });

        for (const l of ['en', 'ar']) {
            await silk.addBundle(
                new SilkBundle(await (await fetch(`${base}/${l}.silk`)).arrayBuffer(), `${base}/${l}.silk`),
            );
        }
        kinds[kind] = { silk, theme: silk.createTheme(await (await fetch(`${base}/theme.json`)).json()) };
    }
    const kindScene = ({ silk, theme }) => {
        const root = new Container();

        [
            ['ar', 'shop.title', 34, {}],
            ['ar', 'shop.coins', 20, { count: 1250 }],
            ['en', 'shop.title', 34, {}],
            ['en', 'shop.terms', 16, {}],
        ].forEach(([locale, key, size, values], i) => {
            const bundle = silk.bundles.get(locale);
            const m = new SilkMessage({
                silk,
                bundle,
                index: bundle.message(key),
                theme,
                spec: { key, size, maxWidth: 240, align: 'start', lineHeight: 1.35, style: '', values },
            });

            m.position.set(8, 12 + i * 60);
            root.addChild(m);
        });
        return root;
    };

    for (const kind of ['sdf', 'mtsdf']) {
        if (!kinds[kind] || !kinds.msdf) continue;
        // a single-channel field rounds sharp corners: allow 2% of the covered pixels to differ for
        // sdf (about 0.9% do), the usual 40 for mtsdf, whose colour channels keep the corners
        cases[`i18n-kind-${kind}`] = () => ({
            scene: kindScene(kinds[kind]),
            ref: kindScene(kinds.msdf),
            kind: 'coverage',
            limit: kind === 'sdf' ? 190 : 40,
            warm: true,
        });
    }

    // more than four pages: one texture array instead of four bound pages, the same pixels
    if (kinds.many && kinds.msdf) {
        cases['i18n-page-array'] = () => ({
            scene: kindScene(kinds.many),
            ref: kindScene(kinds.msdf),
            kind: 'same',
            tolerance: 2,
            warm: true,
        });
    }

    cases['i18n-batch-50'] = () => ({
        scene: fifty(true),
        ref: fifty(false),
        kind: 'same',
        tolerance: 2,
        counts: true,
        warm: true,
    });
}

export const extraCases = cases;

async function renderer() {
    if (!app) {
        app = new Application();
        await app.init({
            preference,
            preferWebGLVersion,
            width: W,
            height: H,
            backgroundAlpha: 0,
            antialias: false,
            resolution: 1,
        });
        if (gl1 && !enableWebGL1(app.renderer)) throw new Error('WebGL1 support did not start');
        if (mode === 'webgl1-nearest') silkGl1.hooks.nearestRamps = true;
    }

    return app.renderer;
}

/** Renders to the screen canvas instead of a texture, and reads it back through a 2D canvas. */
async function drawScreen(scene) {
    const r = await renderer();
    const root = new Container();

    root.addChild(scene);
    r.background.alpha = 0;
    r.render({ container: root, clear: true, clearColor: [0, 0, 0, 0] });
    // WebKit copies a WebGPU canvas as it was last presented, not the frame drawn in this task.
    // Let this frame be presented, then draw it again, so both readings give the same picture.
    if (r.name === 'webgpu') {
        await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));
        r.render({ container: root, clear: true, clearColor: [0, 0, 0, 0] });
    }
    const c = document.createElement('canvas');

    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');

    ctx.drawImage(r.canvas, 0, 0);
    root.removeChild(scene);
    const px = new Uint8ClampedArray(ctx.getImageData(0, 0, W, H).data);

    for (let i = 0; i < px.length; i += 4) {
        const a = px[i + 3] / 255;

        px[i] = Math.round(px[i] * a);
        px[i + 1] = Math.round(px[i + 1] * a);
        px[i + 2] = Math.round(px[i + 2] * a);
    }

    return px;
}

async function draw(scene, screen = false) {
    if (screen) return drawScreen(scene);
    const r = await renderer();
    const rt = RenderTexture.create({ width: W, height: H, resolution: 1 });
    const root = new Container();

    root.addChild(scene);
    r.render({ container: root, target: rt, clear: true, clearColor: [0, 0, 0, 0] });
    const { pixels } = r.extract.pixels(rt);

    root.removeChild(scene);
    rt.destroy(true);
    const px = new Uint8ClampedArray(pixels);

    // WebGPU reads back through a 2D canvas, which un-premultiplies: premultiply again
    if (r.name === 'webgpu') {
        for (let i = 0; i < px.length; i += 4) {
            const a = px[i + 3] / 255;

            px[i] = Math.round(px[i] * a);
            px[i + 1] = Math.round(px[i + 1] * a);
            px[i + 2] = Math.round(px[i + 2] * a);
        }
    }

    return px;
}

function toPng(px) {
    const c = document.createElement('canvas');

    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(W, H);

    // show on black: premultiplied values are what black under the paint looks like
    for (let i = 0; i < px.length; i += 4) {
        img.data[i] = px[i];
        img.data[i + 1] = px[i + 1];
        img.data[i + 2] = px[i + 2];
        img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);

    return c.toDataURL('image/png').split(',')[1];
}

/** Both images around `at` ("x,y"), 32 px square at 8x, side by side. */
function zoomPair(a, b, at) {
    const [x0, y0] = at.split(',').map((v) => Math.max(0, Math.min(W - 32, Number(v) - 16)));
    const c = document.createElement('canvas');

    c.width = 32 * 8 * 2 + 8;
    c.height = 32 * 8;
    const ctx = c.getContext('2d');

    [a, b].forEach((px, k) => {
        for (let y = 0; y < 32; y++) {
            for (let x = 0; x < 32; x++) {
                const i = ((y0 + y) * W + x0 + x) * 4;

                ctx.fillStyle = `rgb(${px[i]},${px[i + 1]},${px[i + 2]})`;
                ctx.fillRect(k * (256 + 8) + x * 8, y * 8, 8, 8);
            }
        }
    });

    return c.toDataURL('image/png').split(',')[1];
}

function toBase64(px) {
    let s = '';

    for (let i = 0; i < px.length; i += 0x8000) s += String.fromCharCode(...px.subarray(i, i + 0x8000));

    return btoa(s);
}

/** No pixel darker than `alpha`. With `holes`, also no pixel lighter inside: a dim pixel between two full ones. */
function checkAlpha(px, alpha, holes = false) {
    const limit = Math.round(alpha * 255) + 1;
    const full = Math.round(alpha * 255) - 1;
    let dim = 0;
    let dimAt = '';

    if (holes) {
        for (let y = 1; y < H - 1; y++) {
            for (let x = 1; x < W - 1; x++) {
                const a = (k) => px[k * 4 + 3];
                const i = y * W + x;

                if (a(i) >= full) continue;
                // full on both sides, horizontally or vertically: a seam
                if ((a(i - 1) >= full && a(i + 1) >= full) || (a(i - W) >= full && a(i + W) >= full)) {
                    if (!dim) dimAt = `${x},${y} (alpha ${a(i)})`;
                    dim++;
                }
            }
        }
    }
    let max = 0;
    let over = 0;
    let at = '';

    for (let i = 3; i < px.length; i += 4) {
        if (px[i] > max) max = px[i];
        if (px[i] > limit) {
            if (!over) at = `${((i - 3) / 4) % W},${Math.floor((i - 3) / 4 / W)}`;
            over++;
        }
    }

    const failures = over ? [`${over} pixels darker than alpha ${alpha} (max ${max}, first at ${at})`] : [];

    if (dim) failures.push(`${dim} dim pixels between full ones, first at ${dimAt}`);

    return { note: `max alpha ${max}`, failures };
}

function checkInterior(px, g, scale) {
    // the scene is the graphics alone, placed by its own position and uniform scale
    const pt = { x: 0, y: 0 };
    const inside = (x, y) => {
        pt.x = (x - g.position.x) / g.scale.x;
        pt.y = (y - g.position.y) / g.scale.y;

        return g.containsPoint(pt);
    };
    let dim = 0;
    let stray = 0;
    let firstDim = '';
    let firstStray = '';
    let checked = 0;
    const r = 1.0;

    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const cx = x + 0.5;
            const cy = y + 0.5;
            let n = 0;

            for (const [dx, dy] of [
                [0, 0],
                [-r, -r],
                [r, -r],
                [-r, r],
                [r, r],
                [0, -r * 1.42],
                [0, r * 1.42],
                [-r * 1.42, 0],
                [r * 1.42, 0],
            ]) {
                if (inside(cx + dx, cy + dy)) n++;
            }
            const a = px[(y * W + x) * 4 + 3];

            if (n === 9) {
                checked++;
                if (a < 254) {
                    if (!dim) firstDim = `${x},${y} (alpha ${a})`;
                    dim++;
                }
            } else if (n === 0 && a > 1) {
                if (!stray) firstStray = `${x},${y} (alpha ${a})`;
                stray++;
            }
        }
    }
    const failures = [];

    if (dim) failures.push(`${dim} dim pixels inside, first at ${firstDim}`);
    if (stray) failures.push(`${stray} painted pixels outside, first at ${firstStray}`);

    return { note: `${checked} inner pixels at ${scale}x`, failures };
}

/**
 * Compares coverage with the exact distance the CPU computes for every stroked path instance of `g`
 * (the Canvas 2D stroke geometry). A box filter of one pixel: alpha = clamp(0.5 - d, 0, 1).
 */
function checkExact(px, g, scale) {
    const f = g._f;
    const poly = g._poly;
    const refs = [];

    for (let i = 0; i < g.primitiveCount; i++) {
        const o = i * 44;
        const flags = f[o + 17];

        refs.push({
            windows: f[o + 4],
            count: f[o + 5],
            join: f[o + 8],
            miterLimit: f[o + 9],
            cap0: (flags >> 8) & 3,
            cap1: (flags >> 10) & 3,
            hw: f[o + 18] / 2,
        });
    }
    let max = 0;
    let bad = 0;
    let first = '';

    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const lx = (x + 0.5 - g.position.x) / scale;
            const ly = (y + 0.5 - g.position.y) / scale;
            let d = Infinity;

            for (const r of refs) d = Math.min(d, pathStrokeDist(poly, r, lx, ly, 1 / scale));
            const want = Math.min(Math.max(0.5 - d * scale, 0), 1) * 255;
            const diff = Math.abs(px[(y * W + x) * 4 + 3] - want);

            if (diff > max) max = diff;
            if (diff > 6) {
                if (!bad) first = `${x},${y} (alpha ${px[(y * W + x) * 4 + 3]}, want ${want.toFixed(1)})`;
                bad++;
            }
        }
    }

    return {
        note: `max diff ${max.toFixed(1)} from the exact coverage`,
        failures: bad ? [`${bad} pixels off by more than 6 levels, first at ${first}`] : [],
    };
}

/** Compares where two scenes are more than half covered, by alpha. A few edge pixels may differ. */
function checkCoverage(a, b, limit = 40) {
    let differ = 0;
    let inside = 0;
    let at = '';

    for (let i = 3; i < a.length; i += 4) {
        if (b[i] > 127) inside++;
        if (a[i] > 127 === b[i] > 127) continue;
        differ++;
        at ||= `${(i >> 2) % W},${Math.floor((i >> 2) / W)}`;
    }

    return {
        note: `${differ} of ${inside} covered pixels differ`,
        at,
        failures: differ > limit ? [`${differ} pixels differ in coverage (first at ${at})`] : [],
    };
}

function checkSame(a, b, tolerance) {
    let max = 0;
    let over = 0;

    for (let i = 0; i < a.length; i++) {
        const d = Math.abs(a[i] - b[i]);

        max = Math.max(max, d);
        if (d > tolerance) over++;
    }

    let at = '';

    for (let i = 0; i < a.length && !at; i++)
        if (Math.abs(a[i] - b[i]) > tolerance) at = `${(i >> 2) % W},${Math.floor((i >> 2) / W)}`;

    return {
        note: `max diff ${max}`,
        at,
        failures: over ? [`${over} channels differ by more than ${tolerance} (max ${max}, first at ${at})`] : [],
    };
}

window.renderCases = async ({ only, png }) => {
    const r = await renderer();
    const out = [];

    for (const [name, make] of Object.entries(cases)) {
        if (only && !name.includes(only)) continue;
        const c = make();
        if (c.warm) await draw(c.scene, c.screen);
        draws.count = 0;
        const px = await draw(c.scene, c.screen);
        const calls = draws.count;
        let res;

        if (c.kind === 'alpha') res = checkAlpha(px, c.alpha, c.min);
        else if (c.kind === 'interior') res = checkInterior(px, c.hit, c.scale);
        else if (c.kind === 'exact') res = checkExact(px, c.hit, c.scale);
        else if (c.kind === 'none') res = { note: 'compared between renderers', failures: [] };
        else if (c.kind === 'coverage') {
            res = checkCoverage(px, await draw(c.ref), c.limit);
            if (png && res.at) out.push({ name: `${name}-ref`, failures: [], raw: '', png: toPng(await draw(c.ref)) });
        } else {
            draws.count = 0;
            const ref = await draw(c.ref);

            res = checkSame(px, ref, c.tolerance);
            if (c.counts) res.note += `, ${calls} draw calls batched, ${draws.count} unbatched`;
            if (png) out.push({ name: `${name}-ref`, failures: [], raw: '', png: toPng(ref) });
            if (png && res.at)
                out.push({ name: `${name}-zoom`, failures: [], raw: '', png: zoomPair(px, ref, res.at) });
        }
        out.push({ name, ...res, raw: toBase64(px), png: png ? toPng(px) : null });
        c.scene.destroy();
        c.ref?.destroy();
    }

    const label = r.type !== 1 ? 'WebGPU' : r.context.webGLVersion === 1 ? 'WebGL1' : 'WebGL2';

    return { renderer: label, name: r.name, cases: out };
};

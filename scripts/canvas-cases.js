/*
 * Browser half of scripts/check-canvas.mjs: the scenes. It runs as a module in headless Chrome
 * against the built library. Every scene is built twice and drawn once on Pixi's WebGL renderer and
 * once on its Canvas renderer, over the same opaque background, and the two pictures are compared.
 *
 * A case is { tier, scene }. `tier` is the row of the support table the case belongs to:
 *  - 'works': the Canvas picture matches the shader within the tight tolerance.
 *  - 'degrades': Canvas 2D has no exact equivalent, so the picture is close and the tolerance loose.
 * The tolerances live in check-canvas.mjs.
 */

import { enableCanvas } from '/packages/pixi-silk/dist/canvas.js';
import { Glow, neon } from '/packages/pixi-silk/dist/glow.js';
import {
    along,
    conic,
    enableSilkBatching,
    linear,
    mesh,
    radial,
    SilkGraphics,
} from '/packages/pixi-silk/dist/index.js';
import { drawText, SilkText } from '/packages/pixi-silk/dist/text.js';
import { SilkButton } from '/packages/pixi-silk/dist/ui/SilkButton.js';
import { Application, Container } from '/packages/pixi-silk/node_modules/pixi.js/dist/pixi.mjs';

const W = 256;
const H = 256;
const BACKGROUND = 0x1b1f27;
const FONT = 'Helvetica, Arial, sans-serif';

/** One SilkGraphics drawn by `fn`, as a scene. */
const one = (fn) => () => {
    const g = new SilkGraphics();

    fn(g);

    return g;
};

const wave = (n, x0, x1, y, amp, turns) => {
    const pts = [];

    for (let i = 0; i <= n; i++) {
        const t = i / n;

        pts.push(x0 + (x1 - x0) * t, y + Math.sin(t * Math.PI * 2 * turns) * amp);
    }

    return pts;
};

const cases = {
    // ------------------------------------------------------------------------------- shapes
    rects: {
        tier: 'works',
        scene: one((g) => {
            g.rect(12, 12, 100, 60).fill(0xff5a5f);
            g.roundRect(128, 12, 116, 60, 18).fill(0x3ddc97);
            g.roundRect(12, 88, 100, 70, [30, 6, 34, 0]).fill(0x5ac8fa);
            g.pill(128, 88, 116, 40).fill(0xffd60a);
            g.roundRect(128, 140, 116, 104, 40, 1).fill(0xbf5af2);
            g.roundRect(12, 174, 100, 70, 24, 0.6).fill(0xff9f0a);
        }),
    },
    'round-shapes': {
        tier: 'works',
        scene: one((g) => {
            g.circle(50, 50, 36).fill(0x0a84ff);
            g.ellipse(160, 50, 70, 30).fill(0x30d158);
            g.heart(52, 140, 72, 0.2).fill(0xff375f);
            g.star(150, 140, 5, 44, 20, 0, 4).fill(0xffd60a);
            g.regularPoly(216, 140, 26, 6, 0.2, 5).fill(0x64d2ff);
            g.triangle(20, 240, 100, 240, 60, 190, 8).fill(0xbf5af2);
            g.regularPoly(150, 216, 30, 3).fill(0xff9f0a);
            g.star(216, 216, 8, 30, 22).fill(0xffffff);
        }),
    },
    'arcs-sectors': {
        tier: 'works',
        scene: one((g) => {
            g.arc(64, 64, 44, -2.4, 1.2).stroke({ width: 14, color: 0x0a84ff, cap: 'round' });
            g.arc(64, 64, 22, 0.4, 4.4).stroke({ width: 8, color: 0xff9f0a, cap: 'butt' });
            g.sector(190, 64, 50, -0.6, 2.2).fill(0x30d158);
            g.sector(64, 190, 52, 0.3, 4.6, 26, 6).fill(0xff375f);
            g.sector(190, 190, 52, -1.2, 1.9, 34).fill(0xbf5af2);
            g.arcSweep(190, 190, 20, 0, Math.PI * 2).stroke({ width: 6, color: 0xffffff });
        }),
    },
    paths: {
        tier: 'works',
        scene: one((g) => {
            g.moveTo(20, 100).bezierCurveTo(40, 10, 110, 10, 120, 80).quadraticCurveTo(90, 130, 20, 100).closePath();
            g.fill(0x5e5ce6);
            g.poly([150, 20, 236, 40, 220, 110, 170, 120, 140, 70]).fill(0x30d158);
            // a frame with a hole, even-odd
            g.svgPath('M 20 150 H 120 V 240 H 20 Z M 44 172 H 96 V 218 H 44 Z').fill(0xff9f0a);
            g.area(wave(24, 140, 240, 170, 16, 1.5), 240, { smooth: 'monotone' }).fill(0x64d2ff);
        }),
    },
    // ------------------------------------------------------------------------------ strokes
    'stroke-align': {
        tier: 'works',
        scene: one((g) => {
            const kinds = ['inside', 'center', 'outside'];

            kinds.forEach((alignment, i) => {
                const x = 14 + i * 82;

                g.roundRect(x + 6, 16, 56, 56, 14).fill(0x2c3442);
                g.roundRect(x + 6, 16, 56, 56, 14).stroke({ width: 10, color: 0xff9f0a, alpha: 0.8, alignment });
                g.circle(x + 34, 128, 28).fill(0x2c3442);
                g.circle(x + 34, 128, 28).stroke({ width: 10, color: 0x64d2ff, alpha: 0.8, alignment });
                g.star(x + 34, 212, 5, 30, 14).fill(0x2c3442);
                g.star(x + 34, 212, 5, 30, 14).stroke({ width: 6, color: 0xff375f, alignment, join: 'miter' });
            });
        }),
    },
    'joins-caps': {
        tier: 'works',
        scene: one((g) => {
            ['miter', 'bevel', 'round'].forEach((join, i) => {
                g.polyline([20 + i * 80, 70, 50 + i * 80, 20, 80 + i * 80, 70]).stroke({
                    width: 14,
                    color: 0x0a84ff,
                    join,
                });
            });
            ['butt', 'round', 'square'].forEach((cap, i) => {
                g.line(30, 110 + i * 28, 226, 110 + i * 28).stroke({ width: 14, color: 0x30d158, cap });
            });
            g.polyline([30, 200, 80, 240, 130, 200, 180, 240, 226, 200], { closed: true }).stroke({
                width: 8,
                color: 0xffd60a,
                join: 'miter',
            });
        }),
    },
    curves: {
        tier: 'works',
        scene: one((g) => {
            g.polyline(wave(48, 16, 240, 50, 26, 2.5)).stroke({
                width: 6,
                color: 0xff375f,
                cap: 'round',
                join: 'round',
            });
            g.moveTo(20, 120)
                .bezierCurveTo(80, 60, 160, 200, 236, 120)
                .stroke({ width: 10, color: 0x64d2ff, cap: 'round' });
            g.moveTo(30, 200)
                .quadraticCurveTo(128, 130, 226, 200)
                .quadraticCurveTo(128, 270, 30, 200)
                .closePath()
                .stroke({ width: 5, color: 0xffd60a });
        }),
    },
    dashes: {
        tier: 'works',
        scene: one((g) => {
            g.roundRect(16, 16, 100, 70, 16).stroke({ width: 4, color: 0xffffff, dash: [12, 6] });
            g.circle(186, 52, 36).stroke({ width: 5, color: 0x64d2ff, dash: [10, 8], cap: 'round' });
            g.polyline(wave(40, 16, 240, 130, 18, 2)).stroke({ width: 4, color: 0xffd60a, dash: [14, 8] });
            g.line(16, 180, 240, 180).stroke({ width: 8, color: 0x30d158, dash: [0, 16], cap: 'round' });
            g.line(16, 210, 240, 210).stroke({ width: 6, color: 0xff375f, dash: [18, 10], dashOffset: 9 });
            g.arc(128, 300, 70, -2.6, -0.5).stroke({ width: 6, color: 0xbf5af2, dash: [10, 6] });
        }),
    },
    taper: {
        tier: 'works',
        scene: one((g) => {
            g.polyline(wave(40, 16, 240, 60, 30, 1.5)).stroke({ width: [2, 18], color: 0x0a84ff, cap: 'round' });
            g.polyline([20, 150, 236, 130]).stroke({ width: [20, 2], color: 0xff9f0a, cap: 'round' });
            g.polyline([20, 190, 90, 230, 160, 190, 236, 230]).stroke({
                width: [3, 12, 3, 12],
                color: 0x30d158,
                cap: 'round',
            });
            g.polyline([20, 100, 236, 100]).stroke({ width: [4, 14], color: 0xffffff, dash: [16, 10], cap: 'round' });
        }),
    },
    // ---------------------------------------------------------------------------- gradients
    'gradient-linear': {
        tier: 'works',
        scene: one((g) => {
            g.roundRect(12, 12, 232, 70, 16).fill(linear([0xff375f, 0x0a84ff], { from: [0, 0], to: [1, 0] }));
            g.roundRect(12, 94, 110, 70, 16).fill(linear([0xffd60a, 0x30d158, 0x5e5ce6]));
            g.roundRect(134, 94, 110, 70, 16).fill(linear([0xffffff, [0xffffff, 0]], { from: [0, 0], to: [1, 1] }));
            g.roundRect(12, 176, 232, 68, 16).fill(
                linear([0x000000, 0xffffff], { from: [0, 0], to: [1, 0], space: 'srgb' }),
            );
        }),
    },
    'gradient-radial': {
        tier: 'works',
        scene: one((g) => {
            g.circle(68, 68, 56).fill(radial([0xffffff, 0x5e5ce6, 0x000000]));
            g.rect(136, 12, 108, 112).fill(radial([0xffd60a, 0xff375f], { center: [0.3, 0.3], radius: 0.6 }));
            g.ellipse(128, 190, 110, 50).fill(radial([0x30d158, [0x30d158, 0]], { innerRadius: 0.2 }));
        }),
    },
    'gradient-conic': {
        tier: 'works',
        scene: one((g) => {
            g.circle(68, 68, 56).fill(conic([0xff375f, 0xffd60a, 0x30d158, 0x0a84ff, 0xff375f]));
            g.roundRect(136, 12, 108, 112, 20).fill(conic([0x000000, 0xffffff]));
            g.arc(128, 190, 46, -2.6, 0.8).stroke({
                width: 16,
                cap: 'round',
                gradient: conic([0x64d2ff, 0xbf5af2]),
            });
        }),
    },
    'gradient-extend': {
        tier: 'works',
        scene: one((g) => {
            g.rect(12, 12, 232, 70).fill(
                linear([0xff9f0a, 0x5e5ce6], { from: [0, 0], to: [0.2, 0], extend: 'repeat' }),
            );
            g.rect(12, 94, 232, 70).fill(
                linear([0x30d158, 0x000000], { from: [0, 0], to: [0.15, 0.3], extend: 'reflect' }),
            );
            g.rect(12, 176, 232, 68).fill(radial([0xffffff, 0x0a84ff], { radius: 0.12, extend: 'reflect' }));
        }),
    },
    'gradient-mesh': {
        tier: 'degrades',
        scene: one((g) => {
            g.roundRect(12, 12, 232, 232, 24).fill(
                mesh(3, 3, [0xff375f, 0xffd60a, 0x30d158, 0xbf5af2, 0xffffff, 0x64d2ff, 0x5e5ce6, 0x0a84ff, 0x000000]),
            );
        }),
    },
    'gradient-stroke': {
        tier: 'works',
        scene: one((g) => {
            g.roundRect(20, 20, 216, 90, 24).stroke({
                width: 12,
                gradient: linear([0xff375f, 0x0a84ff], { from: [0, 0], to: [1, 0] }),
            });
            g.circle(128, 180, 50).stroke({ width: 14, gradient: conic([0xffd60a, 0xff375f, 0xffd60a]) });
        }),
    },
    'gradient-along': {
        tier: 'degrades',
        scene: one((g) => {
            g.polyline(wave(48, 16, 240, 60, 30, 2)).stroke({
                width: 10,
                cap: 'round',
                gradient: along([0xff375f, 0xffd60a, 0x30d158]),
            });
            g.arc(128, 180, 54, -3.4, 0.3).stroke({ width: 14, cap: 'round', gradient: along([0x64d2ff, 0xbf5af2]) });
        }),
    },
    // ------------------------------------------------------------------------------ effects
    blur: {
        tier: 'works',
        scene: one((g) => {
            g.circle(64, 64, 34).fill({ color: 0x0a84ff, blur: 8 });
            g.roundRect(128, 24, 104, 80, 18).fill({ color: 0xff375f, blur: 4 });
            g.star(64, 184, 5, 44, 20).fill({ color: 0xffd60a, blur: 3 });
            g.polyline(wave(30, 128, 240, 184, 24, 1.5)).stroke({ width: 8, color: 0x30d158, blur: 3, cap: 'round' });
        }),
    },
    shadow: {
        tier: 'works',
        scene: one((g) => {
            g.rect(0, 0, W, H).fill(0xe8ecf2);
            g.roundRect(34, 46, 188, 76, 18).fill({ color: 0x000000, alpha: 0.35, blur: 10 });
            g.roundRect(30, 30, 188, 76, 18).fill(0xffffff);
            g.roundRect(30, 150, 188, 76, 18).fill({ color: 0x0a84ff, alpha: 0.6, blur: 8, spread: 6 });
            g.roundRect(30, 150, 188, 76, 18).fill(0x0a84ff);
        }),
    },
    'blur-gradient': {
        tier: 'degrades',
        scene: one((g) => {
            g.roundRect(30, 30, 196, 80, 24).fill({
                gradient: linear([0xff375f, 0x0a84ff], { from: [0, 0], to: [1, 0] }),
                blur: 8,
            });
            g.circle(128, 180, 44).stroke({ width: 10, gradient: conic([0xffd60a, 0xff375f, 0xffd60a]), blur: 4 });
        }),
    },
    'blur-progressive': {
        tier: 'degrades',
        scene: one((g) => {
            g.roundRect(30, 20, 196, 100, 20).fill({ color: 0x64d2ff, blur: { from: 0, to: 14 } });
            g.roundRect(30, 140, 196, 96, 20).fill({ color: 0xff9f0a, blur: { from: 10, to: 0, angle: 0 } });
        }),
    },
    'inner-shadow': {
        tier: 'works',
        scene: one((g) => {
            g.roundRect(20, 20, 216, 96, 24).fill({
                color: 0x5e5ce6,
                innerShadow: { x: 4, y: 6, blur: 6, color: 0x000000, alpha: 0.6 },
            });
            g.circle(74, 186, 50).fill({
                color: 0xe8ecf2,
                innerShadow: [
                    { x: 0, y: 4, blur: 5, alpha: 0.5 },
                    { x: 0, y: -3, blur: 3, color: 0xffffff, alpha: 0.9 },
                ],
            });
            g.star(190, 186, 5, 48, 24).fill({
                color: 0xffd60a,
                innerShadow: { blur: 4, spread: 3, color: 0xff375f },
            });
        }),
    },
    'blend-add': {
        tier: 'works',
        scene: one((g) => {
            g.circle(100, 104, 60).fill({ color: 0xff0000, blend: 'add' });
            g.circle(156, 104, 60).fill({ color: 0x00ff00, blend: 'add' });
            g.circle(128, 152, 60).fill({ color: 0x0000ff, blend: 'add' });
            g.circle(128, 128, 90).fill({ color: 0xffffff, alpha: 0.25, blur: 10, blend: 'add' });
        }),
    },
    // --------------------------------------------------------------------- shape operations
    'ops-fill': {
        tier: 'works',
        scene: one((g) => {
            ['union', 'subtract', 'intersect', 'exclude'].forEach((op, i) => {
                const x = 64 + (i % 2) * 128;
                const y = 64 + (i >> 1) * 128;

                g.circle(x - 18, y, 34)
                    .roundRect(x - 10, y - 34, 56, 68, 12)
                    .fill({ color: [0xff375f, 0x30d158, 0x0a84ff, 0xffd60a][i], alpha: 0.85, op });
            });
        }),
    },
    'ops-stroke': {
        tier: 'works',
        scene: one((g) => {
            ['union', 'subtract', 'intersect', 'exclude'].forEach((op, i) => {
                const x = 64 + (i % 2) * 128;
                const y = 64 + (i >> 1) * 128;

                g.circle(x - 18, y, 34)
                    .roundRect(x - 10, y - 34, 56, 68, 12)
                    .stroke({ color: 0xffffff, width: 5, op });
            });
        }),
    },
    'ops-nested': {
        tier: 'works',
        scene: one((g) => {
            g.boolean(
                'subtract',
                (s) =>
                    s.boolean(
                        'union',
                        (a) => a.circle(96, 110, 64),
                        (b) => b.roundRect(96, 60, 120, 100, 20),
                    ),
                (s) => s.star(128, 110, 5, 44, 20),
            ).fill({ color: 0xbf5af2, blur: 0 });
            g.circle(80, 210, 30)
                .circle(120, 210, 30)
                .circle(160, 210, 30)
                .fill({ color: 0xffffff, alpha: 0.5, union: true });
        }),
    },
    'ops-effects': {
        tier: 'works',
        scene: one((g) => {
            g.circle(100, 80, 50).roundRect(110, 50, 110, 60, 16).fill({ color: 0x30d158, op: 'subtract', blur: 4 });
            g.circle(100, 190, 44)
                .circle(160, 190, 44)
                .fill({
                    color: 0xe8ecf2,
                    op: 'union',
                    innerShadow: { x: 3, y: 4, blur: 4, alpha: 0.6 },
                });
        }),
    },
    // ----------------------------------------------------------------------- object state
    transforms: {
        tier: 'works',
        scene: () => {
            const root = new Container();
            const a = new SilkGraphics();
            const b = new SilkGraphics();
            const c = new SilkGraphics();

            a.roundRect(-50, -30, 100, 60, 14)
                .fill(linear([0xff375f, 0xffd60a]))
                .stroke({ width: 4, color: 0xffffff });
            a.position.set(80, 70);
            a.rotation = 0.5;
            a.scale.set(1.2, 0.9);
            b.circle(0, 0, 40).fill(0x0a84ff);
            b.star(0, 0, 5, 30, 14).fill(0xffffff);
            b.position.set(184, 80);
            b.alpha = 0.5;
            c.roundRect(-60, -34, 120, 68, 20)
                .fill(0xffffff)
                .stroke({ width: 6, color: 0xcccccc, alignment: 'inside' });
            c.position.set(128, 188);
            c.tint = 0x30d158;
            c.skew.set(0.3, 0);
            g2(root, a, b, c);

            return root;
        },
    },
    // a SilkGraphics as a mask: Pixi's stencil on WebGL, a clip path on Canvas
    mask: {
        tier: 'degrades',
        scene: () => {
            const root = new Container();
            const content = new SilkGraphics();
            const clip = new SilkGraphics();

            content.rect(0, 0, W, H).fill(linear([0xff375f, 0x0a84ff], { from: [0, 0], to: [1, 1] }));
            content.circle(128, 128, 60).fill(0xffd60a);
            clip.roundRect(40, 50, 176, 130, 36).fill(0xffffff);
            clip.circle(200, 200, 36).fill(0xffffff);
            content.mask = clip;
            g2(root, content, clip);

            return root;
        },
    },
    // --------------------------------------------------------------------------------- text
    text: {
        tier: 'degrades',
        scene: () => {
            const root = new Container();
            const title = new SilkText({
                text: 'Silk Type',
                fontFamily: FONT,
                fontSize: 44,
                fontWeight: 700,
                fill: 0xffffff,
            });
            const body = new SilkText({
                text: 'Text is drawn with fillText on Canvas, from the same layout.',
                fontFamily: FONT,
                fontSize: 16,
                fill: 0xc7ccd6,
                wordWrap: true,
                wordWrapWidth: 220,
            });
            const grad = new SilkText({
                text: 'Ramp',
                fontFamily: FONT,
                fontSize: 56,
                fontWeight: 800,
                fill: linear([0xffd60a, 0xff375f]),
            });

            title.position.set(14, 10);
            body.position.set(14, 70);
            grad.position.set(14, 150);
            g2(root, title, body, grad);

            return root;
        },
    },
    'text-effects': {
        tier: 'degrades',
        scene: () => {
            const root = new Container();
            const a = new SilkText({
                text: 'WIN 1,250',
                fontFamily: FONT,
                fontSize: 40,
                fontWeight: 800,
                fill: 0xffe08a,
                outline: { width: 3, color: 0x3a1d00 },
                shadow: { color: 0x000000, alpha: 0.6, blur: 6, offsetX: 0, offsetY: 4 },
            });
            const b = new SilkText({
                text: 'Shadow',
                fontFamily: FONT,
                fontSize: 44,
                fontWeight: 700,
                fill: 0xffffff,
                shadow: { color: 0x0a84ff, blur: 8 },
            });
            const g = new SilkGraphics();

            a.position.set(12, 20);
            b.position.set(12, 90);
            drawText(g, 'drawText', 14, 170, { fontFamily: FONT, fontSize: 40, fontWeight: 700 }).fill(
                linear([0x64d2ff, 0xbf5af2], { from: [0, 0], to: [1, 0] }),
            );
            g2(root, a, b, g);

            return root;
        },
    },
    // ---------------------------------------------------------------------------------- kits
    button: {
        tier: 'degrades',
        scene: () => {
            const root = new Container();
            const a = new SilkButton({ label: 'Continue', width: 160, height: 52, ticker: null });
            const b = new SilkButton({ label: 'Squircle', shape: 'squircle', width: 160, height: 60, ticker: null });

            a.position.set(128, 70);
            b.position.set(128, 170);
            // settle the appear animation by hand
            for (const button of [a, b]) for (let i = 0; i < 240 && button.tick(1 / 60); i++);
            g2(root, a, b);

            return root;
        },
    },
    glow: {
        tier: 'degrades',
        scene: () => {
            const root = new Container();
            const glow = new Glow({ draw: (g) => g.roundRect(-70, -40, 140, 80, 24), layers: neon(0xff3df5) });

            glow.position.set(128, 128);
            root.addChild(glow);

            return root;
        },
    },
};

function g2(root, ...children) {
    root.addChild(...children);
}

/** A scene with many objects of every common kind, for the frame cost numbers. */
function busyScene(count) {
    const root = new Container();
    const fills = [0xff375f, 0x30d158, 0x0a84ff, 0xffd60a, 0xbf5af2, 0x64d2ff];
    const grad = linear([0xff375f, 0x0a84ff]);
    let seed = 7;
    const rnd = () => {
        seed = (seed * 16807) % 2147483647;

        return seed / 2147483647;
    };

    for (let i = 0; i < count; i++) {
        const g = new SilkGraphics();
        const kind = i % 5;
        const color = fills[i % fills.length];

        if (kind === 0) g.roundRect(-28, -18, 56, 36, 10).fill(color).stroke({ width: 2, color: 0xffffff });
        else if (kind === 1) g.circle(0, 0, 18).fill(grad);
        else if (kind === 2) g.star(0, 0, 5, 20, 9).fill(color);
        else if (kind === 3) g.arc(0, 0, 18, -2, 2).stroke({ width: 6, color, cap: 'round' });
        else g.roundRect(-24, -16, 48, 32, 12, 1).fill({ color, alpha: 0.8 });
        g.position.set(rnd() * 1024, rnd() * 768);
        g.rotation = rnd() * 6.28;
        root.addChild(g);
    }

    return root;
}

/** The same count of objects, a fifth of them with a blurred shadow under the shape. */
function busyEffects(count) {
    const root = busyScene(count);

    root.children.forEach((child, i) => {
        if (i % 5 !== 0) return;
        child.clear();
        child.roundRect(-28, -14, 56, 36, 10).fill({ color: 0x000000, alpha: 0.5, blur: 6 });
        child.roundRect(-28, -18, 56, 36, 10).fill(0xffffff);
    });

    return root;
}

let apps = null;

async function start() {
    if (apps) return apps;
    enableCanvas();
    const make = async (preference, width, height) => {
        const app = new Application();

        await app.init({
            preference,
            width,
            height,
            background: BACKGROUND,
            antialias: false,
            resolution: 1,
            autoStart: false,
        });

        return app;
    };

    apps = { webgl: await make('webgl', W, H), canvas: await make('canvas', W, H) };

    return apps;
}

function grab(app) {
    const c = document.createElement('canvas');

    c.width = app.canvas.width;
    c.height = app.canvas.height;
    const ctx = c.getContext('2d', { willReadFrequently: true });

    ctx.drawImage(app.canvas, 0, 0);

    return { px: ctx.getImageData(0, 0, c.width, c.height).data, canvas: c };
}

/**
 * Renders a scene and reads it back. With `again`, it then renders two more frames and reads
 * those too: by then the Canvas pipe copies blurred and combined items from their kept pictures.
 */
function read(app, scene, again = false) {
    const root = new Container();

    root.addChild(scene);
    app.renderer.render({ container: root });
    const first = grab(app);
    let kept = null;

    if (again) {
        app.renderer.render({ container: root });
        app.renderer.render({ container: root });
        kept = grab(app);
    }
    root.removeChild(scene);
    scene.destroy({ children: true });

    return { ...first, kept };
}

const b64 = (bytes) => {
    let s = '';

    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));

    return btoa(s);
};

/** One picture for the eye: WebGL, Canvas, and their difference four times stronger. */
function sheet(a, b) {
    const c = document.createElement('canvas');

    c.width = W * 3 + 8;
    c.height = H;
    const ctx = c.getContext('2d');
    const diff = ctx.createImageData(W, H);

    for (let i = 0; i < a.px.length; i += 4) {
        for (let k = 0; k < 3; k++) diff.data[i + k] = Math.min(255, Math.abs(a.px[i + k] - b.px[i + k]) * 4);
        diff.data[i + 3] = 255;
    }
    ctx.fillStyle = '#f0f';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(a.canvas, 0, 0);
    ctx.drawImage(b.canvas, W + 4, 0);
    ctx.putImageData(diff, 2 * W + 8, 0);

    return c.toDataURL('image/png').split(',')[1];
}

/** Draws every case on both renderers. Returns the raw pixels of each, and PNGs on request. */
window.canvasCases = async ({ only, png }) => {
    const { webgl, canvas } = await start();
    const out = [];

    // fonts first: both renderers must measure the same face
    await document.fonts.ready;
    for (const [name, c] of Object.entries(cases)) {
        if (only && !name.includes(only)) continue;
        const a = read(webgl, c.scene());
        const b = read(canvas, c.scene(), true);
        let keptDiff = 0;

        for (let i = 0; i < b.px.length; i++) keptDiff = Math.max(keptDiff, Math.abs(b.px[i] - b.kept.px[i]));
        out.push({
            name,
            tier: c.tier,
            keptDiff,
            webgl: b64(a.px),
            canvas: b64(b.px),
            ...(png && { sheet: sheet(a, b) }),
        });
    }

    return { renderers: [webgl.renderer.name, canvas.renderer.name], width: W, height: H, cases: out };
};

/**
 * Median milliseconds per frame of a busy scene on each renderer. `plain` and `effects` turn every
 * object each frame, as a game does. In `effects-still` nothing moves, as in a screen of cards.
 * WebGL runs twice: one draw call per object, then with `enableSilkBatching()`.
 */
window.canvasBench = async ({ count = 2000, frames = 90 } = {}) => {
    const report = {};
    const scenes = [
        ['plain', busyScene, true],
        ['effects', busyEffects, true],
        ['effects-still', busyEffects, false],
    ];
    const run = async (label, build, moving, preference, name) => {
        const app = new Application();

        await app.init({
            preference,
            width: 1024,
            height: 768,
            background: BACKGROUND,
            antialias: false,
            resolution: 1,
            autoStart: false,
        });
        document.body.appendChild(app.canvas);
        const scene = build(count);
        const gl = app.renderer.gl;
        const probe = new Uint8Array(4);
        const times = [];

        app.stage.addChild(scene);
        for (let f = 0; f < frames + 10; f++) {
            if (moving) for (const child of scene.children) child.rotation += 0.02;
            const t0 = performance.now();

            app.renderer.render({ container: app.stage });
            // wait for the pixels, or the time only covers queueing the commands
            if (gl) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, probe);
            else app.canvas.getContext('2d').getImageData(0, 0, 1, 1);
            if (f >= 10) times.push(performance.now() - t0);
            await new Promise((done) => requestAnimationFrame(done));
        }
        times.sort((x, y) => x - y);
        report[`${label} ${name ?? app.renderer.name}`] = {
            median: times[times.length >> 1],
            p90: times[Math.floor(times.length * 0.9)],
        };
        app.canvas.remove();
        app.destroy(true, { children: true });
    };

    enableCanvas();
    for (const [label, build, moving] of scenes) {
        await run(label, build, moving, 'webgl');
        await run(label, build, moving, 'canvas');
    }
    // batching cannot be turned off again, so it runs last
    enableSilkBatching();
    for (const [label, build, moving] of scenes) await run(label, build, moving, 'webgl', 'webgl batched');

    return { count, frames, report };
};

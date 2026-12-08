#!/usr/bin/env node
/**
 * Draws the same scenes on Pixi's WebGL renderer and on its Canvas renderer in headless Chrome and
 * reports how far the two pictures are apart, scene by scene. The shader is the reference: the
 * Canvas pipe of `pixi-silk/canvas` redraws the same instance records with Canvas 2D.
 *
 * usage: pnpm build && node scripts/check-canvas.mjs [--out=dir] [--only=name] [--bench] [--count=2000]
 *
 * Per scene, over the 256 x 256 picture on an opaque background:
 *  - `mean`: mean absolute difference of the colour channels, in 8-bit steps.
 *  - `off`: share of pixels where a channel differs by more than 32 steps.
 * The two rasterisers place anti-aliased edges a fraction of a pixel apart, which alone gives a
 * mean near 0.5 on a scene full of edges. The tolerances by tier:
 *  - works: mean <= 1.5 and off <= 1.5 %.
 *  - degrades: mean <= 6 and off <= 12 %. Canvas 2D has no exact equivalent for these (text is
 *    drawn by the browser's font rasteriser, mesh and path gradients are approximated).
 * Every scene is drawn three times on Canvas. From the second frame on, blurred and combined
 * items are copied from their kept pictures, which must give the picture of the first frame.
 * `--out` writes one picture per scene: WebGL, Canvas, and their difference four times stronger. `--bench` skips the comparison
 * and prints the frame cost of a busy scene on both renderers.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(
    process.argv.slice(2).map((a) => {
        const [k, v = 'true'] = a.replace(/^--/, '').split('=');

        return [k, v];
    }),
);
const out = args.out ? resolve(args.out) : null;
const TOLERANCE = { works: { mean: 1.5, off: 0.015 }, degrades: { mean: 6, off: 0.12 } };

const page = /* html */ `<!doctype html>
<meta charset="utf-8">
<title>canvas check</title>
<script type="importmap">
{ "imports": { "pixi.js": "/packages/pixi-silk/node_modules/pixi.js/dist/pixi.mjs" } }
</script>
<script type="module" src="/scripts/canvas-cases.js"></script>`;
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.map': 'application/json' };

const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');

    if (url.pathname === '/') {
        res.setHeader('content-type', 'text/html');
        res.end(page);

        return;
    }
    try {
        const file = join(root, decodeURIComponent(url.pathname));

        if (!file.startsWith(root)) throw new Error('outside');
        res.setHeader('content-type', types[extname(file)] ?? 'application/octet-stream');
        res.end(readFileSync(file));
    } catch {
        res.statusCode = 404;
        res.end();
    }
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const { port } = server.address();
const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
    args: process.env.CHROME_ARGS
        ? process.env.CHROME_ARGS.split(/\s+/).filter(Boolean)
        : ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'],
});
const tab = await browser.newPage({ viewport: { width: 1100, height: 900 } });
const errors = [];
let failed = 0;

tab.on('pageerror', (e) => errors.push(e.message));
tab.on('console', (m) => {
    if (m.type() === 'error' && !/favicon|404/.test(m.text())) errors.push(m.text());
});
await tab.goto(`http://127.0.0.1:${port}/`);
await tab.waitForFunction(() => window.canvasCases, null, { timeout: 20000 });

if (args.bench) {
    const { count, report } = await tab.evaluate((count) => window.canvasBench({ count }), Number(args.count ?? 2000));

    console.log(`check-canvas: frame cost, ${count} objects at 1024 x 768 (ms per frame, median and p90)`);
    for (const [name, t] of Object.entries(report)) {
        console.log(`  ${name.padEnd(28)} ${t.median.toFixed(2).padStart(7)} ${t.p90.toFixed(2).padStart(7)}`);
    }
} else {
    const report = await tab.evaluate(({ only, png }) => window.canvasCases({ only, png }), {
        only: args.only ?? null,
        png: out !== null,
    });

    console.log(`check-canvas: ${report.renderers.join(' vs ')}`);
    if (report.renderers[1] !== 'canvas') {
        console.log('  FAIL the second renderer is not the Canvas renderer');
        failed++;
    }
    for (const c of report.cases) {
        const a = Buffer.from(c.webgl, 'base64');
        const b = Buffer.from(c.canvas, 'base64');
        const pixels = a.length / 4;
        let sum = 0;
        let off = 0;
        let max = 0;
        let ink = 0;

        for (let i = 0; i < a.length; i += 4) {
            const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));

            sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
            if (d > 32) off++;
            max = Math.max(max, d);
            // the background is the first pixel of the reference
            if (a[i] !== a[0] || a[i + 1] !== a[1] || a[i + 2] !== a[2]) ink++;
        }
        const mean = sum / (pixels * 3);
        const tol = TOLERANCE[c.tier];
        // the kept picture of a still item must be the picture it was drawn with
        const ok = ink > 0 && mean <= tol.mean && off / pixels <= tol.off && c.keptDiff <= 2;

        if (!ok) failed++;
        console.log(
            `  ${ok ? 'ok  ' : 'FAIL'} ${c.name.padEnd(18)} ${c.tier.padEnd(8)} mean ${mean.toFixed(2).padStart(5)}  off ${((100 * off) / pixels).toFixed(2).padStart(5)} %  max ${String(max).padStart(3)}${ink ? '' : '  (the reference is empty)'}${c.keptDiff > 2 ? `  (kept picture differs by ${c.keptDiff})` : ''}`,
        );
        if (out) {
            mkdirSync(out, { recursive: true });
            writeFileSync(join(out, `${c.name}.png`), Buffer.from(c.sheet, 'base64'));
        }
    }
}
for (const e of errors) console.log(`  error ${e}`);
if (errors.length) failed++;
await browser.close();
server.close();
process.exit(failed ? 1 : 0);

// Record the scenes in scenes.mjs: Chrome, canvas.captureStream + MediaRecorder, then ffmpeg.
//
//   pnpm --filter @pixi-silk/readme-media capture                 every scene
//   pnpm --filter @pixi-silk/readme-media capture hero rings      just these
//   ... capture --still                                           one PNG per scene, no video
//   ... capture --no-gif                                          MP4 only
//   ... capture --encode-only                                     GIFs again from out/*.mp4
//
// Writes out/<name>.mp4 (twice the frame size, 60 fps) and ../../.github/media/<name>.gif.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { SCENES } from './scenes.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const OUT = join(here, 'out');
const GIFS = join(here, '../../.github/media');
const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const GIF_WIDTH = Number(process.env.GIF_WIDTH ?? 640);
const GIF_FPS = Number(process.env.GIF_FPS ?? 20);

const names = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const still = process.argv.includes('--still');
const gif = !process.argv.includes('--no-gif');
const encodeOnly = process.argv.includes('--encode-only');
const todo = names.length ? SCENES.filter((s) => names.includes(s.name)) : SCENES;
const unknown = names.filter((n) => !SCENES.some((s) => s.name === n));

if (unknown.length) throw new Error(`Unknown scene(s): ${unknown.join(', ')}. See scenes.mjs.`);
mkdirSync(OUT, { recursive: true });
mkdirSync(GIFS, { recursive: true });

const ffmpeg = (args) => {
    const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' });

    if (r.status !== 0) throw new Error(`ffmpeg failed: ${args.join(' ')}`);
};
const encodeGif = (s, mp4) => {
    const filter = `fps=${s.gif?.fps ?? GIF_FPS},scale=${s.gif?.width ?? GIF_WIDTH}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=192:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`;

    ffmpeg(['-i', mp4, '-vf', filter, '-loop', '0', join(GIFS, `${s.name}.gif`)]);
};

if (encodeOnly) {
    for (const s of todo) encodeGif(s, join(OUT, `${s.name}.mp4`));
    console.log(`re-encoded ${todo.length} GIF(s)`);
    process.exit(0);
}

const server = await createServer({
    configFile: join(here, 'vite.config.mjs'),
    server: { port: 0, host: '127.0.0.1' },
    logLevel: 'error',
});

await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({
    executablePath: existsSync(CHROME) ? CHROME : undefined,
    headless: true,
    args: ['--ignore-gpu-blocklist', '--enable-gpu'],
});

for (const s of todo) {
    const [w, h] = s.frame ?? [960, 540];
    const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 2 });

    page.on('pageerror', (e) => console.log(`  pageerror: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && console.log(`  console: ${m.text().slice(0, 200)}`));
    // Seeded Math.random: the same scene on every run.
    await page.addInitScript(() => {
        let a = 7;

        Math.random = () => {
            a = (a + 0x6d2b79f5) >>> 0;
            let t = a;

            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);

            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    });
    await page.goto(`${base}?scene=${s.name}`);
    await page.waitForFunction(() => window.__media, null, { timeout: 60000 });
    const err = await page.evaluate(() => window.__media.error);

    if (err) throw new Error(`${s.name}: ${err}`);

    if (still) {
        await page.waitForTimeout(s.duration / 2);
        await page.screenshot({ path: join(OUT, `${s.name}.png`) });
        await page.close();
        console.log(`${s.name}: out/${s.name}.png`);
        continue;
    }

    await page.evaluate(() => {
        const stream = document.querySelector('canvas').captureStream(60);
        const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9', videoBitsPerSecond: 24_000_000 });
        const chunks = [];

        rec.ondataavailable = (e) => chunks.push(e.data);
        window.__rec = { rec, chunks };
        rec.start(250);
    });
    const t0 = Date.now();

    for (const a of s.actions ?? []) {
        await page.waitForTimeout(Math.max(0, a.at - (Date.now() - t0)));
        const x = a.x * w;
        const y = a.y * h;

        if (a.type === 'move') await page.mouse.move(x, y, { steps: a.steps ?? 20 });
        else if (a.type === 'down') await page.mouse.move(x, y).then(() => page.mouse.down());
        else if (a.type === 'up') await page.mouse.move(x, y, { steps: a.steps ?? 20 }).then(() => page.mouse.up());
        else await page.mouse.click(x, y);
    }
    await page.waitForTimeout(Math.max(0, s.duration - (Date.now() - t0)));
    const b64 = await page.evaluate(
        () =>
            new Promise((resolve) => {
                const { rec, chunks } = window.__rec;

                rec.onstop = async () => {
                    const buf = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
                    let str = '';

                    for (let i = 0; i < buf.length; i += 0x8000)
                        str += String.fromCharCode(...buf.subarray(i, i + 0x8000));
                    resolve(btoa(str));
                };
                rec.stop();
            }),
    );

    await page.close();
    const webm = join(OUT, `${s.name}.webm`);
    const mp4 = join(OUT, `${s.name}.mp4`);

    writeFileSync(webm, Buffer.from(b64, 'base64'));
    ffmpeg([
        '-i',
        webm,
        '-fps_mode',
        'cfr',
        '-r',
        '60',
        '-c:v',
        'libx264',
        '-preset',
        'slow',
        '-crf',
        '16',
        '-pix_fmt',
        'yuv420p',
        '-tune',
        'animation',
        '-movflags',
        '+faststart',
        mp4,
    ]);
    if (gif) encodeGif(s, mp4);
    console.log(`${s.name}: ${mp4}${gif ? ` + .github/media/${s.name}.gif` : ''}`);
}

await browser.close();
await server.close();

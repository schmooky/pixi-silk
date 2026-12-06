// Record the scenes in scenes.mjs: Chrome, canvas.captureStream + MediaRecorder, then ffmpeg.
//
//   pnpm --filter @pixi-silk/readme-media capture                 every scene
//   pnpm --filter @pixi-silk/readme-media capture hero rings      just these
//   ... capture --still                                           one PNG per scene, no video
//   ... capture --mp4-only                                        no README clip
//   ... capture --encode-only                                     README clips again from out/*.mp4
//
// Writes out/<name>.mp4 (twice the frame size, 60 fps) and ../../.github/media/<name>.webp.
// The README clip is an animated WebP. GitHub strips <video> from a README, but an <img> plays and
// loops a WebP like a GIF, in full colour and without the dither of a 256-colour palette.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { SCENES } from './scenes.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const OUT = join(here, 'out');
const MEDIA = join(here, '../../.github/media');
const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CLIP_FPS = Number(process.env.CLIP_FPS ?? 30);
const CLIP_QUALITY = Number(process.env.CLIP_QUALITY ?? 90);

const names = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const still = process.argv.includes('--still');
const clip = !process.argv.includes('--mp4-only');
const encodeOnly = process.argv.includes('--encode-only');
const todo = names.length ? SCENES.filter((s) => names.includes(s.name)) : SCENES;
const unknown = names.filter((n) => !SCENES.some((s) => s.name === n));

if (unknown.length) throw new Error(`Unknown scene(s): ${unknown.join(', ')}. See scenes.mjs.`);
mkdirSync(OUT, { recursive: true });
mkdirSync(MEDIA, { recursive: true });

const ffmpeg = (args) => {
    const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' });

    if (r.status !== 0) throw new Error(`ffmpeg failed: ${args.join(' ')}`);
};
// ffmpeg cuts the MP4 into PNG frames at the clip size, img2webp (libwebp) packs them.
const encodeClip = (s, mp4) => {
    const fps = s.clip?.fps ?? CLIP_FPS;
    const width = s.clip?.width ?? s.frame?.[0] ?? 960;
    const quality = s.clip?.quality ?? CLIP_QUALITY;
    const dir = mkdtempSync(join(tmpdir(), 'readme-media-'));

    try {
        ffmpeg(['-i', mp4, '-vf', `fps=${fps},scale=${width}:-1:flags=lanczos`, join(dir, '%04d.png')]);
        const frames = readdirSync(dir)
            .sort()
            .map((f) => join(dir, f));
        // libwebp warns that a lossy animation without -exact can show blocks.
        const options = ['-loop', '0', '-lossy', '-q', String(quality), '-exact', '-d', String(Math.round(1000 / fps))];
        const r = spawnSync('img2webp', [...options, ...frames, '-o', join(MEDIA, `${s.name}.webp`)], {
            encoding: 'utf8',
        });

        if (r.status !== 0) throw new Error(`img2webp failed for ${s.name}: ${r.error?.message ?? r.stderr}`);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
};

if (encodeOnly) {
    for (const s of todo) encodeClip(s, join(OUT, `${s.name}.mp4`));
    console.log(`re-encoded ${todo.length} clip(s)`);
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
    if (clip) encodeClip(s, mp4);
    console.log(`${s.name}: ${mp4}${clip ? ` + .github/media/${s.name}.webp` : ''}`);
}

await browser.close();
await server.close();

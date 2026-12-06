import { type Demo, initialValues, mountDemo } from '@/demos/runtime';
import { SCENES } from '../scenes.mjs';

/*
 * Mounts one docs demo full window, the way a docs page mounts it, and reports on window.__media.
 * ?scene=<name> picks the entry in scenes.mjs.
 */
declare global {
    interface Window {
        __media?: { ready: boolean; error?: string };
    }
}

const modules = import.meta.glob<{ default: Demo }>('../../../apps/site/src/demos/*.demo.ts');

async function main() {
    const name = new URLSearchParams(location.search).get('scene');
    const scene = SCENES.find((s) => s.name === name);

    if (!scene) throw new Error(`no scene "${name}" in scenes.mjs`);
    const load = modules[`../../../apps/site/src/demos/${scene.demo}.demo.ts`];

    if (!load) throw new Error(`no demo "${scene.demo}" in apps/site/src/demos`);
    const demo = (await load()).default;

    await document.fonts.load('400 16px Inter');
    await document.fonts.load('700 16px Inter');
    const mounted = await mountDemo(demo, document.getElementById('stage') as HTMLElement, {
        ...initialValues(demo.controls),
        ...scene.params,
    });
    const sweep = scene.sweep;
    const t0 = performance.now();

    if (sweep) {
        // a raised cosine: eases in and out at both ends
        mounted.silk.app.ticker.add(() => {
            const k = 0.5 - 0.5 * Math.cos((2 * Math.PI * (performance.now() - t0)) / sweep.period);

            mounted.setParam(sweep.key, sweep.from + (sweep.to - sweep.from) * k);
        });
    }
    window.__media = { ready: true };
}

main().catch((e: unknown) => {
    window.__media = { ready: false, error: e instanceof Error ? e.message : String(e) };
});

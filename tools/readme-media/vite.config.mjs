import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const here = fileURLToPath(new URL('.', import.meta.url));
const site = resolve(here, '../../apps/site');

// The docs site's tsconfig paths as Vite aliases: the demos run against the library source, as on the site.
const { paths } = JSON.parse(readFileSync(resolve(site, 'tsconfig.json'), 'utf8')).compilerOptions;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const alias = Object.entries(paths)
    .sort(([a], [b]) => b.length - a.length)
    .map(([from, [to]]) =>
        from.endsWith('/*')
            ? {
                  find: new RegExp(`^${escapeRe(from.slice(0, -1))}(.+)$`),
                  replacement: resolve(site, to).replace('*', '$1'),
              }
            : { find: new RegExp(`^${escapeRe(from)}$`), replacement: resolve(site, to) },
    );

export default defineConfig({
    root: here,
    publicDir: resolve(site, 'public'),
    resolve: { alias, dedupe: ['pixi.js'] },
    build: { target: 'es2022' },
    server: { fs: { allow: [resolve(here, '../..')] } },
});

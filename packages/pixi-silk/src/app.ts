import { Application, type ApplicationOptions, Filter, type Renderer, type WebGLRenderer } from 'pixi.js';

/** Options of {@link createSilkApp}: Pixi application options plus the element to fill, DPR limits and touch behaviour. */
export interface SilkAppOptions extends Partial<ApplicationOptions> {
    /** Element the canvas is appended to and fills. Give it a size in CSS, or the canvas is 1x1. */
    parent: HTMLElement;
    /** Upper bound for the resolution when it follows devicePixelRatio. Default 3. */
    maxResolution?: number;
    /** Fixed resolution instead of devicePixelRatio, capped at 16. `maxResolution` does not apply. */
    fixedResolution?: number;
    /** Called after every size or resolution change, with the size in CSS pixels and the resolution. */
    onResize?: (width: number, height: number, resolution: number) => void;
    /**
     * Pixi filters render at resolution 1 by default, which blurs everything behind a filter on
     * high-DPR screens. When true (default), new filters inherit the renderer resolution. It sets
     * the global `Filter.defaultOptions.resolution`, so it affects every Pixi app on the page.
     */
    inheritFilterResolution?: boolean;
    /**
     * CSS touch-action for the canvas. Pixi sets `none`, which blocks page scrolling on touch
     * screens. The default `pan-y pinch-zoom` lets pages scroll while taps and hovers still reach
     * Pixi. Use `none` for canvases that handle drags themselves.
     */
    touchAction?: string;
    /**
     * Which renderer Pixi tries first. Default `'webgl'` (WebGL2). Pass `'webgpu'` to use WebGPU
     * where the browser has it. Pixi falls back to WebGL2 when it does not, and the app retries on
     * WebGL2 when WebGPU is offered but fails to start (it logs a warning). On WebGPU the app loads
     * the WGSL shader from `pixi-silk/webgpu` before it resolves, so SilkGraphics render on either.
     * `'canvas'` starts Pixi's Canvas renderer (PixiJS 8.16 or later), and the app loads
     * `pixi-silk/canvas` the same way. The retry on WebGL2 covers it too.
     */
    preference?: ApplicationOptions['preference'];
    /**
     * Opt-in WebGL1 support: pass `enableWebGL1` from `pixi-silk/webgl1`. Pixi falls back to a
     * WebGL1 context when the browser has no WebGL2, and the app then calls this function before
     * it resolves. Without it, silk shapes draw nothing on WebGL1 and the app logs an error. The
     * option takes the function rather than a flag, so apps that leave it out do not ship the code.
     */
    webgl1?: (renderer: Renderer) => unknown;
}

/** What {@link createSilkApp} returns: the Pixi application, its CSS size and resolution, and helpers to change or destroy it. */
export interface SilkApp {
    /** The Pixi application. */
    app: Application;
    /** Current width in CSS pixels. */
    readonly width: number;
    /** Current height in CSS pixels. */
    readonly height: number;
    /** Current renderer resolution, in device pixels per CSS pixel. */
    readonly resolution: number;
    /** Forces a resolution, for example to compare 1x and 2x, and resizes at once. `null` returns to devicePixelRatio. */
    setResolution(resolution: number | null): void;
    /** Stops observers and listeners, destroys the stage and renderer and removes the canvas. Safe with several apps on a page. */
    destroy(): void;
}

/**
 * Creates a Pixi application, appends its canvas to `parent` and keeps it sized to it.
 *
 * It starts WebGL2 by default and WebGPU with `preference: 'webgpu'`. MSAA is off, since SilkGraphics
 * anti-alias their own edges. The backing store is sized from `devicePixelContentBoxSize`, so each
 * canvas pixel is one device pixel even at fractional DPRs such as 1.25 or 2.625. It follows DPR
 * changes from browser zoom or a move to another display. Coordinates are not rounded, so motion
 * stays sub-pixel smooth. Any other Pixi option you pass overrides these defaults.
 *
 * It also listens for `pointercancel` on `window`. Pixi ignores that event, so a touch the page
 * takes over for a scroll would leave a drag running. The app ends it with `pointerupoutside`.
 *
 * @example
 * ```ts
 * const silk = await createSilkApp({ parent: document.getElementById('stage')!, background: 0x0b0b0d });
 * silk.app.stage.addChild(new SilkGraphics().circle(100, 100, 40).fill(0x30d158));
 * ```
 */
export async function createSilkApp(options: SilkAppOptions): Promise<SilkApp> {
    const {
        parent,
        maxResolution = 3,
        fixedResolution,
        onResize,
        inheritFilterResolution = true,
        touchAction = 'pan-y pinch-zoom',
        webgl1,
        ...rest
    } = options;

    if (inheritFilterResolution) Filter.defaultOptions.resolution = 'inherit';
    let forced: number | null = fixedResolution ?? null;
    const dpr = () => Math.min(forced ?? window.devicePixelRatio ?? 1, forced ? 16 : maxResolution);
    const init: Partial<ApplicationOptions> = {
        preference: 'webgl',
        antialias: false,
        autoDensity: false,
        roundPixels: false,
        resolution: dpr(),
        width: Math.max(1, parent.clientWidth),
        height: Math.max(1, parent.clientHeight),
        powerPreference: 'high-performance',
        ...rest,
    };
    let app = new Application();

    try {
        await app.init(init);
    } catch (error) {
        // Pixi picks WebGPU when the browser offers an adapter, but the canvas context can still
        // fail to start (a GPU process reset, a driver problem). Try WebGL2 once before giving up.
        if (init.preference === 'webgl' || (Array.isArray(init.preference) && init.preference[0] === 'webgl')) {
            throw error;
        }
        console.warn('pixi-silk: the preferred renderer failed to start, falling back to WebGL2.', error);
        try {
            app.destroy({ removeView: true });
        } catch {
            // the half-built app may have nothing to destroy
        }
        app = new Application();
        await app.init({ ...init, preference: 'webgl' });
    }

    // the WGSL program is a separate chunk: WebGL2 apps never download it
    if (app.renderer.name === 'webgpu') (await import('./webgpu')).enableWebGPU();
    // and so is the Canvas 2D pipe, for `preference: 'canvas'` or a browser without WebGL
    else if (app.renderer.name === 'canvas') (await import('./canvas')).enableCanvas();
    else if ((app.renderer as WebGLRenderer).context.webGLVersion === 1) {
        if (webgl1) webgl1(app.renderer);
        else
            console.error(
                "pixi-silk: Pixi started WebGL1. Pass { webgl1: enableWebGL1 } from 'pixi-silk/webgl1' to draw on it.",
            );
    }

    const canvas = app.canvas;

    // after init: Pixi's event system has set touch-action: none
    canvas.style.touchAction = touchAction;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    parent.appendChild(canvas);

    let devW = 0;
    let devH = 0;
    let lastDpr = 0;

    const apply = () => {
        const res = dpr();
        const nativeDpr = window.devicePixelRatio || 1;

        if (!devW || !devH) return;
        // devW/devH are device pixels; at a forced/capped resolution scale them down
        const scale = res / nativeDpr;
        const pw = Math.max(1, Math.round(devW * scale));
        const ph = Math.max(1, Math.round(devH * scale));

        app.renderer.resize(pw / res, ph / res, res);
        lastDpr = res;
        onResize?.(pw / res, ph / res, res);
    };

    const ro = new ResizeObserver((entries) => {
        const entry = entries[entries.length - 1];
        const ratio = window.devicePixelRatio || 1;
        const cb = entry.contentBoxSize[0];
        const box = entry.devicePixelContentBoxSize?.[0];
        // Exact device pixels when the browser reports them and they agree with devicePixelRatio
        // (they differ by pixel snapping only). Safari has no device-pixel box, and Chrome under DPR
        // emulation (DevTools, Playwright's deviceScaleFactor) reports it at the real scale: round instead.
        const exact =
            box &&
            Math.abs(box.inlineSize - cb.inlineSize * ratio) <= 2 &&
            Math.abs(box.blockSize - cb.blockSize * ratio) <= 2;

        devW = exact ? box.inlineSize : Math.round(cb.inlineSize * ratio);
        devH = exact ? box.blockSize : Math.round(cb.blockSize * ratio);
        apply();
    });

    try {
        ro.observe(canvas, { box: 'device-pixel-content-box' });
    } catch {
        ro.observe(canvas);
    }

    // Safari has no device-pixel-content-box: listen for DPR changes explicitly.
    let mq: MediaQueryList | null = null;
    const watchDpr = () => {
        mq?.removeEventListener('change', onDprChange);
        mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
        mq.addEventListener('change', onDprChange);
    };
    const onDprChange = () => {
        const rect = canvas.getBoundingClientRect();

        devW = Math.round(rect.width * window.devicePixelRatio);
        devH = Math.round(rect.height * window.devicePixelRatio);
        watchDpr();
        apply();
    };

    watchDpr();

    // Pixi does not listen for pointercancel. When the page takes a touch over (a scroll or a
    // pinch that touch-action leaves to it), drags on the canvas would never end: end them with
    // the pointerup outside the canvas Pixi would have sent.
    const events = app.renderer.events as unknown as { _onPointerUp?: (e: PointerEvent) => void };
    // a pointercancel has button -1: Pixi finds the press by its button, so send 0
    const onCancel = ({ pointerId, pointerType, isPrimary, clientX, clientY }: PointerEvent) =>
        events._onPointerUp?.(
            new PointerEvent('pointerup', { pointerId, pointerType, isPrimary, clientX, clientY, button: 0 }),
        );

    globalThis.addEventListener('pointercancel', onCancel, true);

    return {
        app,
        get width() {
            return app.screen.width;
        },
        get height() {
            return app.screen.height;
        },
        get resolution() {
            return lastDpr || dpr();
        },
        setResolution(resolution: number | null) {
            forced = resolution;
            apply();
        },
        destroy() {
            ro.disconnect();
            mq?.removeEventListener('change', onDprChange);
            globalThis.removeEventListener('pointercancel', onCancel, true);
            // `{ removeView: true }`, not `true`: `true` also releases Pixi's process-global pools
            // (batchers, hashes), which breaks every other live application on the page
            app.destroy({ removeView: true }, { children: true });
        },
    };
}

import {
    type CanvasRenderer,
    type Container,
    DOMAdapter,
    ExtensionType,
    type Instruction,
    type InstructionSet,
    type Renderer,
    type RenderPipe,
} from 'pixi.js';
import { GradientAtlas } from '../atlas';
import { RAMP_WIDTH } from '../constants';
import { type CanvasText, silkGlyphs } from '../shader-slot';
import { decode, type Geom, type Item, Kind } from './decode';
import { Painter } from './paint';
import { rampStops, readRamp, type Stops } from './ramp';
import { replay } from './shapes';
import { drawSilkText } from './text';

/** What the pipe reads from a SilkGraphics: its packed records and their version. */
interface SilkSource extends Container {
    _version: number;
    _batchSource: { f: Float32Array; count: number; poly: Float32Array; polyCount: number };
}

/** A SilkText: it hands over its layout and paint, and the pipe draws them. */
interface TextSource extends Container {
    _canvasText(): CanvasText | null;
}

type SilkView = (SilkSource | TextSource) & {
    isRenderable: boolean;
    groupBlendMode: string;
    _roundPixels: 0 | 1;
};

/** The parts of Pixi's Canvas stencil mask pipe this pipe extends. */
interface MaskPipe {
    execute(instruction: { action?: string; mask?: { mask?: unknown } }): void;
    /** Whether each open mask clipped, so the pop knows to restore. */
    _canvasMaskStack: boolean[];
    _silk?: boolean;
}

interface Decoded {
    version: number;
    items: Item[];
}

interface RampEntry {
    sum: number;
    stops: Stops;
    mesh: Float32Array;
}

/**
 * Render pipe that draws SilkGraphics (and SilkText) on Pixi's Canvas renderer. It reads the same
 * instance records the WebGL and WebGPU programs read, and redraws them with Canvas 2D paths,
 * gradients and shadows. {@link enableCanvas} installs it under the pipe name `silk`.
 *
 * Each object is decoded once per change and its paths are kept, so a static object costs its
 * fills and strokes only. There is no batching: every shape is a draw of its own.
 */
export class SilkCanvasPipe implements RenderPipe<Container> {
    /** Pixi extension metadata, for `extensions.add(SilkCanvasPipe)` if you register it yourself. */
    static extension: {
        /** Renderer pipe list the pipe joins. */
        type: ExtensionType[];
        /** Key in `renderer.renderPipes`, and the `renderPipeId` of silk objects on Canvas. */
        name: string;
    } = {
        type: [ExtensionType.CanvasPipes],
        name: 'silk',
    };

    private _renderer: CanvasRenderer;
    private readonly _painter: Painter;
    private readonly _decoded = new WeakMap<SilkView, Decoded>();
    private readonly _ramps = new Map<number, RampEntry>();

    /** Created once per renderer, by `enableCanvas()` or by Pixi's extensions. */
    constructor(renderer: Renderer) {
        this._renderer = renderer as CanvasRenderer;
        this._painter = new Painter((w, h) => DOMAdapter.get().createCanvas(w, h) as HTMLCanvasElement);
        this._painter.ramps = (row) => this._ramp(row).stops;
        this._painter.meshes = (row) => this._ramp(row).mesh;
        this._clipMasks();
    }

    /**
     * Pixi's Canvas renderer clips to `Graphics` masks only and skips the rest. This teaches its
     * mask pipe SilkGraphics masks: the filled shapes of the mask become the clip path. The clip
     * has a hard edge, blur and opacity of the mask do nothing, and of a shape operation only a
     * union is followed (other operations clip to their first shape).
     */
    private _clipMasks(): void {
        const renderer = this._renderer;
        const pipe = (renderer.renderPipes as unknown as { stencilMask?: MaskPipe }).stencilMask;

        if (!pipe || pipe._silk || !Array.isArray(pipe._canvasMaskStack)) return;
        const execute = pipe.execute.bind(pipe);

        pipe._silk = true;
        pipe.execute = (instruction) => {
            const mask = instruction.mask?.mask as SilkSource | undefined;

            if (instruction.action !== 'pushMaskBegin' || !mask || !('_batchSource' in mask)) {
                execute(instruction);

                return;
            }
            const system = renderer.canvasContext;
            const ctx = system.activeContext as unknown as CanvasRenderingContext2D;
            const shapes = this._items(mask).filter(
                (item) => item.kind === Kind.Taper || (item.kind === Kind.Closed && item.fill),
            );

            if (!ctx || shapes.length === 0) {
                pipe._canvasMaskStack.push(false);

                return;
            }
            let evenodd = false;
            const add = (g: Geom): void => {
                if (g.t === 'path') {
                    replay(g.d, ctx);
                    evenodd ||= g.evenodd;
                } else if (g.t === 'op') {
                    add(g.a);
                    if (g.op === 0) add(g.b);
                }
            };

            ctx.save();
            system.setContextTransform(
                mask.groupTransform,
                (renderer._roundPixels | (mask as SilkView)._roundPixels) === 1,
            );
            ctx.beginPath();
            for (const item of shapes) add(item.geom);
            ctx.clip(evenodd ? 'evenodd' : 'nonzero');
            pipe._canvasMaskStack.push(true);
        };
    }

    /** Adds `view` to the instruction set as a draw of its own. */
    addRenderable(view: Container, set: InstructionSet): void {
        // whatever Pixi was batching before this object draws first
        this._renderer.renderPipes.batch.break(set);
        set.add(view as unknown as Instruction);
    }

    /** Nothing to do: the object is read again when it draws. */
    updateRenderable(): void {
        // records are decoded on draw, by version
    }

    /** Changes inside an object never need a rebuild of the instruction set. */
    validateRenderable(): boolean {
        return false;
    }

    /** Draws one object on the active Canvas 2D context. */
    execute(object: Container): void {
        const view = object as SilkView;
        if (!view.isRenderable) return;
        const renderer = this._renderer;
        const system = renderer.canvasContext;
        const ctx = system.activeContext as unknown as CanvasRenderingContext2D;
        // the same opacity and tint Pixi's canvas graphics take: the group's, the render target's and the filter's
        const world = renderer.globalUniforms.globalUniformData?.worldColor ?? 0xffffffff;
        const group = view.groupColorAlpha;
        const filter = (renderer as { filter?: { alphaMultiplier?: number } }).filter?.alphaMultiplier ?? 1;
        const alpha = (((world >>> 24) & 255) / 255) * (((group >>> 24) & 255) / 255) * filter;

        if (alpha <= 0) return;
        // both colours are ABGR
        const r = ((world & 255) / 255) * ((group & 255) / 255);
        const g = (((world >>> 8) & 255) / 255) * (((group >>> 8) & 255) / 255);
        const b = (((world >>> 16) & 255) / 255) * (((group >>> 16) & 255) / 255);

        ctx.save();
        system.setContextTransform(view.groupTransform, (renderer._roundPixels | view._roundPixels) === 1);
        system.setBlendMode(view.groupBlendMode as Parameters<typeof system.setBlendMode>[0]);
        // Pixi remembers the blend mode and skips the context when it did not change, but the
        // restore() below (and the one in Pixi's own graphics) puts the context back. Set it by hand.
        const blend = ((system.blendModes as Record<string, string | undefined>)[view.groupBlendMode] ??
            'source-over') as GlobalCompositeOperation;

        ctx.globalCompositeOperation = blend;
        const m = ctx.getTransform();
        const painter = this._painter;

        painter.glyphs = silkGlyphs.lookup;
        painter.begin(ctx, { a: m.a, b: m.b, c: m.c, d: m.d, tx: m.e, ty: m.f }, alpha, r, g, b);
        ctx.globalAlpha = alpha;
        if ('_canvasText' in view) {
            const text = view._canvasText();

            if (text) drawSilkText(painter, text);
        } else for (const item of this._items(view)) painter.draw(item);
        ctx.restore();
        // keep the context on the mode Pixi believes is active
        ctx.globalCompositeOperation = blend;
    }

    /** @ignore */
    destroy(): void {
        this._painter.destroy();
        this._ramps.clear();
        this._renderer = null as unknown as CanvasRenderer;
    }

    /** The items of an object, decoded again only after it changed. */
    private _items(view: SilkSource): Item[] {
        let hit = this._decoded.get(view as SilkView);

        if (!hit || hit.version !== view._version) {
            const src = view._batchSource;

            hit = { version: view._version, items: decode(src.f, src.count, src.poly) };
            this._decoded.set(view as SilkView, hit);
        }

        return hit.items;
    }

    /**
     * The ramp of an atlas row, reduced to stops. Rows are reused once the atlas is full, so the
     * entry is checked against a sum of the row.
     */
    private _ramp(row: number): RampEntry {
        const data = GradientAtlas.shared._data;
        const base = row * RAMP_WIDTH * 4;
        let sum = 0;

        for (let i = 0; i < RAMP_WIDTH * 4; i += 7) sum = (sum * 31 + data[base + i]) | 0;
        let entry = this._ramps.get(row);

        if (!entry || entry.sum !== sum) {
            const ramp = readRamp(data, row);

            entry = { sum, stops: rampStops(ramp), mesh: ramp };
            this._ramps.set(row, entry);
        }

        return entry;
    }
}

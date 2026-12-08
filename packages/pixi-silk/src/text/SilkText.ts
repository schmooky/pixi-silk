import {
    Bounds,
    Buffer,
    BufferUsage,
    type ColorSource,
    type DestroyOptions,
    Geometry,
    type InstructionSet,
    Mesh,
    ObservablePoint,
    type PointData,
    type Renderer,
    type RenderLayer,
    type Shader,
    type UniformGroup,
} from 'pixi.js';
import { GradientAtlas } from '../atlas';
import { parseColor } from '../color';
import { Gradient } from '../gradient';
import { type CanvasText, routePipe } from '../shader-slot';
import { type FontSpec, fontString, SdfAtlas } from './atlas';
import type { TextDirection } from './bidi';
import type { WordBreak } from './cluster';
import {
    type CaretHit,
    type CaretRect,
    caretAtPoint,
    caretRect,
    type InlineMetrics,
    type LayoutLine,
    layoutText,
    rangeRects,
    type TextAlign,
    type TextLayout,
    type TextRect,
} from './layout';
import { createTextShader } from './shader';

/** Floats per glyph instance: rect, atlas cell, meta. */
const STRIDE = 12;

/** A line drawn around the glyphs, outside their edge. */
export interface TextOutline {
    /** Width in local units (pixels at scale 1). Reaches up to about a quarter of the font size with the default atlas. */
    width: number;
    /** Outline colour. Default black. */
    color?: ColorSource;
    /** Outline opacity, 0 to 1. Default 1. */
    alpha?: number;
}

/** A soft copy of the glyphs under them: a drop shadow with an offset, a glow without one. */
export interface TextShadow {
    /** Shadow colour. Default black. */
    color?: ColorSource;
    /** Shadow opacity, 0 to 1. Default 1. */
    alpha?: number;
    /** Softness in local units. Reaches up to about a quarter of the font size with the default atlas. Default 4. */
    blur?: number;
    /** Horizontal offset in local units. Default 0. */
    offsetX?: number;
    /** Vertical offset in local units. Default 0. */
    offsetY?: number;
}

/** The look of a {@link SilkText}. Every field can change later through its setter or {@link SilkText.set}. */
export interface SilkTextStyle {
    /** CSS font family list. Default `system-ui, -apple-system, Segoe UI, Roboto, sans-serif`. */
    fontFamily?: string;
    /** Font size in local units. Default 16. */
    fontSize?: number;
    /** CSS font weight. Default `400`. */
    fontWeight?: string | number;
    /** `normal`, `italic` or `oblique`. Default `normal`. */
    fontStyle?: 'normal' | 'italic' | 'oblique';
    /** A colour, or a pixi-silk gradient over the text box (linear, radial and conic). Default white. */
    fill?: ColorSource | Gradient;
    /** Extra space after each character, in local units. Default 0. */
    letterSpacing?: number;
    /** Distance between baselines. 0 uses the font's ascent plus descent, like PixiJS `Text`. Default 0. */
    lineHeight?: number;
    /** Alignment of the lines. `start` is left for left-to-right paragraphs and right for right-to-left ones. Default `start`. */
    align?: TextAlign;
    /**
     * Base direction of each paragraph: `ltr`, `rtl`, or `auto` to take it from the first strong
     * character. Arabic and Hebrew read right to left either way. Numbers and Latin words inside them
     * keep their order. Default `auto`.
     */
    direction?: TextDirection;
    /** Breaks lines at spaces to fit `wordWrapWidth`. Default false. */
    wordWrap?: boolean;
    /** Width that `wordWrap` breaks lines at, in local units. Default 100. */
    wordWrapWidth?: number;
    /** Breaks words that are wider than a line on their own. Default false. */
    breakWords?: boolean;
    /** Gives the digits one width, like `font-variant-numeric: tabular-nums`, for readouts. Default false. */
    tabularNumbers?: boolean;
    /** Applies the font's kerning (measured from Canvas). Default true. */
    kerning?: boolean;
    /** A line around the glyphs. `null` for none. Default `null`. */
    outline?: TextOutline | null;
    /** A drop shadow or glow under the glyphs. `null` for none. Default `null`. */
    shadow?: TextShadow | null;
    /** Grows (positive) or thins (negative) the glyphs, in local units. Default 0. */
    dilate?: number;
    /** Width of the anti-aliasing ramp in device pixels. Larger is softer. Default 1. */
    aaWidth?: number;
    /**
     * Where lines may break without spaces. `normal` breaks between Chinese, Japanese and Korean
     * characters, `keep-all` keeps them together up to the next space. Default `normal`.
     */
    wordBreak?: WordBreak;
    /**
     * Room for inline objects, by name. `{icon}` in the text, with `icon` listed here, becomes a box
     * that flows with the text. Read the boxes back with {@link SilkText.inlineRects}, or use
     * {@link SilkRichText} to place sprites and graphics in them. Default none.
     */
    inlines?: Record<string, TextInline>;
    /** Most lines to show. Past it the text is cut and the last line ends in `ellipsis`. 0 for no limit. Default 0. */
    maxLines?: number;
    /**
     * Widest the text may be, in local units, when `wordWrap` is off. A longer line is cut and ends
     * in `ellipsis`, or with `shrinkToFit` the font shrinks first. 0 for no limit. Default 0.
     */
    maxWidth?: number;
    /** Tallest the text box may be, in local units. Lines past it are cut, or the font shrinks first. 0 for no limit. Default 0. */
    maxHeight?: number;
    /** What a cut line ends with. `null` cuts without a mark. Default an ellipsis, U+2026. */
    ellipsis?: string | null;
    /**
     * Shrinks the font, down to `minFontSize`, until the text fits `maxWidth`, `maxHeight` and
     * `maxLines`. What still does not fit is cut. Wrapping moves with the size. Default false.
     */
    shrinkToFit?: boolean;
    /** Smallest size `shrinkToFit` goes down to, in local units. 0 for half the font size. Default 0. */
    minFontSize?: number;
    /** Tab stops every this many space widths, measured from the start of the line. Default 8. */
    tabSize?: number;
}

/** How an inline box sits on the line. */
export type InlineAlign = 'baseline' | 'middle' | 'center' | 'top' | 'bottom';

/** A box for an inline object, as {@link SilkTextStyle.inlines} lists them. Sizes are in local units. */
export interface TextInline {
    /** Width of the object. */
    width: number;
    /** Height of the object. */
    height: number;
    /**
     * Vertical placement. `middle` centres the box on the middle of capital letters and digits, the
     * place for icons next to numbers. In text with neither, such as Arabic, Chinese or lower case,
     * it centres on the middle of the letters. `center` centres it on the line box. `baseline` puts
     * its bottom on the baseline, `top` and `bottom` align it with the font's ascent and descent.
     * Default `middle`.
     */
    align?: InlineAlign;
    /** Moves the box down (positive) or up after alignment. Default 0. */
    offsetY?: number;
    /** Space left and right of the box. Default 0. */
    margin?: number;
}

/** Where an inline object goes, as {@link SilkText.inlineRects} returns them, in local units. */
export interface InlineRect {
    /** Name of the inline, as written between braces. */
    name: string;
    /** Left edge of the object, margin excluded. */
    x: number;
    /** Top edge of the object. */
    y: number;
    /** Width of the object. */
    width: number;
    /** Height of the object. */
    height: number;
    /** Line it sits on. */
    line: number;
    /** Offset of its `{name}` token in the text. */
    index: number;
}

/** Options of a {@link SilkText}: the style plus the text, anchor and atlas. */
export interface SilkTextOptions extends SilkTextStyle {
    /** The text. `\n` starts a new line. Default empty. */
    text?: string | number;
    /** Point of the text box at the position: 0 is the top left, 1 the bottom right. Default 0. */
    anchor?: number | PointData;
    /** Atlas to bake glyphs into. Default {@link SdfAtlas.shared}. */
    atlas?: SdfAtlas;
    /** Label of the display object. Default `SilkText`. */
    label?: string;
}

/** A {@link SilkTextStyle} with every field set, as {@link SilkText.defaults} holds it. */
export type ResolvedTextStyle = Required<Omit<SilkTextStyle, 'outline' | 'shadow'>> & {
    /** A line around the glyphs, or `null`. */
    outline: TextOutline | null;
    /** A drop shadow or glow, or `null`. */
    shadow: TextShadow | null;
};

/**
 * Geometry behind every {@link SilkText}: one unit quad plus one instance of 12 floats per glyph.
 * SilkText owns and fills it. You rarely need it directly.
 */
export class SilkTextGeometry extends Geometry {
    /** Per-glyph instance data, 12 floats per glyph. It grows when the text needs more room and never shrinks. */
    readonly instanceBuffer: Buffer;
    /** The text box in local units, anchor offset included. Also returned by `bounds`. */
    readonly localBounds: Bounds = new Bounds();

    constructor() {
        const instanceBuffer = new Buffer({
            data: new Float32Array(STRIDE * 16),
            usage: BufferUsage.VERTEX | BufferUsage.COPY_DST,
            label: 'silk-text-instances',
            shrinkToFit: false,
        });
        const inst = (offset: number) => ({
            buffer: instanceBuffer,
            format: 'float32x4' as const,
            stride: STRIDE * 4,
            offset,
            instance: true,
        });

        super({
            attributes: {
                aCorner: {
                    buffer: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
                    format: 'float32x2',
                    stride: 8,
                    offset: 0,
                },
                aRect: inst(0),
                aUv: inst(16),
                aMeta: inst(32),
            },
            indexBuffer: new Uint16Array([0, 1, 2, 0, 2, 3]),
            instanceCount: 0,
        });
        this.instanceBuffer = instanceBuffer;
    }

    override get bounds(): Bounds {
        return this.localBounds;
    }
}

const EXTEND = { pad: 0, repeat: 1, reflect: 2 } as const;
const premultiply = (out: Float32Array, color: ColorSource, alpha: number): void => {
    const [r, g, b, a] = parseColor(color, alpha);

    out[0] = r * a;
    out[1] = g * a;
    out[2] = b * a;
    out[3] = a;
};

/**
 * Text from `pixi-silk/text`, drawn from signed distance fields. Glyphs come from any CSS font. They
 * are baked once at one size into a shared {@link SdfAtlas} and drawn scaled, with the same
 * per-pixel anti-aliasing as SilkGraphics. Every glyph is an instance of one mesh.
 *
 * Outlines, shadows, glows and weight changes read the same distance field. Their reach is limited
 * by the atlas field radius, about a quarter of the font size by default. Layout uses Canvas
 * `measureText`, so line breaks and widths match PixiJS `Text`. Style changes relayout once, on the
 * next render or the next read of {@link SilkText.layout}.
 *
 * Any common script works. Arabic and Hebrew paragraphs are reordered with the Unicode bidi
 * algorithm, and numbers and Latin words inside them keep reading left to right. Words of scripts
 * that need shaping (Arabic, Burmese, Thai, the Indic scripts) are baked whole, so Canvas shapes
 * them, and lines grow to fit stacked marks. `{name}` tokens make room for inline objects, see
 * {@link SilkRichText}. Emoji keep their colours. It has no per-character styles. Works with Pixi's
 * WebGL2 and WebGPU renderers.
 *
 * @example
 * ```ts
 * const label = new SilkText({ text: 'Zoom me', fontSize: 14, fontWeight: 600, fill: 0xffffff });
 * label.anchor.set(0.5);
 * app.stage.addChild(label);
 * ```
 */
export class SilkText extends Mesh<SilkTextGeometry, Shader> {
    /** Style of new texts where options leave a field out. Change it before you create any SilkText. */
    static defaults: ResolvedTextStyle = {
        fontFamily: 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif',
        fontSize: 16,
        fontWeight: 400,
        fontStyle: 'normal',
        fill: 0xffffff,
        letterSpacing: 0,
        lineHeight: 0,
        align: 'start',
        direction: 'auto',
        wordWrap: false,
        wordWrapWidth: 100,
        breakWords: false,
        tabularNumbers: false,
        kerning: true,
        outline: null,
        shadow: null,
        dilate: 0,
        aaWidth: 1,
        wordBreak: 'normal',
        inlines: {},
        maxLines: 0,
        maxWidth: 0,
        maxHeight: 0,
        ellipsis: '\u2026',
        shrinkToFit: false,
        minFontSize: 0,
        tabSize: 8,
    };

    /** Point of the text box placed at the position: (0, 0) top left, (0.5, 0.5) centre, (1, 1) bottom right. Changing it relayouts. */
    readonly anchor: ObservablePoint;
    /** The atlas this text's glyphs live in. Fixed at construction. */
    readonly atlas: SdfAtlas;

    private _text = '';
    private readonly _style: ResolvedTextStyle;
    private _layout: TextLayout | null = null;
    private _dirty = true;
    private _version = -1;
    private _f: Float32Array;
    private _count = 0;
    private _passes = 1;
    private _size = 0;
    private _inlineBoxes: Record<string, { width: number; height: number; margin: number; top: number }> = {};
    private readonly _uniforms: UniformGroup;
    private _gradKey: string | null = null;
    private readonly _scratch = new Float32Array(4);
    private _ox = 0;
    private _oy = 0;

    constructor(options: SilkTextOptions | string = {}) {
        const opts = typeof options === 'string' ? { text: options } : options;
        const atlas = opts.atlas ?? SdfAtlas.shared;
        const geometry = new SilkTextGeometry();
        const shader = createTextShader(atlas.source, atlas.colorSource);

        super({ geometry, shader, label: opts.label ?? 'SilkText' });
        this.atlas = atlas;
        // the atlas moves to a new texture when it grows and repoints the shader
        atlas.track(shader);
        this._f = geometry.instanceBuffer.data as Float32Array;
        this._uniforms = shader.resources.textUniforms as UniformGroup;
        const { text, anchor } = opts;
        const style: Record<string, unknown> = { ...SilkText.defaults };

        for (const key of Object.keys(style)) {
            const value = (opts as Record<string, unknown>)[key];

            if (value !== undefined) style[key] = value;
        }
        this._style = style as ResolvedTextStyle;
        this._text = text === undefined ? '' : String(text);
        this.anchor = new ObservablePoint({ _onUpdate: () => this._invalidate() });
        if (anchor !== undefined) {
            if (typeof anchor === 'number') this.anchor.set(anchor);
            else this.anchor.set(anchor.x, anchor.y);
        }
    }

    /** The text. `\n` starts a new line. Numbers are converted with `String()`. */
    get text(): string {
        return this._text;
    }

    /** Sets {@link SilkText.text}. */
    set text(value: string | number) {
        const s = String(value);

        if (s === this._text) return;
        this._text = s;
        this._invalidate();
    }

    /** The current style. Change it through the setters or {@link SilkText.set}. */
    get style(): Readonly<SilkTextStyle> {
        return this._style;
    }

    /** Changes several style fields, and the text, at once. Fields left `undefined` keep their value. Relayouts once. Returns this. */
    set(options: SilkTextStyle & { text?: string | number }): this {
        const { text, ...style } = options;

        if (text !== undefined) this.text = text;
        for (const [key, value] of Object.entries(style)) {
            if (value !== undefined) this._set(key as keyof ResolvedTextStyle, value as never);
        }

        return this;
    }

    /** CSS font family list. Glyphs of a new family are baked on first use. */
    get fontFamily(): string {
        return this._style.fontFamily;
    }

    /** Sets {@link SilkText.fontFamily}. */
    set fontFamily(v: string) {
        this._set('fontFamily', v);
    }

    /** Font size in local units. Glyphs are not rebaked, the atlas copy is scaled. */
    get fontSize(): number {
        return this._style.fontSize;
    }

    /** Sets {@link SilkText.fontSize}. */
    set fontSize(v: number) {
        this._set('fontSize', v);
    }

    /** CSS font weight, as a number or a keyword. A new weight bakes new glyphs. */
    get fontWeight(): string | number {
        return this._style.fontWeight;
    }

    /** Sets {@link SilkText.fontWeight}. */
    set fontWeight(v: string | number) {
        this._set('fontWeight', v);
    }

    /** `normal`, `italic` or `oblique`. A new style bakes new glyphs. */
    get fontStyle(): 'normal' | 'italic' | 'oblique' {
        return this._style.fontStyle;
    }

    /** Sets {@link SilkText.fontStyle}. */
    set fontStyle(v: 'normal' | 'italic' | 'oblique') {
        this._set('fontStyle', v);
    }

    /** A colour, or a pixi-silk gradient spread over the text box. */
    get fill(): ColorSource | Gradient {
        return this._style.fill;
    }

    /** Sets {@link SilkText.fill}. */
    set fill(v: ColorSource | Gradient) {
        this._set('fill', v);
    }

    /** Extra space after each character, in local units. May be negative. */
    get letterSpacing(): number {
        return this._style.letterSpacing;
    }

    /** Sets {@link SilkText.letterSpacing}. */
    set letterSpacing(v: number) {
        this._set('letterSpacing', v);
    }

    /** Distance between baselines in local units. 0 uses the font's ascent plus descent. */
    get lineHeight(): number {
        return this._style.lineHeight;
    }

    /** Sets {@link SilkText.lineHeight}. */
    set lineHeight(v: number) {
        this._set('lineHeight', v);
    }

    /** Alignment of the lines. */
    get align(): TextAlign {
        return this._style.align;
    }

    /** Sets {@link SilkText.align}. */
    set align(v: TextAlign) {
        this._set('align', v);
    }

    /** Base direction of each paragraph: `ltr`, `rtl` or `auto` (from the first strong character). */
    get direction(): TextDirection {
        return this._style.direction;
    }

    /** Sets {@link SilkText.direction}. */
    set direction(v: TextDirection) {
        this._set('direction', v);
    }

    /** Breaks lines at spaces to fit {@link SilkText.wordWrapWidth}. */
    get wordWrap(): boolean {
        return this._style.wordWrap;
    }

    /** Sets {@link SilkText.wordWrap}. */
    set wordWrap(v: boolean) {
        this._set('wordWrap', v);
    }

    /** Width that word wrap breaks lines at, in local units. Ignored while {@link SilkText.wordWrap} is false. */
    get wordWrapWidth(): number {
        return this._style.wordWrapWidth;
    }

    /** Sets {@link SilkText.wordWrapWidth}. */
    set wordWrapWidth(v: number) {
        this._set('wordWrapWidth', v);
    }

    /** Breaks words wider than {@link SilkText.wordWrapWidth} on their own. Needs `wordWrap`. */
    get breakWords(): boolean {
        return this._style.breakWords;
    }

    /** Sets {@link SilkText.breakWords}. */
    set breakWords(v: boolean) {
        this._set('breakWords', v);
    }

    /** Gives the digits one width, the widest digit's advance, so readouts do not jitter. */
    get tabularNumbers(): boolean {
        return this._style.tabularNumbers;
    }

    /** Sets {@link SilkText.tabularNumbers}. */
    set tabularNumbers(v: boolean) {
        this._set('tabularNumbers', v);
    }

    /** Applies kerning pairs measured from Canvas `measureText`. */
    get kerning(): boolean {
        return this._style.kerning;
    }

    /** Sets {@link SilkText.kerning}. */
    set kerning(v: boolean) {
        this._set('kerning', v);
    }

    /** A line around the glyphs, or `null`. Set a new object to change it, mutating this one does nothing. */
    get outline(): TextOutline | null {
        return this._style.outline;
    }

    /** Sets {@link SilkText.outline}. */
    set outline(v: TextOutline | null) {
        this._set('outline', v);
    }

    /** A drop shadow or glow, or `null`. Set a new object to change it, mutating this one does nothing. */
    get shadow(): TextShadow | null {
        return this._style.shadow;
    }

    /** Sets {@link SilkText.shadow}. */
    set shadow(v: TextShadow | null) {
        this._set('shadow', v);
    }

    /** Grows (positive) or thins (negative) the glyphs, in local units. */
    get dilate(): number {
        return this._style.dilate;
    }

    /** Sets {@link SilkText.dilate}. */
    set dilate(v: number) {
        this._set('dilate', v);
    }

    /** Width of the anti-aliasing ramp in device pixels. Larger is softer, 1 matches SilkGraphics. */
    get aaWidth(): number {
        return this._style.aaWidth;
    }

    /** Sets {@link SilkText.aaWidth}. */
    set aaWidth(v: number) {
        this._set('aaWidth', v);
    }

    /**
     * The whole layout: glyphs, lines and the caret stops of each line. Its units are local, but its
     * origin is the top left of the text box. Add {@link SilkText.layoutOffset} to place it.
     */
    get layout(): TextLayout {
        this.updateText();

        return this._layout as TextLayout;
    }

    /** Where the anchor puts the top left of the text box, in local units. */
    get layoutOffset(): PointData {
        this.updateText();

        return { x: this._ox, y: this._oy };
    }

    /**
     * The caret position nearest to a local point, for clicks. `isStop` limits the offsets a caret may
     * take, for example to grapheme cluster boundaries.
     */
    caretAt(point: PointData, isStop?: (index: number) => boolean): CaretHit {
        const layout = this.layout;

        return caretAtPoint(layout, point.x - this._ox, point.y - this._oy, isStop);
    }

    /**
     * Where a caret at `index` sits, in local units. `upstream` picks the end of a wrapped line,
     * `leading` the place before the next character where the direction changes.
     */
    caretRect(index: number, upstream = false, leading = false): CaretRect {
        const r = caretRect(this.layout, index, upstream, leading);

        return { x: r.x + this._ox, top: r.top + this._oy, bottom: r.bottom + this._oy, line: r.line };
    }

    /** Highlight boxes of the text from `from` to `to`, one per line, in local units. */
    rangeRects(from: number, to: number): TextRect[] {
        const rects = rangeRects(this.layout, from, to);

        for (const r of rects) {
            r.x += this._ox;
            r.y += this._oy;
        }

        return rects;
    }

    /** The laid-out lines: text, width and baseline of each, in layout units (see {@link SilkText.layout}). Relayouts first if needed. */
    get lines(): readonly LayoutLine[] {
        this.updateText();

        return (this._layout as TextLayout).lines;
    }

    /** Glyph instances drawn: characters with ink. Spaces, shadows and outlines are not counted. */
    get glyphCount(): number {
        this.updateText();

        return this._count / this._passes;
    }

    /**
     * Where the inline objects of the text go, one rectangle per `{name}` token, in local units.
     * Bidi and wrapping move them with the text. See {@link SilkTextStyle.inlines}.
     */
    inlineRects(): InlineRect[] {
        const layout = this.layout;
        const out: InlineRect[] = [];

        for (const g of layout.glyphs) {
            const box = g.inline ? this._inlineBoxes[g.inline] : undefined;

            if (!g.inline || !box) continue;
            out.push({
                name: g.inline,
                x: this._ox + g.x + box.margin,
                y: this._oy + g.y - box.top,
                width: box.width,
                height: box.height,
                line: g.line,
                index: g.index,
            });
        }

        return out;
    }

    /** Room for inline objects, by name. Set a new object to change it, mutating this one does nothing. */
    get inlines(): Record<string, TextInline> {
        return this._style.inlines;
    }

    /** Sets {@link SilkText.inlines}. */
    set inlines(v: Record<string, TextInline>) {
        this._set('inlines', v);
    }

    /** Most lines to show, 0 for no limit. See {@link SilkTextStyle.maxLines}. */
    get maxLines(): number {
        return this._style.maxLines;
    }

    /** Sets {@link SilkText.maxLines}. */
    set maxLines(v: number) {
        this._set('maxLines', v);
    }

    /** Widest the text may be when it does not wrap, 0 for no limit. See {@link SilkTextStyle.maxWidth}. */
    get maxWidth(): number {
        return this._style.maxWidth;
    }

    /** Sets {@link SilkText.maxWidth}. */
    set maxWidth(v: number) {
        this._set('maxWidth', v);
    }

    /** Tallest the text box may be, 0 for no limit. See {@link SilkTextStyle.maxHeight}. */
    get maxHeight(): number {
        return this._style.maxHeight;
    }

    /** Sets {@link SilkText.maxHeight}. */
    set maxHeight(v: number) {
        this._set('maxHeight', v);
    }

    /** What a cut line ends with, or `null` for no mark. */
    get ellipsis(): string | null {
        return this._style.ellipsis;
    }

    /** Sets {@link SilkText.ellipsis}. */
    set ellipsis(v: string | null) {
        this._set('ellipsis', v);
    }

    /** Shrinks the font to fit `maxWidth`, `maxHeight` and `maxLines`. See {@link SilkTextStyle.shrinkToFit}. */
    get shrinkToFit(): boolean {
        return this._style.shrinkToFit;
    }

    /** Sets {@link SilkText.shrinkToFit}. */
    set shrinkToFit(v: boolean) {
        this._set('shrinkToFit', v);
    }

    /** Smallest size `shrinkToFit` goes to, 0 for half the font size. */
    get minFontSize(): number {
        return this._style.minFontSize;
    }

    /** Sets {@link SilkText.minFontSize}. */
    set minFontSize(v: number) {
        this._set('minFontSize', v);
    }

    /** Tab stops every this many space widths. */
    get tabSize(): number {
        return this._style.tabSize;
    }

    /** Sets {@link SilkText.tabSize}. */
    set tabSize(v: number) {
        this._set('tabSize', v);
    }

    /** The font size the text is drawn at: `fontSize`, or smaller when `shrinkToFit` had to shrink it. */
    get renderedFontSize(): number {
        this.updateText();

        return this._size;
    }

    /** True when the text did not fit its limits and was cut. */
    get truncated(): boolean {
        return this.layout.truncated;
    }

    /** Where lines may break without spaces: `normal` or `keep-all`. */
    get wordBreak(): WordBreak {
        return this._style.wordBreak;
    }

    /** Sets {@link SilkText.wordBreak}. */
    set wordBreak(v: WordBreak) {
        this._set('wordBreak', v);
    }

    override get bounds(): Bounds {
        this.updateText();

        return super.bounds;
    }

    /** @internal Pixi reads this right before drawing: the moment to lay out a changed text. */
    override get isRenderable(): boolean {
        this.updateText();

        return super.isRenderable;
    }

    /** Hit test against the text box (local coordinates). */
    override containsPoint(point: PointData): boolean {
        this.updateText();

        return this.geometry.localBounds.containsPoint(point.x, point.y);
    }

    /**
     * Lays the text out and bakes missing glyphs now. Happens on its own before the next frame and
     * whenever you read the size, so you rarely need to call it.
     */
    updateText(): void {
        const atlas = this.atlas;

        if (!this._dirty && this._version === atlas.version) return;
        // a full atlas starts over mid-layout: the glyphs placed before that moved, so lay out again
        for (let attempt = 0; attempt < 2; attempt++) {
            const version = atlas.version;

            this._build();
            if (atlas.version === version) break;
        }
        this._dirty = false;
        this._version = atlas.version;
        atlas.flush();
    }

    /** @internal Sends the text to the Canvas 2D pipe on the Canvas renderer, and to the mesh pipe on a GPU. */
    override collectRenderablesSimple(set: InstructionSet, renderer: Renderer, layer: RenderLayer): void {
        routePipe(this, renderer, 'mesh');
        super.collectRenderablesSimple(set, renderer, layer);
    }

    /**
     * @internal What the Canvas renderer draws this text from, since it cannot sample the
     * distance field: the layout, the font and the paint uniforms. `pixi-silk/canvas` does the drawing.
     */
    _canvasText(): CanvasText | null {
        this.updateText();
        const layout = this._layout;
        const s = this._style;

        if (!layout || this._count === 0) return null;

        return {
            glyphs: layout.glyphs,
            x: this._ox,
            y: this._oy,
            width: layout.width,
            height: layout.height,
            font: fontString({ family: s.fontFamily, weight: s.fontWeight, style: s.fontStyle }, this._size),
            dilate: s.dilate,
            shadowX: s.shadow?.offsetX ?? 0,
            shadowY: s.shadow?.offsetY ?? 0,
            uniforms: this._uniforms.uniforms as Record<string, Float32Array>,
        };
    }

    override destroy(options?: DestroyOptions): void {
        if (this._gradKey) GradientAtlas.shared.release(this._gradKey);
        this._gradKey = null;
        const geometry = this.geometry;
        const shader = this.shader;

        super.destroy(options);
        geometry.destroy(true);
        if (shader) this.atlas.untrack(shader);
        shader?.destroy();
    }

    // ------------------------------------------------------------------------------ internals

    /** The inline boxes in layout terms: advance with margins, and the height above and below the baseline. */
    private _resolveInlines(font: FontSpec, k: number, ascent: number, descent: number): Record<string, InlineMetrics> {
        const out: Record<string, InlineMetrics> = {};
        const names = Object.keys(this._style.inlines);

        this._inlineBoxes = {};
        if (!names.length) return out;
        // the middle of capitals and digits, or of the letters themselves in text that has neither
        // (Arabic, Chinese, lower case): an icon then centres on what is written next to it
        const plain = this._text.replace(/\{[\w-]+\}/g, '').replace(/\s+/g, '');
        let middle = (this.atlas.ink(font, 'H').ascent * k || ascent * 0.7) / 2;

        if (plain && !/[\p{Lu}\p{Nd}]/u.test(plain)) {
            const m = this.atlas.measure(font, plain);

            if (m.ascent + m.descent > 0) middle = ((m.ascent - m.descent) / 2) * k;
        }

        for (const name of names) {
            const d = this._style.inlines[name];
            const h = Math.max(0, d.height);
            const margin = d.margin ?? 0;
            // top of the box, measured up from the baseline
            let top: number;

            switch (d.align ?? 'middle') {
                case 'baseline':
                    top = h;
                    break;
                case 'center':
                    top = (ascent - descent) / 2 + h / 2;
                    break;
                case 'top':
                    top = ascent;
                    break;
                case 'bottom':
                    top = h - descent;
                    break;
                default:
                    top = middle + h / 2;
            }
            top -= d.offsetY ?? 0;
            this._inlineBoxes[name] = { width: Math.max(0, d.width), height: h, margin, top };
            out[name] = { width: Math.max(0, d.width) + 2 * margin, ascent: top, descent: h - top };
        }

        return out;
    }

    private _set<K extends keyof ResolvedTextStyle>(key: K, value: ResolvedTextStyle[K]): void {
        if (this._style[key] === value) return;
        this._style[key] = value;
        this._invalidate();
    }

    private _invalidate(): void {
        if (this._dirty) return;
        this._dirty = true;
        this.onViewUpdate();
    }

    private _build(): void {
        const s = this._style;
        const atlas = this.atlas;
        const font: FontSpec = { family: s.fontFamily, weight: s.fontWeight, style: s.fontStyle };
        const fm = atlas.metrics(font);
        const reach =
            Math.max(0, s.dilate) + (s.outline && (s.outline.alpha ?? 1) > 0 ? Math.max(0, s.outline.width) : 0);
        const lay = (size: number, maxLines: number, cut: boolean): TextLayout => {
            const k = size / atlas.size;
            const f = size / s.fontSize;

            return layoutText(
                this._text,
                {
                    ascent: fm.ascent * k,
                    descent: fm.descent * k,
                    letterSpacing: s.letterSpacing * f,
                    lineHeight: s.lineHeight > 0 ? s.lineHeight * f : undefined,
                    align: s.align,
                    direction: s.direction,
                    wordWrap: s.wordWrap,
                    wordWrapWidth: s.wordWrapWidth,
                    breakWords: s.breakWords,
                    tabularNumbers: s.tabularNumbers,
                    kerning: s.kerning,
                    wordBreak: s.wordBreak,
                    tabSize: s.tabSize,
                    inlines: this._resolveInlines(font, k, fm.ascent * k, fm.descent * k),
                    maxLines: cut ? maxLines : 0,
                    maxWidth: cut && s.maxWidth > 0 ? s.maxWidth : undefined,
                    ellipsis: s.ellipsis,
                },
                {
                    advance: (c) => atlas.advance(font, c) * k,
                    kerning: (a, b) => atlas.kerning(font, a, b) * k,
                    // lines fit the ink plus the outline, so stacked marks of two lines never touch
                    ink: (c) => {
                        const i = atlas.ink(font, c);

                        return { ascent: i.ascent * k + reach, descent: i.descent * k + reach };
                    },
                },
            );
        };
        const fits = (l: TextLayout): boolean =>
            (s.maxWidth <= 0 || s.wordWrap || l.width <= s.maxWidth + 1e-6) &&
            (s.maxHeight <= 0 || l.height <= s.maxHeight + 1e-6) &&
            (s.maxLines <= 0 || l.lines.length <= s.maxLines);
        let size = s.fontSize;
        let layout = lay(size, 0, false);

        // shrink: the largest size between minFontSize and fontSize that fits, found by bisection
        if (s.shrinkToFit && !fits(layout)) {
            let lo = Math.min(s.fontSize, s.minFontSize > 0 ? s.minFontSize : s.fontSize / 2);
            let hi = s.fontSize;

            if (fits(lay(lo, 0, false))) {
                for (let i = 0; i < 8 && hi - lo > 0.05; i++) {
                    const mid = (lo + hi) / 2;

                    if (fits(lay(mid, 0, false))) lo = mid;
                    else hi = mid;
                }
            }
            size = lo;
            layout = lay(size, 0, false);
        }
        // what still does not fit is cut, and its last line ends in the ellipsis
        if (!fits(layout)) {
            let lines = s.maxLines > 0 ? s.maxLines : Number.POSITIVE_INFINITY;

            if (s.maxHeight > 0 && layout.height > s.maxHeight) {
                const font = layout.ascent + layout.descent;

                lines = Math.min(lines, Math.max(1, Math.floor((s.maxHeight - font) / layout.lineHeight + 1e-6) + 1));
            }
            layout = lay(size, Number.isFinite(lines) ? lines : 0, true);
        }
        const k = size / atlas.size;

        this._size = size;
        const ox = -this.anchor.x * layout.width;
        const oy = -this.anchor.y * layout.height;
        const shadow = s.shadow && (s.shadow.alpha ?? 1) > 0 ? s.shadow : null;
        const outline = s.outline && s.outline.width > 0 && (s.outline.alpha ?? 1) > 0 ? s.outline : null;
        const glyphs = layout.glyphs;
        // shadow under everything, then every outline, then every fill: an outline never covers the
        // letter before it where glyphs touch
        const passes: [layer: number, mode: number][] = [];

        if (shadow) passes.push([1, 0]);
        if (outline) passes.push([0, 1], [0, 2]);
        else passes.push([0, 0]);
        this._layout = layout;
        this._ox = ox;
        this._oy = oy;
        this._passes = passes.length;
        this._ensure(glyphs.length * passes.length);
        const f = this._f;
        const bounds = this.geometry.localBounds;
        const pad = atlas.pad * k;
        let n = 0;

        bounds.clear();
        bounds.addFrame(ox, oy, ox + layout.width, oy + layout.height);
        for (const [layer, mode] of passes) {
            const dx = layer ? (shadow?.offsetX ?? 0) : 0;
            const dy = layer ? (shadow?.offsetY ?? 0) : 0;
            // how far past the ink this pass paints
            const reach = Math.max(0, s.dilate) + (outline ? outline.width : 0) + (layer ? (shadow?.blur ?? 4) : 0);

            for (const pg of glyphs) {
                if (pg.inline) continue;
                const g = atlas.glyph(font, pg.char);

                if (g.w === 0) continue;
                const o = n * STRIDE;
                const x0 = ox + pg.x + g.left * k + dx;
                const y0 = oy + pg.y + g.top * k + dy;

                // the ink, not the padded cell, so a stacked mark or an overhang never gets culled or clipped
                bounds.addFrame(
                    x0 + pad - reach,
                    y0 + pad - reach,
                    x0 + g.w * k - pad + reach,
                    y0 + g.h * k - pad + reach,
                );

                f[o] = x0;
                f[o + 1] = y0;
                f[o + 2] = x0 + g.w * k;
                f[o + 3] = y0 + g.h * k;
                f[o + 4] = g.x;
                f[o + 5] = g.y;
                f[o + 6] = g.x + g.w;
                f[o + 7] = g.y + g.h;
                f[o + 8] = layer;
                f[o + 9] = mode;
                // colour glyphs (emoji) read their colours from the atlas's colour texture
                f[o + 10] = g.color ? g.color.x : -1;
                f[o + 11] = g.color ? g.color.y : -1;
                n++;
            }
        }
        this._count = n;
        const geometry = this.geometry;

        geometry.instanceCount = n;
        geometry.instanceBuffer.update(Math.max(n, 1) * STRIDE * 4);
        this._paint(s, k, ox, oy, layout);
    }

    private _paint(s: ResolvedTextStyle, k: number, ox: number, oy: number, layout: TextLayout): void {
        const u = this._uniforms.uniforms as Record<string, Float32Array>;
        const atlas = this.atlas;
        const fill = s.fill;
        const paint = u.uPaint;

        paint.fill(0);
        if (fill instanceof Gradient) {
            u.uFill.set([1, 1, 1, 1]);
            const row = GradientAtlas.shared.acquire(fill);

            if (this._gradKey) GradientAtlas.shared.release(this._gradKey);
            this._gradKey = fill.key;
            const g = this._scratch;
            const frame = { x: ox, y: oy, w: layout.width, h: layout.height };

            // linear, radial and conic; other kinds run left to right across the box
            if (fill.kind >= 1 && fill.kind <= 3) {
                fill.resolve(frame, g, 0);
                paint[0] = fill.kind;
            } else {
                g.set([ox, oy, ox + layout.width, oy]);
                paint[0] = 1;
            }
            u.uGrad.set(g);
            paint[1] = row;
            paint[2] = EXTEND[fill.extend];
        } else {
            if (this._gradKey) GradientAtlas.shared.release(this._gradKey);
            this._gradKey = null;
            premultiply(u.uFill, fill, 1);
        }
        const outline = s.outline;
        const shadow = s.shadow;

        premultiply(u.uOutline, outline?.color ?? 0x000000, outline ? (outline.alpha ?? 1) : 0);
        premultiply(u.uShadow, shadow?.color ?? 0x000000, shadow ? (shadow.alpha ?? 1) : 0);
        u.uParams.set([atlas.radius, atlas.cutoff, k, this._size]);
        u.uFx.set([s.dilate, outline ? Math.max(0, outline.width) : 0, shadow ? (shadow.blur ?? 4) : 0, s.aaWidth]);
        this._uniforms.update();
    }

    private _ensure(instances: number): void {
        const need = instances * STRIDE;

        if (need <= this._f.length) return;
        const bigger = new Float32Array(Math.max(this._f.length * 2, need));

        this._f = bigger;
        this.geometry.instanceBuffer.data = bigger;
    }
}

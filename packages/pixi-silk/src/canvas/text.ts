import type { CanvasText } from '../shader-slot';
import type { Painter } from './paint';

/**
 * Draws a SilkText on Canvas 2D from the layout the shader path uses. The ink is `fillText`,
 * the outline and a positive `dilate` are `strokeText` with round joins, and the shadow is a
 * Canvas shadow. A negative `dilate` and `aaWidth` do nothing here. The painter must be set up
 * for the object: `begin()` called and the context under the local transform.
 */
export function drawSilkText(painter: Painter, text: CanvasText): void {
    const u = text.uniforms;
    const ctx = painter.ctx;
    const ox = text.x;
    const oy = text.y;
    const grow = Math.max(0, text.dilate);
    const line = u.uOutline[3] > 0 ? u.uFx[1] : 0;
    const straight = (c: Float32Array): string => {
        const a = Math.max(c[3], 1e-6);

        return painter.css(c[0] / a, c[1] / a, c[2] / a, c[3]);
    };
    // every glyph where the layout put it: a line `width` wide around it, then its ink
    const each = (x: CanvasRenderingContext2D, width: number, ink: boolean): void => {
        x.font = text.font;
        x.textBaseline = 'alphabetic';
        x.textAlign = 'left';
        x.direction = 'ltr';
        x.lineJoin = 'round';
        x.lineWidth = 2 * width;
        for (const pg of text.glyphs) {
            if (pg.inline) continue;
            if (width > 0) x.strokeText(pg.char, ox + pg.x, oy + pg.y);
            if (ink) x.fillText(pg.char, ox + pg.x, oy + pg.y);
        }
    };
    const reach = grow + line;
    const box = [ox - reach, oy - reach, ox + text.width + reach, oy + text.height + reach];

    if (u.uShadow[3] > 0) {
        painter.shadow(
            straight(u.uShadow),
            Math.max(u.uFx[2] * 0.5, 0.5 / painter.scale),
            text.shadowX,
            text.shadowY,
            (x) => each(x, reach, true),
            // a line and its ink overlap: one shadow for both
            reach > 0 ? box : undefined,
        );
    }
    if (line > 0) {
        ctx.strokeStyle = straight(u.uOutline);
        each(ctx, reach, false);
    }
    const kind = u.uPaint[0];
    const style =
        (kind > 0 ? painter.gradient(kind, u.uPaint[1], u.uPaint[2], u.uGrad, box, [1, 1, 1, 1]) : null) ??
        straight(u.uFill);

    ctx.fillStyle = ctx.strokeStyle = style;
    each(ctx, grow, true);
}

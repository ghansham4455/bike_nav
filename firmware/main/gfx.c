#include <stdlib.h>
#include <string.h>
#include "gfx.h"
#include "assets.h"

uint8_t gfx_fb[GFX_SIZE];
static int cx0 = 0, cy0 = 0, cx1 = GFX_W, cy1 = GFX_H;

void gfx_unclip(void) { cx0 = 0; cy0 = 0; cx1 = GFX_W; cy1 = GFX_H; }

void gfx_clip(int x, int y, int w, int h)
{
    cx0 = x < 0 ? 0 : x;
    cy0 = y < 0 ? 0 : y;
    cx1 = x + w > GFX_W ? GFX_W : x + w;
    cy1 = y + h > GFX_H ? GFX_H : y + h;
}

void gfx_clear(void)
{
    memset(gfx_fb, 0, sizeof(gfx_fb));
    gfx_unclip();
}

void gfx_px(int x, int y, int color)
{
    if (x < cx0 || y < cy0 || x >= cx1 || y >= cy1) return;
    uint8_t *b = &gfx_fb[x + (y >> 3) * GFX_W];
    uint8_t m = (uint8_t)(1 << (y & 7));
    if (color == WHITE) *b |= m;
    else if (color == BLACK) *b &= (uint8_t)~m;
    else *b ^= m;
}

void gfx_rect(int x, int y, int w, int h, int color)
{
    for (int j = 0; j < h; j++)
        for (int i = 0; i < w; i++) gfx_px(x + i, y + j, color);
}

// Cohen-Sutherland against a box a little larger than the screen, so that a point
// far off screen does not cost thousands of steps.
#define LO_X (-8)
#define LO_Y (-8)
#define HI_X 135
#define HI_Y 71

static int outcode(int x, int y)
{
    return (x < LO_X) | ((x > HI_X) << 1) | ((y < LO_Y) << 2) | ((y > HI_Y) << 3);
}

static int clip_line(int *x0, int *y0, int *x1, int *y1)
{
    int a = outcode(*x0, *y0), b = outcode(*x1, *y1);
    for (int guard = 0; guard < 8; guard++) {
        if (!(a | b)) return 1;
        if (a & b) return 0;
        int code = a ? a : b, x, y;
        int64_t dx = *x1 - *x0, dy = *y1 - *y0;
        if (code & 3) {
            x = (code & 1) ? LO_X : HI_X;
            y = *y0 + (int)(dy * (x - *x0) / dx);
        } else {
            y = (code & 4) ? LO_Y : HI_Y;
            x = *x0 + (int)(dx * (y - *y0) / dy);
        }
        if (code == a) { *x0 = x; *y0 = y; a = outcode(x, y); }
        else { *x1 = x; *y1 = y; b = outcode(x, y); }
    }
    return 0;
}

static void brush(int x, int y, int width, int color)
{
    if (width <= 1) { gfx_px(x, y, color); return; }
    int o = (width - 1) / 2;
    for (int j = 0; j < width; j++)
        for (int i = 0; i < width; i++) {
            // Rounded corners make thick diagonals look even.
            if (width >= 3 && (i == 0 || i == width - 1) && (j == 0 || j == width - 1)) continue;
            gfx_px(x - o + i, y - o + j, color);
        }
}

static void walk(int x0, int y0, int x1, int y1, int width, int color, int gap, int size, int *run)
{
    if (!clip_line(&x0, &y0, &x1, &y1)) return;
    int dx = abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
    int dy = -abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
    int err = dx + dy;
    for (;;) {
        if (!run) {
            brush(x0, y0, width, color);
        } else {
            if (*run % gap == 0) gfx_rect(x0, y0, size, size, color);
            (*run)++;
        }
        if (x0 == x1 && y0 == y1) break;
        int e2 = 2 * err;
        if (e2 >= dy) { err += dy; x0 += sx; }
        if (e2 <= dx) { err += dx; y0 += sy; }
    }
}

void gfx_line(int x0, int y0, int x1, int y1, int width, int color)
{
    walk(x0, y0, x1, y1, width, color, 1, 1, 0);
}

void gfx_dots(int x0, int y0, int x1, int y1, int gap, int size, int color, int *run)
{
    walk(x0, y0, x1, y1, 1, color, gap, size, run);
}

void gfx_tri(int x0, int y0, int x1, int y1, int x2, int y2, int color)
{
    int t;
#define SWAP(a, b) (t = a, a = b, b = t)
    if (y1 < y0) { SWAP(x0, x1); SWAP(y0, y1); }
    if (y2 < y0) { SWAP(x0, x2); SWAP(y0, y2); }
    if (y2 < y1) { SWAP(x1, x2); SWAP(y1, y2); }
#undef SWAP
    for (int y = y0; y <= y2; y++) {
        int a = y2 == y0 ? x0 : x0 + (x2 - x0) * (y - y0) / (y2 - y0);
        int b;
        if (y < y1) b = x0 + (x1 - x0) * (y - y0) / (y1 - y0);
        else b = y2 == y1 ? x1 : x1 + (x2 - x1) * (y - y1) / (y2 - y1);
        int lo = a < b ? a : b, hi = a < b ? b : a;
        for (int x = lo; x <= hi; x++) gfx_px(x, y, color);
    }
}

void gfx_disc(int cx, int cy, int r, int color)
{
    for (int y = -r; y <= r; y++)
        for (int x = -r; x <= r; x++)
            if (x * x + y * y <= r * r + r) gfx_px(cx + x, cy + y, color);
}

void gfx_ring(int cx, int cy, int r, int color)
{
    int inner = (r - 1) * (r - 1) + (r - 1);
    for (int y = -r; y <= r; y++)
        for (int x = -r; x <= r; x++) {
            int d = x * x + y * y;
            if (d <= r * r + r && d > inner) gfx_px(cx + x, cy + y, color);
        }
}

int gfx_text_w(const char *s, int scale)
{
    int n = (int)strlen(s);
    return n ? (n * 6 - 1) * scale : 0;
}

void gfx_text(int x, int y, const char *s, int scale, int color)
{
    for (; *s; s++, x += 6 * scale) {
        unsigned char ch = (unsigned char)*s;
        if (ch < 32 || ch > 122) continue;
        for (int col = 0; col < 5; col++) {
            uint8_t bits = FONT[ch - 32][col];
            for (int row = 0; row < 7; row++)
                if (bits & (1 << row)) gfx_rect(x + col * scale, y + row * scale, scale, scale, color);
        }
    }
}

void gfx_center(int cx, int y, const char *s, int scale, int color)
{
    gfx_text(cx - gfx_text_w(s, scale) / 2, y, s, scale, color);
}

int gfx_big_w(const char *s, int scale)
{
    int w = 0;
    for (; *s; s++) w += (*s == '.' ? 3 : 10) + 2;
    return w ? (w - 2) * scale : 0;
}

void gfx_big(int x, int y, const char *s, int scale, int color)
{
    for (; *s; s++) {
        if (*s == '.') {
            gfx_rect(x, y + 13 * scale, 3 * scale, 3 * scale, color);
            x += 5 * scale;
            continue;
        }
        if (*s >= '0' && *s <= '9') {
            for (int row = 0; row < 16; row++)
                for (int col = 0; col < 10; col++)
                    if (BIG_DIGITS[*s - '0'][row] & (1 << (9 - col)))
                        gfx_rect(x + col * scale, y + row * scale, scale, scale, color);
        }
        x += 12 * scale;
    }
}

int gfx_sin(int angle)
{
    int a = angle & 1023;
    if (a <= 256) return SINE[a];
    if (a <= 512) return SINE[512 - a];
    if (a <= 768) return -SINE[a - 512];
    return -SINE[1024 - a];
}

int gfx_cos(int angle) { return gfx_sin(angle + 256); }

int gfx_heading(int east, int north)
{
    if (!east && !north) return 0;
    int ax = abs(east), ay = abs(north);
    int t = ax <= ay ? ATAN[(int)((int64_t)ax * 256 / ay)] : 256 - ATAN[(int)((int64_t)ay * 256 / ax)];
    if (north >= 0) return east >= 0 ? t : (1024 - t) & 1023;
    return east >= 0 ? 512 - t : 512 + t;
}

int32_t gfx_isqrt(int64_t v)
{
    int64_t r = 0, bit = (int64_t)1 << 46;
    while (bit > v) bit >>= 2;
    while (bit) {
        if (v >= r + bit) { v -= r + bit; r = (r >> 1) + bit; }
        else r >>= 1;
        bit >>= 2;
    }
    return (int32_t)r;
}

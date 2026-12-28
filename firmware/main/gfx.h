// Integer-only drawing on a 128x64 1-bit framebuffer in SH1106 page layout.
// The ESP32-C3 has no FPU, so nothing here uses floating point.
// app/js/gfx.js is the same code for the preview; tools/parity.mjs keeps them equal.
#pragma once
#include <stdint.h>

#define GFX_W 128
#define GFX_H 64
#define GFX_SIZE (GFX_W * GFX_H / 8)

enum { BLACK = 0, WHITE = 1, INVERT = 2 };

extern uint8_t gfx_fb[GFX_SIZE];

void gfx_clear(void);
void gfx_clip(int x, int y, int w, int h);
void gfx_unclip(void);
void gfx_px(int x, int y, int color);
void gfx_rect(int x, int y, int w, int h, int color);
void gfx_line(int x0, int y0, int x1, int y1, int width, int color);
// Draws every `gap`-th step only (dotted), or punches 2x2 holes every `gap` steps.
// `*run` carries the distance from one segment to the next.
void gfx_dots(int x0, int y0, int x1, int y1, int gap, int size, int color, int *run);
void gfx_tri(int x0, int y0, int x1, int y1, int x2, int y2, int color);
void gfx_disc(int cx, int cy, int r, int color);
void gfx_ring(int cx, int cy, int r, int color);
int gfx_text_w(const char *s, int scale);
void gfx_text(int x, int y, const char *s, int scale, int color);
void gfx_center(int cx, int y, const char *s, int scale, int color);
int gfx_big_w(const char *s, int scale);
void gfx_big(int x, int y, const char *s, int scale, int color);

int gfx_sin(int angle);             // 1024 steps per turn, result scaled by 16384
int gfx_cos(int angle);
int gfx_heading(int east, int north);  // clockwise from north, 0..1023
int32_t gfx_isqrt(int64_t v);

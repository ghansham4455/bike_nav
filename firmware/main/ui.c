#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "gfx.h"
#include "ui.h"

#define SPLASH_MS 1800
#define LOST_MS 5000
#define FORGET_MS 60000
#define SLIDE_MS 240
#define TURN_NOW_M 40

enum { SCR_SPLASH, SCR_WAITING, SCR_READY, SCR_RIDE, SCR_TURN, SCR_OFF, SCR_ARRIVED };

// Route window in decimetres, plus distance along it.
static int32_t px[UI_MAX_POINTS], py[UI_MAX_POINTS], cum[UI_MAX_POINTS];
static int points;
static uint8_t route_id;

static uint8_t stage[UI_MAX_POINTS * 4];
static int stage_len, stage_next;
static uint8_t stage_id;

static struct {
    bool valid;
    uint8_t route_id, mode, turn, flags, eta_h, eta_m;
    char name[23];
    int32_t along, turn_at;
    uint32_t remaining, total, rx;
    uint16_t speed, minutes;
} st;

static bool linked;
static uint32_t unlinked_at;
static int zoom_pref, night;            // zoom: 0 auto, 1 near, 2 far
static uint32_t toast_until;
static const char *toast;

// Animation state: what is on screen, easing towards what the phone last said.
static int32_t shown_along;
static int heading16;                   // 1/16 of an angle step
static int scale16 = 640;               // decimetres per pixel, times 16
static uint32_t last_frame;
static int screen = SCR_SPLASH;
static uint32_t screen_since, slide_since;
static bool sliding;
static uint8_t last_out[GFX_SIZE], slide_from[GFX_SIZE];

static uint32_t u32(const uint8_t *p)
{
    return (uint32_t)p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}
static uint16_t u16(const uint8_t *p) { return (uint16_t)(p[0] | p[1] << 8); }

/* ---------- input ---------- */

static void load_route(void)
{
    int n = stage_len / 4;
    if (n < 2) return;
    for (int i = 0; i < n; i++) {
        px[i] = (int16_t)u16(&stage[i * 4]) * 10;
        py[i] = (int16_t)u16(&stage[i * 4 + 2]) * 10;
        if (i) {
            int64_t dx = px[i] - px[i - 1], dy = py[i] - py[i - 1];
            cum[i] = cum[i - 1] + gfx_isqrt(dx * dx + dy * dy);
        }
    }
    points = n;
    route_id = stage_id;
}

static void route_packet(const uint8_t *d, int len)
{
    if (len < 4) return;
    int chunk = d[2], count = d[3], size = len - 4;
    if (chunk == 0) { stage_len = 0; stage_next = 0; stage_id = d[1]; }
    if (d[1] != stage_id || chunk != stage_next || stage_len + size > (int)sizeof(stage)) return;
    memcpy(stage + stage_len, d + 4, (size_t)size);
    stage_len += size;
    stage_next++;
    if (stage_next == count) load_route();
}

static void state_packet(const uint8_t *d, int len, uint32_t now)
{
    if (len < 28 || len < 28 + d[7]) return;
    bool jumped = !st.valid || st.route_id != d[1];
    st.valid = true;
    st.route_id = d[1];
    st.mode = d[2];
    st.turn = d[3];
    st.flags = d[4];
    st.eta_h = d[5];
    st.eta_m = d[6];
    int n = d[7] > 22 ? 22 : d[7];
    memcpy(st.name, d + 28, (size_t)n);
    st.name[n] = 0;
    st.along = (int32_t)u32(d + 8);
    st.turn_at = (int32_t)u32(d + 12);
    st.remaining = u32(d + 16);
    st.total = u32(d + 20);
    st.speed = u16(d + 24);
    st.minutes = u16(d + 26);
    st.rx = now;
    if (jumped || abs(st.along - shown_along) > 1000) {
        shown_along = st.along;
        heading16 = -1;                 // take the new heading without a spin
    }
}

void ui_packet(const uint8_t *data, int len, uint32_t now)
{
    if (len < 1) return;
    if (data[0] == PKT_ROUTE) route_packet(data, len);
    else if (data[0] == PKT_STATE) state_packet(data, len, now);
}

void ui_connected(bool connected, uint32_t now)
{
    if (linked && !connected) unlinked_at = now;
    linked = connected;
}

void ui_button(bool long_press, uint32_t now)
{
    static const char *const ZOOMS[] = { "ZOOM AUTO", "ZOOM NEAR", "ZOOM FAR" };
    if (long_press) {
        night = !night;
        toast = night ? "NIGHT MODE" : "DAY MODE";
    } else {
        zoom_pref = (zoom_pref + 1) % 3;
        toast = ZOOMS[zoom_pref];
    }
    toast_until = now + 1200;
}

void ui_set_prefs(int zoom, int n) { zoom_pref = (zoom >= 0 && zoom <= 2) ? zoom : 0; night = n != 0; }
void ui_get_prefs(int *zoom, int *n) { *zoom = zoom_pref; *n = night; }

uint8_t ui_contrast(uint32_t now)
{
    if (screen == SCR_WAITING && now - screen_since > FORGET_MS) return 0x08;
    return night ? 0x10 : 0xCF;
}

/* ---------- shared pieces ---------- */

// Arrow paths in a 24x24 box; the last point is the tip.
typedef struct { int n; int8_t p[6][2]; } path_t;
static const path_t PATHS[] = {
    [TURN_STRAIGHT]     = { 2, { {12, 23}, {12, 1} } },
    [TURN_RIGHT]        = { 3, { {6, 23}, {6, 9}, {22, 9} } },
    [TURN_SLIGHT_RIGHT] = { 3, { {7, 23}, {7, 14}, {19, 2} } },
    [TURN_SHARP_RIGHT]  = { 3, { {6, 23}, {6, 6}, {20, 20} } },
    [TURN_UTURN]        = { 6, { {5, 23}, {5, 6}, {9, 3}, {14, 3}, {18, 6}, {18, 21} } },
    [TURN_ROUNDABOUT]   = { 2, { {12, 6}, {12, 0} } },
};

static void flag_icon(int x, int y, int size)
{
    int cell = size / 6;
    gfx_rect(x + size / 8, y, 2, size, WHITE);
    for (int i = 0; i < 4; i++)
        for (int j = 0; j < 3; j++)
            if ((i + j) % 2 == 0) gfx_rect(x + size / 8 + 2 + i * cell, y + 1 + j * cell, cell, cell, WHITE);
}

static void arrow(int x, int y, int size, int turn)
{
    if (turn == TURN_ARRIVE) { flag_icon(x + size / 12, y + 1, size - 2); return; }
    int mirror = 0, kind = turn;
    if (turn == TURN_LEFT) { kind = TURN_RIGHT; mirror = 1; }
    else if (turn == TURN_SLIGHT_LEFT) { kind = TURN_SLIGHT_RIGHT; mirror = 1; }
    else if (turn == TURN_SHARP_LEFT) { kind = TURN_SHARP_RIGHT; mirror = 1; }
    else if (turn > TURN_ARRIVE) kind = TURN_STRAIGHT;
    int width = size / 6 < 3 ? 3 : size / 6;

    if (kind == TURN_ROUNDABOUT) {
        int r = size * 6 / 24;
        for (int i = 0; i < 3; i++) gfx_ring(x + size / 2, y + size / 2, r + i, WHITE);
        gfx_line(x + size / 2, y + size * 23 / 24, x + size / 2, y + size * 19 / 24, width, WHITE);
    }

    const path_t *path = &PATHS[kind];
    int sx[6], sy[6];
    for (int i = 0; i < path->n; i++) {
        int ux = mirror ? 24 - path->p[i][0] : path->p[i][0];
        sx[i] = x + ux * size / 24;
        sy[i] = y + path->p[i][1] * size / 24;
    }
    int tx = sx[path->n - 1], ty = sy[path->n - 1];
    int dx = tx - sx[path->n - 2], dy = ty - sy[path->n - 2];
    int len = gfx_isqrt((int64_t)dx * dx + (int64_t)dy * dy);
    if (len == 0) return;
    int head = size * 8 / 24, half = size * 7 / 24;
    int bx = tx - dx * head / len, by = ty - dy * head / len;
    for (int i = 0; i + 2 < path->n; i++) gfx_line(sx[i], sy[i], sx[i + 1], sy[i + 1], width, WHITE);
    gfx_line(sx[path->n - 2], sy[path->n - 2], bx, by, width, WHITE);
    gfx_tri(tx, ty, bx - dy * half / len, by + dx * half / len, bx + dy * half / len, by - dx * half / len, WHITE);
}

// Short enough to print large: number and unit.
static const char *distance(uint32_t m, char num[8])
{
    if (m >= 9950) { snprintf(num, 8, "%u", (unsigned)((m + 500) / 1000 % 1000)); return "km"; }
    if (m >= 1000) {
        unsigned tenth = (unsigned)((m + 50) / 100);
        snprintf(num, 8, "%u.%u", tenth / 10, tenth % 10);
        return "km";
    }
    if (m >= 100) snprintf(num, 8, "%u", (unsigned)((m + 5) / 10 * 10));
    else snprintf(num, 8, "%u", (unsigned)((m + 2) / 5 * 5));
    return "m";
}

static uint32_t to_turn(void)
{
    int32_t d = (st.turn_at - shown_along) / 10;
    return d > 0 ? (uint32_t)d : 0;
}

static uint32_t remaining(void)
{
    int32_t gone = (shown_along - st.along) / 10;
    int64_t left = (int64_t)st.remaining - gone;
    return left > 0 ? (uint32_t)left : 0;
}

/* ---------- map ---------- */

#define MAP_X 45
#define MAP_H 53
#define RIDER_X 86
#define RIDER_Y 40

static int here_x, here_y, sin_h, cos_h;

static void at_distance(int32_t along, int *x, int *y)
{
    if (along < 0) along = 0;
    if (along > cum[points - 1]) along = cum[points - 1];
    int i = 1;
    while (i < points - 1 && cum[i] < along) i++;
    int32_t span = cum[i] - cum[i - 1], t = along - cum[i - 1];
    *x = px[i - 1] + (span ? (int)((int64_t)(px[i] - px[i - 1]) * t / span) : 0);
    *y = py[i - 1] + (span ? (int)((int64_t)(py[i] - py[i - 1]) * t / span) : 0);
}

// Heading-up: the direction of travel points to the top of the screen.
static void to_screen(int x, int y, int *sx, int *sy)
{
    int64_t dx = x - here_x, dy = y - here_y;
    int64_t right = (dx * cos_h - dy * sin_h) >> 14;
    int64_t up = (dx * sin_h + dy * cos_h) >> 14;
    *sx = RIDER_X + (int)(right * 16 / scale16);
    *sy = RIDER_Y - (int)(up * 16 / scale16);
}

static void grid(void)
{
    int step = scale16 >= 960 ? 1000 : 500;
    int reach = 100 * scale16 / 16;
    int gx0 = (here_x - reach) / step * step, gy0 = (here_y - reach) / step * step;
    for (int gx = gx0; gx <= here_x + reach; gx += step)
        for (int gy = gy0; gy <= here_y + reach; gy += step) {
            int sx, sy;
            to_screen(gx, gy, &sx, &sy);
            gfx_px(sx, sy, WHITE);
        }
}

static void map(uint32_t now)
{
    if (points < 2 || st.route_id != route_id) {
        gfx_center(RIDER_X, 24, "LOADING MAP", 1, WHITE);
        return;
    }
    at_distance(shown_along, &here_x, &here_y);
    int angle = heading16 >> 4;
    sin_h = gfx_sin(angle);
    cos_h = gfx_cos(angle);

    gfx_clip(MAP_X, 0, GFX_W - MAP_X, MAP_H);
    grid();

    int ahead = 1;
    while (ahead < points && cum[ahead] <= shown_along) ahead++;

    // Ridden part: dotted.
    int ax, ay, bx, by, run = 0;
    to_screen(px[0], py[0], &ax, &ay);
    for (int i = 1; i < ahead && i < points; i++, ax = bx, ay = by) {
        to_screen(px[i], py[i], &bx, &by);
        gfx_dots(ax, ay, bx, by, 4, 1, WHITE, &run);
    }
    if (ahead < points) {
        gfx_dots(ax, ay, RIDER_X, RIDER_Y, 4, 1, WHITE, &run);
        // Road ahead: solid, with gaps that flow forwards.
        ax = RIDER_X;
        ay = RIDER_Y;
        for (int i = ahead; i < points; i++, ax = bx, ay = by) {
            to_screen(px[i], py[i], &bx, &by);
            gfx_line(ax, ay, bx, by, 5, WHITE);
        }
        ax = RIDER_X;
        ay = RIDER_Y;
        run = 9 - (int)(now / 70 % 9);
        for (int i = ahead; i < points; i++, ax = bx, ay = by) {
            to_screen(px[i], py[i], &bx, &by);
            gfx_dots(ax, ay, bx, by, 9, 1, BLACK, &run);
        }
    }

    if (st.turn != TURN_ARRIVE && st.turn_at >= shown_along && st.turn_at <= cum[points - 1]) {
        int tx, ty, sx, sy;
        at_distance(st.turn_at, &tx, &ty);
        to_screen(tx, ty, &sx, &sy);
        gfx_disc(sx, sy, 4, WHITE);
        gfx_disc(sx, sy, 2, BLACK);
        gfx_ring(sx, sy, 6 + (int)(now / 160 % 4), WHITE);
    }
    if (st.flags & 1) {
        int sx, sy;
        to_screen(px[points - 1], py[points - 1], &sx, &sy);
        gfx_disc(sx, sy, 2, WHITE);
        flag_icon(sx - 1, sy - 13, 13);
    }

    // Rider, with a dark rim so it stays visible on the road.
    gfx_tri(RIDER_X, RIDER_Y - 9, RIDER_X - 8, RIDER_Y + 8, RIDER_X, RIDER_Y + 4, BLACK);
    gfx_tri(RIDER_X, RIDER_Y - 9, RIDER_X + 8, RIDER_Y + 8, RIDER_X, RIDER_Y + 4, BLACK);
    gfx_tri(RIDER_X, RIDER_Y - 6, RIDER_X - 5, RIDER_Y + 5, RIDER_X, RIDER_Y + 2, WHITE);
    gfx_tri(RIDER_X, RIDER_Y - 6, RIDER_X + 5, RIDER_Y + 5, RIDER_X, RIDER_Y + 2, WHITE);

    // North needle.
    gfx_disc(120, 7, 7, BLACK);
    gfx_ring(120, 7, 6, WHITE);
    int nx = 120 - (sin_h * 5 >> 14), ny = 7 - (cos_h * 5 >> 14);
    int wx = cos_h * 2 >> 14, wy = -sin_h * 2 >> 14;
    gfx_tri(nx, ny, 120 + wx, 7 + wy, 120 - wx, 7 - wy, WHITE);
    gfx_unclip();
}

/* ---------- screens ---------- */

static void draw_ride(uint32_t now)
{
    char num[8], text[16];
    map(now);
    arrow(10, 0, 23, st.turn);
    const char *unit = distance(to_turn(), num);
    gfx_big(22 - gfx_big_w(num, 1) / 2, 26, num, 1, WHITE);
    gfx_center(22, 45, unit, 1, WHITE);
    for (int y = 0; y < MAP_H; y += 2) gfx_px(44, y, WHITE);

    // Trip progress, then distance left, speed and arrival time.
    uint32_t left = remaining();
    int done = st.total > left ? (int)((uint64_t)(st.total - left) * 128 / st.total) : 0;
    for (int x = 0; x < 128; x += 3) gfx_px(x, 54, WHITE);
    gfx_rect(0, 53, done, 3, WHITE);

    unit = distance(left, num);
    snprintf(text, sizeof(text), "%s%s", num, unit);
    gfx_text(0, 57, text, 1, WHITE);
    snprintf(text, sizeof(text), "%ukm/h", (unsigned)((st.speed * 36u + 500) / 1000));
    gfx_center(64, 57, text, 1, WHITE);
    snprintf(text, sizeof(text), "%u:%02u", st.eta_h % 24u, st.eta_m % 60u);
    gfx_text(128 - gfx_text_w(text, 1), 57, text, 1, WHITE);
}

static void draw_turn(uint32_t now, uint32_t age)
{
    char num[8];
    uint32_t m = to_turn();
    int bob = (int)(now / 120 % 4);
    if (bob == 3) bob = 1;
    arrow(3, 2 + bob, 44, st.turn);

    distance(m, num);
    gfx_big(90 - gfx_big_w(num, 2) / 2, 1, num, 2, WHITE);
    gfx_center(90, 37, "METRES", 1, WHITE);

    int fill = m < TURN_NOW_M ? (int)((TURN_NOW_M - m) * 128 / TURN_NOW_M) : 0;
    gfx_rect(0, 48, fill, 2, WHITE);

    gfx_rect(0, 52, 128, 12, WHITE);
    const char *name = st.name[0] ? st.name : "TURN NOW";
    int w = gfx_text_w(name, 1);
    if (w <= 124) {
        gfx_center(64, 54, name, 1, BLACK);
    } else {
        // Scroll long road names.
        int off = (int)(age / 40 % (uint32_t)(w + 32));
        gfx_text(2 - off, 54, name, 1, BLACK);
        gfx_text(2 - off + w + 32, 54, name, 1, BLACK);
    }
    // Three quick flashes to catch the eye.
    if (age < 900 && (age / 150) % 2 == 1) gfx_rect(0, 0, 128, 64, INVERT);
}

static void draw_off(uint32_t now)
{
    int grow = (int)(now / 150 % 6);
    if (grow > 3) grow = 6 - grow;
    gfx_tri(64, 3 - grow, 42 - grow, 37, 86 + grow, 37, WHITE);
    gfx_rect(62, 13, 5, 13, BLACK);
    gfx_rect(62, 29, 5, 5, BLACK);
    gfx_center(64, 42, "OFF ROUTE", 1, WHITE);
    static const char *const DOTS[] = { "REROUTING", "REROUTING.", "REROUTING..", "REROUTING..." };
    gfx_text(31, 54, DOTS[now / 300 % 4], 1, WHITE);
}

static void draw_arrived(uint32_t now)
{
    char num[8], text[16];
    gfx_rect(5, 4, 2, 44, WHITE);
    // Waving chequered flag.
    for (int i = 0; i < 30; i++) {
        int wave = gfx_sin(i * 40 - (int)(now % 100000)) * 3 / 16384 * i / 30;
        for (int j = 0; j < 20; j++)
            if ((i / 5 + j / 5) % 2 == 0 || j == 0 || j == 19 || i == 29) gfx_px(7 + i, 6 + j + wave, WHITE);
    }
    gfx_text(44, 3, "ARRIVED", 2, WHITE);
    const char *unit = distance(st.total, num);
    gfx_big(44, 23, num, 1, WHITE);
    gfx_text(47 + gfx_big_w(num, 1), 32, unit, 1, WHITE);
    snprintf(text, sizeof(text), "%u MIN", (unsigned)st.minutes);
    gfx_text(44, 42, text, 1, WHITE);
    gfx_rect(0, 52, 128, 12, WHITE);
    gfx_center(64, 54, "RIDE SAFE", 1, BLACK);
}

static void logo(int cx, int cy, int size)
{
    gfx_tri(cx, cy - size, cx - size * 3 / 4, cy + size * 3 / 4, cx, cy + size / 4, WHITE);
    gfx_tri(cx, cy - size, cx + size * 3 / 4, cy + size * 3 / 4, cx, cy + size / 4, WHITE);
}

static void draw_splash(uint32_t now)
{
    int t = now < 600 ? (int)now : 600;
    int left = 600 - t;
    logo(64, 18 + left * left / 7200, 14);
    if (now > 500) {
        int w = (int)(now - 500) * 128 / 500;
        gfx_clip(0, 36, w > 128 ? 128 : w, 28);
        gfx_center(64, 38, "BIKENAV", 2, WHITE);
        gfx_center(64, 55, "RIDE SMART", 1, WHITE);
        gfx_unclip();
    }
}

static void draw_waiting(uint32_t now)
{
    gfx_clip(0, 0, 128, 33);
    for (int k = 0; k < 3; k++) {
        int r = (int)(now / 50 % 36) + k * 12;
        if (r >= 36) r -= 36;
        if (r > 10) gfx_ring(64, 16, r, WHITE);
    }
    gfx_disc(64, 16, 10, BLACK);
    // Bluetooth rune.
    gfx_line(64, 8, 64, 24, 1, WHITE);
    gfx_line(64, 8, 68, 12, 1, WHITE);
    gfx_line(68, 12, 60, 20, 1, WHITE);
    gfx_line(64, 24, 68, 20, 1, WHITE);
    gfx_line(68, 20, 60, 12, 1, WHITE);
    gfx_unclip();
    gfx_center(64, 36, "BIKENAV", 2, WHITE);
    gfx_center(64, 55, "OPEN APP TO CONNECT", 1, WHITE);
}

static void draw_ready(uint32_t now)
{
    int bob = (int)(now / 200 % 6);
    if (bob > 3) bob = 6 - bob;
    logo(64, 14 + bob, 11);
    gfx_center(64, 33, "CONNECTED", 2, WHITE);
    gfx_center(64, 54, "PICK A ROUTE", 1, WHITE);
}

/* ---------- frame ---------- */

static int pick_screen(uint32_t now)
{
    if (now < SPLASH_MS) return SCR_SPLASH;
    bool idle = !st.valid || st.mode == MODE_READY;
    if (!linked && (idle || now - unlinked_at > FORGET_MS)) return SCR_WAITING;
    if (idle) return SCR_READY;
    if (st.mode == MODE_OFF_ROUTE) return SCR_OFF;
    if (st.mode == MODE_ARRIVED) return SCR_ARRIVED;
    if (to_turn() <= TURN_NOW_M && st.turn != TURN_ARRIVE) return SCR_TURN;
    return SCR_RIDE;
}

static int ease(int value, int target, int alpha) { return value + (target - value) * alpha / 256; }

static void animate(uint32_t now)
{
    uint32_t dt = now - last_frame;
    last_frame = now;
    if (dt > 250) dt = 250;
    if (!st.valid) return;

    // Carry on at the last known speed between the once-a-second updates.
    uint32_t age = now - st.rx;
    if (age > 3000) age = 3000;
    int32_t target = st.along + (int32_t)((uint32_t)st.speed * age / 10000);
    bool mapped = points >= 2 && st.route_id == route_id;
    if (mapped && target > cum[points - 1]) target = cum[points - 1];
    shown_along = ease(shown_along, target, (int)(dt * 256 / 300));

    if (mapped) {
        int32_t from = shown_along > cum[points - 1] - 250 ? cum[points - 1] - 250 : shown_along;
        int ax, ay, bx, by;
        at_distance(from, &ax, &ay);
        at_distance(from + 250, &bx, &by);
        int want = gfx_heading(bx - ax, by - ay) * 16;
        if (heading16 < 0) {
            heading16 = want;
        } else {
            int diff = ((want - heading16 + 8192) & 16383) - 8192;
            heading16 = (heading16 + diff * (int)dt / 350) & 16383;
        }
    }

    int want = zoom_pref == 1 ? 320 : zoom_pref == 2 ? 1280 : (to_turn() < 140 ? 320 : 640);
    scale16 = ease(scale16, want, (int)(dt * 256 / 500));
}

const uint8_t *ui_render(uint32_t now)
{
    animate(now);
    int next = pick_screen(now);
    if (next != screen) {
        sliding = screen != SCR_SPLASH;
        memcpy(slide_from, last_out, GFX_SIZE);
        slide_since = now;
        screen_since = now;
        screen = next;
    }

    gfx_clear();
    uint32_t age = now - screen_since;
    switch (screen) {
    case SCR_SPLASH: draw_splash(now); break;
    case SCR_WAITING: draw_waiting(now); break;
    case SCR_READY: draw_ready(now); break;
    case SCR_RIDE: draw_ride(now); break;
    case SCR_TURN: draw_turn(now, age); break;
    case SCR_OFF: draw_off(now); break;
    default: draw_arrived(now); break;
    }

    bool lost = !linked || now - st.rx > LOST_MS;
    if (screen >= SCR_RIDE && screen != SCR_ARRIVED && (lost || (st.flags & 2))) {
        int cx = screen == SCR_RIDE ? RIDER_X : 64;
        gfx_rect(cx - 37, 17, 74, 17, BLACK);
        gfx_rect(cx - 36, 18, 72, 15, WHITE);
        if (now / 500 % 2) gfx_rect(cx - 35, 19, 70, 13, BLACK);
        gfx_center(cx, 22, lost ? "SIGNAL LOST" : "GPS LOST", 1, INVERT);
    }
    if (now < toast_until) {
        int w = gfx_text_w(toast, 1) + 10;
        gfx_rect(64 - w / 2 - 1, 1, w + 2, 13, BLACK);
        gfx_rect(64 - w / 2, 2, w, 11, WHITE);
        gfx_center(64, 4, toast, 1, BLACK);
    }

    if (sliding) {
        uint32_t t = now - slide_since;
        if (t >= SLIDE_MS) {
            sliding = false;
        } else {
            int rest = SLIDE_MS - (int)t;
            int shift = 128 - rest * rest * 128 / (SLIDE_MS * SLIDE_MS);
            static uint8_t mix[GFX_SIZE];
            for (int page = 0; page < 8; page++)
                for (int x = 0; x < 128; x++)
                    mix[page * 128 + x] = x < 128 - shift ? slide_from[page * 128 + x + shift]
                                                          : gfx_fb[page * 128 + x - (128 - shift)];
            memcpy(gfx_fb, mix, GFX_SIZE);
        }
    }
    memcpy(last_out, gfx_fb, GFX_SIZE);
    return gfx_fb;
}

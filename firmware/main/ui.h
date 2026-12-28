// What the handlebar shows. Pure C with no ESP-IDF calls, so it also runs on a PC.
// Times are milliseconds since boot. app/js/device.js is the same code for the preview.
#pragma once
#include <stdbool.h>
#include <stdint.h>

#define UI_MAX_POINTS 256

enum { PKT_ROUTE = 1, PKT_STATE = 2 };
enum { MODE_READY = 0, MODE_RIDE = 1, MODE_OFF_ROUTE = 2, MODE_ARRIVED = 3 };
enum {
    TURN_STRAIGHT, TURN_RIGHT, TURN_SLIGHT_RIGHT, TURN_SHARP_RIGHT, TURN_LEFT,
    TURN_SLIGHT_LEFT, TURN_SHARP_LEFT, TURN_UTURN, TURN_ROUNDABOUT, TURN_ARRIVE,
};

void ui_packet(const uint8_t *data, int len, uint32_t now);
void ui_connected(bool connected, uint32_t now);
void ui_button(bool long_press, uint32_t now);
const uint8_t *ui_render(uint32_t now);   // 1024 bytes, ready for the OLED
uint8_t ui_contrast(uint32_t now);
void ui_set_prefs(int zoom, int night);
void ui_get_prefs(int *zoom, int *night);

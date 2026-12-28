#pragma once
#include <stdint.h>
#include "esp_err.h"

esp_err_t oled_init(void);
// Sends only the 8-pixel rows that changed since the last call.
void oled_show(const uint8_t *fb);
void oled_contrast(uint8_t value);

// BikeNav: receives the route from the phone over Bluetooth LE and draws it at 30 fps.
#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "sdkconfig.h"
#include "ble.h"
#include "oled.h"
#include "ui.h"

#define FRAME_MS 33
#define LONG_PRESS_MS 700
#define QUIET_DROP_MS 15000            // connected but silent: cut the link

static const char *TAG = "bikenav";

static void load_prefs(void)
{
    nvs_handle_t nvs;
    uint8_t zoom = 0, night = 0;
    if (nvs_open("bikenav", NVS_READONLY, &nvs) != ESP_OK) return;
    nvs_get_u8(nvs, "zoom", &zoom);
    nvs_get_u8(nvs, "night", &night);
    nvs_close(nvs);
    ui_set_prefs(zoom, night);
}

// The app talks every second. Silence means the link or the phone's page has stalled.
static void watch_link(uint32_t now, bool got_data)
{
    static uint32_t heard_at, quiet_since;
    static bool had_phone, was_connected;
    bool connected = ble_is_connected();
    if (got_data) {
        had_phone = true;
        heard_at = now;
    }
    if (got_data || (connected && !was_connected)) quiet_since = now;
    was_connected = connected;

    if (connected && now - quiet_since > QUIET_DROP_MS) {
        ESP_LOGW(TAG, "nothing from the phone, dropping the link");
        ble_drop();
        quiet_since = now;
    }
    ble_keep_advertising();
    // Only after a phone has talked, so a unit waiting on the desk never reboots in a loop.
    if (CONFIG_BIKENAV_RESTART_SECONDS > 0 && had_phone &&
        now - heard_at > CONFIG_BIKENAV_RESTART_SECONDS * 1000U) {
        ESP_LOGW(TAG, "phone lost, restarting");
        esp_restart();
    }
}

static void save_prefs(void)
{
    nvs_handle_t nvs;
    int zoom, night;
    ui_get_prefs(&zoom, &night);
    if (nvs_open("bikenav", NVS_READWRITE, &nvs) != ESP_OK) return;
    nvs_set_u8(nvs, "zoom", (uint8_t)zoom);
    nvs_set_u8(nvs, "night", (uint8_t)night);
    nvs_commit(nvs);
    nvs_close(nvs);
}

// Short press: zoom. Hold: night mode.
static void poll_button(uint32_t now)
{
    static uint32_t since;
    static bool down, long_done;
    bool pressed = gpio_get_level(CONFIG_BIKENAV_BUTTON_GPIO) == 0;
    if (pressed && !down) {
        since = now;
        long_done = false;
    } else if (pressed && !long_done && now - since >= LONG_PRESS_MS) {
        long_done = true;
        ui_button(true, now);
        save_prefs();
    } else if (!pressed && down && !long_done && now - since >= 30) {
        ui_button(false, now);
        save_prefs();
    }
    down = pressed;
}

void app_main(void)
{
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(err);
    load_prefs();

    const gpio_config_t button = {
        .pin_bit_mask = 1ULL << CONFIG_BIKENAV_BUTTON_GPIO,
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
    };
    ESP_ERROR_CHECK(gpio_config(&button));

    QueueHandle_t queue = xQueueCreate(12, sizeof(ble_packet_t));
    ble_start(queue);
    bool display = oled_init() == ESP_OK;

    static ble_packet_t packet;
    TickType_t tick = xTaskGetTickCount();
    for (;;) {
        uint32_t now = (uint32_t)(esp_timer_get_time() / 1000);
        ui_connected(ble_is_connected(), now);
        bool got_data = false;
        while (xQueueReceive(queue, &packet, 0) == pdTRUE) {
            ui_packet(packet.data, packet.len, now);
            got_data = true;
        }
        watch_link(now, got_data);
        poll_button(now);

        static uint32_t tried;
        if (!display && now - tried > 2000) {   // plugged in late, or a bad start
            tried = now;
            display = oled_init() == ESP_OK;
        }

        const uint8_t *frame = ui_render(now);
        if (display) {
            oled_show(frame);
            oled_contrast(ui_contrast(now));
        }

        static uint32_t slowest, reported;
        uint32_t took = (uint32_t)(esp_timer_get_time() / 1000) - now;
        if (took > slowest) slowest = took;
        if (now - reported >= 10000) {
            ESP_LOGI(TAG, "slowest frame %u ms, free heap %u", (unsigned)slowest,
                     (unsigned)esp_get_free_heap_size());
            slowest = 0;
            reported = now;
        }
        xTaskDelayUntil(&tick, pdMS_TO_TICKS(FRAME_MS));
    }
}

#include <string.h>
#include "driver/i2c_master.h"
#include "esp_log.h"
#include "sdkconfig.h"
#include "oled.h"

#ifdef CONFIG_BIKENAV_OLED_SH1106
#define COLUMN_OFFSET 2          // the SH1106 has 132 columns for 128 pixels
#else
#define COLUMN_OFFSET 0
#endif

static const char *TAG = "oled";
static i2c_master_bus_handle_t bus;
static i2c_master_dev_handle_t dev;
static int failures;
static uint8_t shadow[1024];
static bool shadow_valid;

static esp_err_t commands(const uint8_t *cmd, size_t len)
{
    uint8_t buf[32] = { 0x00 };
    memcpy(buf + 1, cmd, len);
    return i2c_master_transmit(dev, buf, len + 1, 50);
}

static esp_err_t setup_panel(void)
{
    static const uint8_t init[] = {
        0xAE, 0xD5, 0x80, 0xA8, 0x3F, 0xD3, 0x00, 0x40,
#ifdef CONFIG_BIKENAV_OLED_SH1106
        0xAD, 0x8B,                              // internal DC-DC on
#else
        0x8D, 0x14, 0x20, 0x02,                  // charge pump on, page addressing
#endif
        0xA1, 0xC8, 0xDA, 0x12, 0x81, 0xCF, 0xD9, 0xF1, 0xDB, 0x40, 0xA4, 0xA6, 0xAF,
    };
    shadow_valid = false;
    return commands(init, sizeof(init));
}

// A loose wire or ignition noise can upset the display: free the bus and set it up again.
static void recover(void)
{
    if (++failures < 15) return;
    failures = 0;
    ESP_LOGW(TAG, "display not answering, resetting it");
    i2c_master_bus_reset(bus);
    setup_panel();
}

// Safe to call again until it succeeds.
esp_err_t oled_init(void)
{
    if (dev) return setup_panel();
    const i2c_master_bus_config_t bus_cfg = {
        .i2c_port = I2C_NUM_0,
        .sda_io_num = CONFIG_BIKENAV_SDA_GPIO,
        .scl_io_num = CONFIG_BIKENAV_SCL_GPIO,
        .clk_source = I2C_CLK_SRC_DEFAULT,
        .glitch_ignore_cnt = 7,
        .flags.enable_internal_pullup = true,
    };
    if (!bus) ESP_ERROR_CHECK(i2c_new_master_bus(&bus_cfg, &bus));

    uint16_t address = 0x3C;
    if (i2c_master_probe(bus, address, 50) != ESP_OK) {
        address = 0x3D;
        if (i2c_master_probe(bus, address, 50) != ESP_OK) {
            ESP_LOGE(TAG, "no display found: check VCC, GND, SDA, SCL");
            return ESP_ERR_NOT_FOUND;
        }
    }
    const i2c_device_config_t dev_cfg = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = address,
        .scl_speed_hz = 400000,
    };
    ESP_ERROR_CHECK(i2c_master_bus_add_device(bus, &dev_cfg, &dev));

    return setup_panel();
}

void oled_show(const uint8_t *fb)
{
    if (!dev) return;
    for (int page = 0; page < 8; page++) {
        const uint8_t *row = fb + page * 128;
        if (shadow_valid && memcmp(shadow + page * 128, row, 128) == 0) continue;
        const uint8_t where[] = { 0xB0 | page, COLUMN_OFFSET & 0x0F, 0x10 | (COLUMN_OFFSET >> 4) };
        uint8_t data[129] = { 0x40 };
        memcpy(data + 1, row, 128);
        if (commands(where, sizeof(where)) != ESP_OK ||
            i2c_master_transmit(dev, data, sizeof(data), 50) != ESP_OK) {
            shadow_valid = false;                // try the whole picture again next frame
            recover();
            return;
        }
        memcpy(shadow + page * 128, row, 128);
    }
    shadow_valid = true;
    failures = 0;
}

void oled_contrast(uint8_t value)
{
    static int last = -1;
    if (!dev || value == last) return;
    const uint8_t cmd[] = { 0x81, value };
    if (commands(cmd, sizeof(cmd)) == ESP_OK) last = value;
}

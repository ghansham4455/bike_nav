idf_component_register(SRCS "main.c" "ble.c" "oled.c" "ui.c" "gfx.c"
                    INCLUDE_DIRS "."
                    PRIV_REQUIRES bt nvs_flash esp_driver_i2c esp_driver_gpio esp_timer)

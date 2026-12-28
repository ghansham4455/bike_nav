#pragma once
#include <stdbool.h>
#include <stdint.h>
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"

#define BLE_PACKET_MAX 200

typedef struct {
    uint16_t len;
    uint8_t data[BLE_PACKET_MAX];
} ble_packet_t;

// Every write from the phone lands in `queue` as a ble_packet_t.
void ble_start(QueueHandle_t queue);
bool ble_is_connected(void);

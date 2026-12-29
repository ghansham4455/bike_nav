#include <string.h>
#include "esp_log.h"
#include "host/ble_hs.h"
#include "nimble/nimble_port.h"
#include "nimble/nimble_port_freertos.h"
#include "services/gap/ble_svc_gap.h"
#include "services/gatt/ble_svc_gatt.h"
#include "ble.h"

static const char *TAG = "ble";
static QueueHandle_t packets;
static volatile bool connected;
static uint8_t address_type;
static volatile bool synced;
static volatile uint16_t link_handle;

// 6e1d000x-9b1a-4c6e-9d5a-b1ce0a7e0001, byte-reversed as NimBLE wants it.
static const ble_uuid128_t service_uuid = BLE_UUID128_INIT(
    0x01, 0x00, 0x7e, 0x0a, 0xce, 0xb1, 0x5a, 0x9d, 0x6e, 0x4c, 0x1a, 0x9b, 0x01, 0x00, 0x1d, 0x6e);
static const ble_uuid128_t data_uuid = BLE_UUID128_INIT(
    0x01, 0x00, 0x7e, 0x0a, 0xce, 0xb1, 0x5a, 0x9d, 0x6e, 0x4c, 0x1a, 0x9b, 0x02, 0x00, 0x1d, 0x6e);

static int on_write(uint16_t conn, uint16_t attr, struct ble_gatt_access_ctxt *ctxt, void *arg)
{
    if (ctxt->op != BLE_GATT_ACCESS_OP_WRITE_CHR) return BLE_ATT_ERR_UNLIKELY;
    static ble_packet_t packet;                  // only the NimBLE task uses it
    if (ble_hs_mbuf_to_flat(ctxt->om, packet.data, sizeof(packet.data), &packet.len) != 0) {
        return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
    }
    return xQueueSend(packets, &packet, 0) == pdTRUE ? 0 : BLE_ATT_ERR_INSUFFICIENT_RES;
}

static const struct ble_gatt_svc_def services[] = {
    {
        .type = BLE_GATT_SVC_TYPE_PRIMARY,
        .uuid = &service_uuid.u,
        .characteristics = (struct ble_gatt_chr_def[]) {
            {
                .uuid = &data_uuid.u,
                .access_cb = on_write,
                .flags = BLE_GATT_CHR_F_WRITE | BLE_GATT_CHR_F_WRITE_NO_RSP,
            },
            { 0 },
        },
    },
    { 0 },
};

static void advertise(void);

static int on_gap(struct ble_gap_event *event, void *arg)
{
    switch (event->type) {
    case BLE_GAP_EVENT_CONNECT:
        connected = event->connect.status == 0;
        if (connected) link_handle = event->connect.conn_handle;
        else advertise();
        break;
    case BLE_GAP_EVENT_DISCONNECT:
        connected = false;
        advertise();
        break;
    case BLE_GAP_EVENT_ADV_COMPLETE:
        advertise();
        break;
    default:
        break;
    }
    return 0;
}

static void advertise(void)
{
    // The service UUID fills the advertisement, so the name goes in the scan response.
    const struct ble_hs_adv_fields adv = {
        .flags = BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP,
        .uuids128 = &service_uuid,
        .num_uuids128 = 1,
        .uuids128_is_complete = 1,
    };
    const char *name = ble_svc_gap_device_name();
    const struct ble_hs_adv_fields response = {
        .name = (const uint8_t *)name,
        .name_len = strlen(name),
        .name_is_complete = 1,
    };
    const struct ble_gap_adv_params params = {
        .conn_mode = BLE_GAP_CONN_MODE_UND,
        .disc_mode = BLE_GAP_DISC_MODE_GEN,
    };
    int rc = ble_gap_adv_set_fields(&adv);
    if (rc == 0) rc = ble_gap_adv_rsp_set_fields(&response);
    if (rc == 0) rc = ble_gap_adv_start(address_type, NULL, BLE_HS_FOREVER, &params, on_gap, NULL);
    if (rc != 0) ESP_LOGE(TAG, "advertising failed: %d", rc);
}

static void on_sync(void)
{
    ESP_ERROR_CHECK(ble_hs_id_infer_auto(0, &address_type));
    synced = true;
    advertise();
}

static void host_task(void *arg)
{
    nimble_port_run();
    nimble_port_freertos_deinit();
}

void ble_start(QueueHandle_t queue)
{
    packets = queue;
    ESP_ERROR_CHECK(nimble_port_init());
    ble_hs_cfg.sync_cb = on_sync;
    ble_svc_gap_init();
    ble_svc_gatt_init();
    ESP_ERROR_CHECK(ble_gatts_count_cfg(services));
    ESP_ERROR_CHECK(ble_gatts_add_svcs(services));
    ESP_ERROR_CHECK(ble_svc_gap_device_name_set("BikeNav"));
    ble_att_set_preferred_mtu(247);
    nimble_port_freertos_init(host_task);
}

bool ble_is_connected(void) { return connected; }

void ble_drop(void)
{
    if (connected) ble_gap_terminate(link_handle, BLE_ERR_REM_USER_CONN_TERM);
}

void ble_keep_advertising(void)
{
    if (synced && !connected && !ble_gap_adv_active()) advertise();
}

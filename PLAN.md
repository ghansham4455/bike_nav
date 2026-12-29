# BikeNav: how it works

A handlebar screen that shows your route. The phone finds the way, the ESP32-C3 draws it
smoothly on a 1.3" OLED.

```
 PHONE (web app)                              HANDLEBAR
 ┌──────────────────────────┐  Bluetooth LE   ┌───────────────────────┐  I2C   ┌──────────┐
 │ GPS + search + route     │ ──────────────► │ ESP32-C3              │ ─────► │ 128×64   │
 │ sends the road ahead and │  ~50 bytes/sec  │ animates map and      │        │ OLED     │
 │ where you are on it      │                 │ screens at 30 fps     │        │          │
 └──────────────────────────┘                 └───────────────────────┘        └──────────┘
```

## Who does what

The first version had the phone draw each picture, about one a second. That cannot look
smooth, so the ESP32-C3 now draws the screen itself:

- The phone sends the next 1.5 km of road once, then a small update every second.
- Between updates the ESP32 keeps moving at your last speed, so the map glides and rotates.
- Any trip length fits, because only the stretch around you is stored.

## Built for the ESP32-C3

| Limit of the chip | How the firmware deals with it |
|---|---|
| No floating-point unit | All drawing and maths use whole numbers and small lookup tables |
| One core, 160 MHz | One loop draws; Bluetooth hands it packets through a queue |
| I2C to the OLED is the slowest part (about 25 ms for a full picture at 400 kHz) | Target 30 frames a second; rows that did not change are not sent |
| RAM | Static buffers, at most 256 road points. NimBLE, one connection, no extras |
| Flash, 4 MB | The app is about 0.5 MB |

The serial log prints the slowest frame and the free memory every 10 seconds. Check it on
the real board: the frame rate has not been measured on hardware yet.

## Screens

| Screen | When |
|---|---|
| Start up | Power on |
| Waiting for phone | Not connected |
| Connected | No route yet |
| Ride | Turn arrow and distance, turning map, progress, distance left, speed, arrival time |
| Turn now | Under 40 m: large arrow, road name, countdown bar, three flashes |
| Off route | While a new route is fetched |
| Arrived | Trip distance and time |
| Signal lost | No update for 5 s: a banner over the last screen |

Open `screens.html` to see them all moving.

**Button** (the BOOT button on the board): tap to change map zoom (auto, near, far), hold for
night mode. Both are remembered. After a minute with no phone the screen dims.

## When a signal is lost

| What drops | What happens |
|---|---|
| Bluetooth | The app reconnects by itself (1, 2, 4, then every 8 seconds) until you press disconnect |
| Phone page stalls (connected but silent) | After 15 s the ESP32 cuts the link so a fresh one can be made |
| No phone for 60 s after a ride | The ESP32 restarts. Change the time with `idf.py menuconfig` → BikeNav (0 turns it off) |
| GPS | After 10 s the OLED shows **GPS LOST**, and the app asks for GPS again every 15 s |
| Internet while off route | The old route stays on screen and a new one is tried 15 s later |
| Display wire glitch | The display is reset and redrawn |
| The phone closes the page | Open it again and press **Resume last ride** |

After the app reopens you must press **Connect** again: the browser requires a tap.

## Finding places with Google Maps

**Free, no key:** in the Google Maps app, press and hold a place, copy the two numbers shown
and paste them into the search box. A full link from a computer's address bar also works.
Short `maps.app.goo.gl` links do not.

**Google search, map and two-wheeler routes inside the app:**

1. In [Google Cloud Console](https://console.cloud.google.com), create a project and add billing.
2. Enable **Maps JavaScript API**, **Places API (New)** and **Routes API**.
3. Create an API key. Restrict it to the website `https://ghansham4455.github.io/*` and to
   those three APIs. Set a daily quota limit and a budget alert.
4. In the app, open **Search and maps**, paste the key and press **Save key**.

The key is kept in that browser only. **Never put it in the code**: the repository is public.

Free every month on India pricing (checked December 2026): 70,000 map loads, 35,000 place
searches and 7,000 two-wheeler routes. See
[current prices](https://developers.google.com/maps/billing-and-pricing/pricing-india).

**Terms risk.** Google's [terms](https://cloud.google.com/maps-platform/terms) do not allow
its map data with a non-Google map (3.2.3(e)) or on a device built into a vehicle (3.2.3(f)).
Drawing a Google route on this OLED may count, and Google could suspend the key.

## Parts and wiring

ESP32-C3 board, 1.3" 128×64 I2C OLED, a small USB power bank (some switch off at low current,
so test yours), a case with a small sun hood.

| OLED | ESP32-C3 |
|---|---|
| VCC | 3V3 |
| GND | GND |
| SDA | GPIO 20 |
| SCK (SCL) | GPIO 21 |

GPIO 20 and 21 are also the chip's serial-port pins. That is fine here because the log goes
over the built-in USB port, so plug the PC into that port. A short burst of boot text on
GPIO 21 at power-on does not harm the display.

1.3" modules usually use the **SH1106** driver. If the picture is shifted by two pixels,
choose SSD1306 with `idf.py menuconfig` → BikeNav. The pins can be changed there too.
A module with 7 pins is SPI and is not supported.

## Put the firmware on the board

```bash
. ~/esp/esp-idf/export.sh
```

```bash
idf.py -C firmware flash monitor
```

## Run the app

```bash
python3 -m http.server 8765 --directory app
```

Open <http://localhost:8765> and press **Watch a demo ride**.

## Using it on the phone

- **Android + Chrome.** iPhone Safari has no Web Bluetooth.
- The app must be served over **HTTPS** (for example GitHub Pages) to use Bluetooth and GPS
  from the phone.
- **The phone screen must stay on.** A web page cannot track GPS in the background. For
  pocket use, the same code can later be wrapped into an Android app.
- Internet is needed to search and to get a route. The OpenStreetMap servers used are free
  and meant for light personal use.
- Motorbike routes use the car profile, so check they avoid roads closed to two-wheelers.
- The Bluetooth link has no pairing: anyone nearby could connect while yours is not.

## Bluetooth format

Device name `BikeNav`. Service `6e1d0001-9b1a-4c6e-9d5a-b1ce0a7e0001`, one write
characteristic `6e1d0002-9b1a-4c6e-9d5a-b1ce0a7e0001`. Numbers are little-endian.

**Route** (type 1), in pieces of up to 180 bytes:

| Byte | Meaning |
|---|---|
| 0 | `1` |
| 1 | Route id |
| 2, 3 | Piece number, piece count |
| 4… | Points: east, north as int16 metres from the first point |

**State** (type 2), once a second:

| Byte | Meaning |
|---|---|
| 0 | `2` |
| 1 | Route id |
| 2 | 0 ready, 1 riding, 2 off route, 3 arrived |
| 3 | Turn type (see `firmware/main/ui.h`) |
| 4 | Bit 0: the route sent ends at the destination |
| 5, 6 | Arrival hour, minute |
| 7 | Road name length (0–22) |
| 8 | int32: position along the route sent, in decimetres |
| 12 | int32: position of the next turn, same scale |
| 16 | uint32: metres left |
| 20 | uint32: trip length in metres |
| 24 | uint16: speed in cm/s |
| 26 | uint16: trip minutes |
| 28… | Road name, ASCII |

## Changing the design

The screens live in `firmware/main/ui.c`. The app's preview is the same code in
`app/js/device.js`. Change both, then check they still match:

```bash
node tools/parity.mjs
```

Fonts and tables come from `tools/gen_assets.py`.

## What is left

| Step | State |
|---|---|
| Phone app and screen design | Done, tried in a desktop browser with demo and simulated GPS |
| Firmware | Builds with ESP-IDF 5.5, not yet run on a board |
| Flash, wire, connect from the phone | Next |
| Put the app on HTTPS and ride test | After that |
| Optional Android app for screen-off use | Later |

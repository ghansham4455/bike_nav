// Runs the firmware's UI on the PC. Reads a script on stdin, prints every frame as hex.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "ui.h"

int main(void)
{
    char line[1024];
    while (fgets(line, sizeof(line), stdin)) {
        char cmd;
        unsigned now;
        char arg[600] = "";
        if (sscanf(line, "%c %u %599s", &cmd, &now, arg) < 2) continue;
        if (cmd == 'p') {
            uint8_t data[300];
            int n = (int)strlen(arg) / 2;
            for (int i = 0; i < n; i++) {
                unsigned byte;
                sscanf(arg + i * 2, "%2x", &byte);
                data[i] = (uint8_t)byte;
            }
            ui_packet(data, n, now);
        } else if (cmd == 'c') {
            ui_connected(atoi(arg) != 0, now);
        } else if (cmd == 'b') {
            ui_button(atoi(arg) != 0, now);
        } else if (cmd == 'f') {
            const uint8_t *fb = ui_render(now);
            for (int i = 0; i < 1024; i++) printf("%02x", fb[i]);
            printf("\n");
        }
    }
    return 0;
}

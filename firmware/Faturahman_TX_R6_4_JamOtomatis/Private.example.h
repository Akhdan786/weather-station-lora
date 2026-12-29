#pragma once
// Salin berkas ini menjadi Private.h, lalu isi. Private.h tidak ikut ke GitHub.

// Sandi hotspot Weather-B-TX (halaman pengaturan di 192.168.4.1), minimal 8 karakter.
const char AP_PASS[] = "";
static_assert(sizeof(AP_PASS) > 8, "Isi AP_PASS di Private.h, minimal 8 karakter");

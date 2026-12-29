#pragma once
// Salin berkas ini menjadi Private.h, lalu isi. Private.h tidak ikut ke GitHub.
// Wi-Fi dan token yang disimpan lewat halaman RX diutamakan daripada nilai di sini.

// Wi-Fi yang dipakai RX untuk mengirim data ke Supabase.
const char *DEFAULT_SSID = "";
const char *DEFAULT_PASS = "";
// Sama dengan DEVICE_TOKEN di Secrets Supabase.
const char *DEFAULT_TOKEN = "";

// Sandi hotspot Weather-B-RX (halaman pengaturan di 192.168.4.1), minimal 8 karakter.
const char AP_PASS[] = "";
static_assert(sizeof(AP_PASS) > 8, "Isi AP_PASS di Private.h, minimal 8 karakter");

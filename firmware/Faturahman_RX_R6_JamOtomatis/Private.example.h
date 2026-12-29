#pragma once
// Copy file ini jadi Private.h, lalu isi. Private.h jangan di-upload ke GitHub.
// Kalau Wi-Fi dan token sudah pernah disimpan lewat 192.168.4.1, yang dipakai yang itu.

// Wi-Fi yang dipakai RX untuk mengirim data ke Supabase.
const char *DEFAULT_SSID = "";
const char *DEFAULT_PASS = "";
// Sama dengan DEVICE_TOKEN di Secrets Supabase.
const char *DEFAULT_TOKEN = "";

// Password hotspot Weather-B-RX, minimal 8 karakter.
const char AP_PASS[] = "";
static_assert(sizeof(AP_PASS) > 8, "Isi AP_PASS di Private.h, minimal 8 karakter");

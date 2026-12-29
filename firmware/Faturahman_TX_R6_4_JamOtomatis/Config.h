#pragma once
/* Kelompok B - Weather Station TX - ESP32-S3, PCB SDA18 SCL16
 * Firmware R6.4: RTC WIB, recovery sensor, snapshot hujan, seq per sesi.
 * Rain gauge default FALLING, mode CHANGE dapat dipilih di AP; debounce 50 ms.
 * Kalibrasi default 0.173 mm/tip; verifikasi satu gerakan = satu hitungan.
 */
#include <Arduino.h>
#include <Wire.h>
#include <SPI.h>
#include <LoRa.h>
#include <DHT.h>
#include <Adafruit_BMP280.h>
#include <BH1750.h>
#include <RTClib.h>
#include <WiFi.h>
#include <WebServer.h>
#include <Preferences.h>
#include <esp_system.h>
#include <math.h>


// ---- Pin PCB SDA18 SCL16 ----
constexpr int DHT_PIN = 4, RAIN_PIN = 6, SDA_PIN = 18, SCL_PIN = 16;
constexpr int LORA_NSS = 9, LORA_MOSI = 10, LORA_SCK = 12, LORA_MISO = 11,
              LORA_RST = 47, LORA_DIO0 = 21;
constexpr uint32_t DEBOUNCE_MS = 50;
DHT dht(DHT_PIN, DHT22);
Adafruit_BMP280 bmp;
BH1750 light;
RTC_DS3231 rtc;
WebServer server(80);
Preferences prefs;
portMUX_TYPE rainMux = portMUX_INITIALIZER_UNLOCKED;
volatile uint32_t pendingTips = 0, lastTipMs = 0;
bool tipSeen = false;
volatile bool hadTip = false;
uint8_t baroAddr = 0;
bool bmpOK = false, lightOK = false, rtcOK = false, loraOK = false;
uint32_t intervalSec = 10, lastSend = 0, seq = 0, session = 0, dayKey = 0, dayTips = 0;
// Dashboard membaca penurunan seq sebagai restart.
uint32_t lastProbe = 0, lastSave = 0, lastRtcRead = 0;
DateTime cachedNow(2000, 1, 1, 0, 0, 0);
bool rtcTimeOK = false, rainDirty = false, rainChange = false;
uint32_t unassignedTips = 0;
float factor = 0.173f, dayRain = 0;
struct MinuteBin {
  uint32_t minute;
  float mm;
} bins[60] = {};
String latest = "Belum ada data";
constexpr uint32_t READ_MS = 2000;
uint32_t lastRead = 0, sentOK = 0;
String txStatus = "Belum mengirim";
float dt = NAN, dh = NAN, bt = NAN, bp = NAN, lux = NAN, dew = NAN, heat = NAN;

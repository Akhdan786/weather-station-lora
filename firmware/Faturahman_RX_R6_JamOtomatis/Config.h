#pragma once
/* Weather Station B R6 - RX ESP32 DevKit V1
 * LoRa B01 -> Supabase TX01; SD CSV + durable queue + RAM fallback.
 * Pengaturan jaringan ada di Private.h dan halaman lokal RX.
 */
#include <Arduino.h>
#include <esp_timer.h>
#include <esp_system.h>
#include <SPI.h>
#include <LoRa.h>
#include <SD.h>
#include <WiFi.h>
#include <WebServer.h>
#include <Preferences.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <freertos/task.h>
#include <math.h>
#include <time.h>
#include <ctype.h>
#include <string.h>

// ---- Pin dan konfigurasi ----
constexpr int LORA_NSS = 5, LORA_MOSI = 18, LORA_MISO = 19, LORA_SCK = 21, LORA_RST = 22,
              LORA_DIO0 = 23;
constexpr int SD_CS = 15, SD_MOSI = 16, SD_MISO = 4, SD_SCK = 17;
constexpr unsigned FIELD_COUNT = 20;
#include "Private.h"
const char* INGEST_URL = "https://ftwbhrkoxlhmljtyspjk.supabase.co/functions/v1/clever-worker";
const char* CLOUD_NODE = "TX01";  // B01 remains the physical node ID in the local CSV.
const char* HEADER =
    "node,session,seq,timestamp_wib,dht_temp_c,dht_rh_pct,bme_temp_c,bme_rh_pct,pressure_hpa,lux,"
    "rain_60min_mm,rain_day_mm,dew_c,heat_index_c,delta_temp_c,tips_day,rssi_dbm,snr_db,packets_"
    "lost_session,packet_loss_pct";
const char* QUEUE_PATH = "/pending.csv";
const char* QUEUE_ID_PATH = "/queue.id";
const char* REJECT_PATH = "/supabase_rejected.csv";
#include "Certificates.h"
SPIClass sdSPI(HSPI);
WebServer server(80);
Preferences prefs;
String wifiSSID, wifiPASS, deviceToken, latest = "Belum ada paket", lastCloud = "Belum dikirim";
bool sdOK = false, loraOK = false, haveSeq = false, cloudBusy = false, wasConnected = false;
uint32_t lastSession = 0, lastSeq = 0, queueOffset = 0, cloudNextOffset = 0, lastCloudTry = 0,
         lastReconnect = 0, lastSDTry = 0, lastRadioTry = 0;
uint32_t retryDelay = 0, backoff = 10000;
uint64_t received = 0, lost = 0;
uint32_t badCRC = 0, duplicates = 0, sdErrors = 0;
struct CloudJob {
  char line[384];
  char token[129];
};
struct CloudResult {
  bool advance;
  bool rejected;
  bool duplicate;
  int httpCode;
  char reply[1024];
};
QueueHandle_t jobs = nullptr, results = nullptr;
String inflightLine;
// RAM fallback bounded: 120 records (~20 minutes at 10 s). Loop owns the queue.
constexpr uint16_t RAM_CAP = 120;
struct RamRecord {
  char line[384];
  bool logged;
};
RamRecord ramQueue[RAM_CAP];
uint16_t ramHead = 0, ramCount = 0;
uint32_t ramDropped = 0, cloudAccepted = 0, cloudRejected = 0, cloudDuplicates = 0;
bool inflightRAM = false;
uint32_t lastPacketMs = 0;
String lastReject = "Belum ada";

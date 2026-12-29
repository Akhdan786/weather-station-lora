// Faturahman R6 | RX
// Pin ada di Config.h. Program utama di bawah daftar tab.
#include "Config.h"
#include "Storage.h"
#include "Packet.h"
#include "RadioSD.h"
#include "JamOtomatis.h"
#include "Status.h"
#include "Cloud.h"
#include "WebLocal.h"

// ---- Mulai dan jalankan ----
void setup() {
  Serial.begin(115200);
  prefs.begin("weatherSB", false);
  wifiSSID = prefs.getString("ssid", DEFAULT_SSID);
  wifiPASS = prefs.getString("pass", DEFAULT_PASS);
  deviceToken = prefs.getString("token", DEFAULT_TOKEN);
  deviceToken.trim();
  queueOffset = prefs.getUInt("offset", 0);
  loraOK = startRadio();
  sdOK = startSD();
  lastRadioTry = lastSDTry = millis();
  Serial.printf("LoRa: %d | SD: %d\n", loraOK, sdOK);
  jobs = xQueueCreate(1, sizeof(CloudJob));
  results = xQueueCreate(1, sizeof(CloudResult));
  if (jobs && results) {
    if (xTaskCreate(cloudWorker, "Cloud", 12288, nullptr, 1, nullptr) != pdPASS) {
      jobs = nullptr;
      results = nullptr;
    }
  } else {
    jobs = nullptr;
    results = nullptr;
  }
  setupAP();
  Serial.println("RX siap | B01 -> TX01 | Supabase | Jam otomatis");
}
void loop() {
  receivePacket();
  static uint32_t lastReport = 0;
  if (millis() - lastReport >= 15000UL) {
    lastReport = millis();
    Serial.printf("[TX01] WiFi=%d token=%s NTP=%d data=%d HTTP=%d | %s\n",
      WiFi.status() == WL_CONNECTED, deviceToken.length() ? "ada" : "kosong",
      time(nullptr) >= 1767225600, haveSeq, statusHTTP, lastCloud.c_str());
  }
  server.handleClient();
  uint32_t now = millis();
  bool connected = WiFi.status() == WL_CONNECTED;
  if (connected && !wasConnected) {
    Serial.print("WiFi OK: ");
    Serial.println(WiFi.localIP());
    configTime(0, 0, "pool.ntp.org", "time.google.com");
    retryDelay = 0;
  }
  if (!connected && wasConnected)
    Serial.println("WiFi offline: antrean tetap di SD atau RAM jika SD tidak tersedia");
  wasConnected = connected;
  flushRamToSD();
  serviceCloud();
  if (!loraOK && now - lastRadioTry >= 10000) {
    lastRadioTry = now;
    loraOK = startRadio();
    Serial.printf("LoRa retry: %d\n", loraOK);
  }
  if (!sdOK && !cloudBusy && millis() - lastSDTry >= 30000) {
    lastSDTry = now;
    SD.end();
    sdOK = startSD();
    Serial.printf("SD retry: %d\n", sdOK);
  }
  if (wifiSSID.length() && !connected && now - lastReconnect >= 30000)
    connectWiFi();
  delay(2);
}

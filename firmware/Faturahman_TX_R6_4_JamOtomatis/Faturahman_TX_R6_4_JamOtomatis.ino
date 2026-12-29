// Faturahman R6.4 | TX
// Pin ada di Config.h. Program utama di bawah daftar tab.
#include "Config.h"
#include "Rain.h"
#include "Sensors.h"
#include "JamOtomatis.h"
#include "Packet.h"
#include "WebLocal.h"

// ---- Mulai dan jalankan ----
void setup() {
  Serial.begin(115200);
  Serial.println("\n=== TX R6.4 KELOMPOK B | JAM OTOMATIS ===");
  prefs.begin("weatherTX", false);
  session = esp_random();
  // Nama simpanan baru, supaya nilai lama (30 detik) di alat tidak terpakai.
  intervalSec = constrain(prefs.getUInt("kirim", 10), 10UL, 60UL);
  factor = prefs.getFloat("factor", 0.173f);
  if (!isfinite(factor) || factor < 0.001f || factor > 10)
    factor = 0.173f;
  loadRain();
  rainChange = prefs.getBool("edge", false);
  pinMode(RAIN_PIN, INPUT_PULLUP);
  setRainEdge();
  Serial.println("[BOOT] Rain GPIO6 selesai, mulai I2C");
  if (Wire.begin(SDA_PIN, SCL_PIN, 100000))
    checkBus();
  else
    Serial.println("[I2C] Gagal memulai bus");
  dht.begin();
  Serial.println("[BOOT] Mulai pemeriksaan sensor dan LoRa");
  probeSensors();
  lastProbe = millis();
  if (rtcTimeOK) {
    collectRain(cachedNow);
  } else if (rtcOK) {
    Serial.println("[RTC] Terdeteksi tetapi waktu belum valid. Atur WIB lewat AP TX.");
  } else {
    Serial.println("[RTC] DS3231 gagal diinisialisasi. Periksa 0x68 dan konektor J5.");
  }
  Serial.printf("BMP280 : %s\nBH1750 : %s\nDS3231 : %s\nLoRa   : %s\n",
                bmpOK ? "OK" : "Tidak aktif",
                lightOK ? "OK" : "GAGAL", rtcOK ? "OK" : "GAGAL", loraOK ? "OK" : "GAGAL");
  Serial.println("DHT22  : cek hasil pembacaan");
  Serial.printf("Rain   : GPIO 6, %s, debounce 50 ms\n", rainChange ? "CHANGE" : "FALLING");
  txStatus = !loraOK ? "LoRa gagal inisialisasi"
                     : (!rtcTimeOK ? "Ditunda: atur RTC WIB" : "Siap mengirim");
  setupAP();
  lastSend = millis() - intervalSec * 1000UL;
  lastRead = millis();
}
void loop() {
  server.handleClient();
  uint32_t ms = millis();
  if (ms - lastProbe >= 30000UL && ms - lastRead < READ_MS - 250) {
    lastProbe = ms;
    probeSensors();
  }
  if (rtcOK && (ms - lastRtcRead >= 200UL || lastRtcRead == 0)) {
    lastRtcRead = ms;
    if (!responds(0x68)) {
      rtcOK = false;
      rtcTimeOK = false;
    } else if (rtcTimeOK) {
      if (rtc.lostPower())
        rtcTimeOK = false;
      else
        cachedNow = rtc.now();
    }
  }
  DateTime now = cachedNow;
  if (rtcTimeOK && !goodClock(now))
    rtcTimeOK = false;
  if (rtcTimeOK)
    collectRain(now);
  else {
    uint32_t n;
    portENTER_CRITICAL(&rainMux);
    n = pendingTips;
    pendingTips = 0;
    portEXIT_CRITICAL(&rainMux);
    if (n)
      tipSeen = true;
    unassignedTips += n;  // Tanpa timestamp valid, jangan atribusikan ke hari yang salah.
  }
  if (rainDirty && ms - lastSave >= 5000UL)
    saveRain();
  if (ms - lastRead >= READ_MS) {
    lastRead = ms;
    readSensors();
    if (!loraOK)
      txStatus = "LoRa tidak terdeteksi";
    if (ms - lastSend >= intervalSec * 1000UL && loraOK) {
      lastSend = ms;
      sendWeather(now);
    }
    showWeather(cachedNow);
  }
  delay(5);
}

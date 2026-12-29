#pragma once
// ---- Pengiriman R6.4 ----
// Bit 0..6: RTC, DHT, BME, BMP, BH, nomor paket siap, tip teramati sejak boot.

uint8_t sensorFlags() {
  return rtcTimeOK | (isfinite(dt) && isfinite(dh) ? 2 : 0) | (bmpOK ? 8 : 0) |
         (lightOK ? 16 : 0) | 32 | (tipSeen ? 64 : 0);
}
void sendWeather(const DateTime& t) {
  if (!loraOK)
    return;
  if (seq >= 2147483647UL) { seq = 0; session = esp_random(); }
  // Tanpa waktu valid, hanya laporkan kondisi alat.
  String payload = "B01";
  if (rtcTimeOK) {
    // Kolom RH barometer tetap nan agar urutan CSV RX tidak bergeser.
    float hour = hourlyRain(t);
    payload = "B01," + String(session) + "," + String(++seq) + "," + stamp(t) + "," + val(dt) +
              "," + val(dh) + "," + val(bt) + "," + String("nan") + "," + val(bp) + "," + val(lux) + "," +
              val(hour, 3) + "," + val(dayRain, 3) + "," + val(dew) + "," + val(heat) + "," +
              val(dt - bt) + "," + String(dayTips);
  }
  payload += "|" + String(sensorFlags()) + "|" + String(intervalSec);
  char check[5];
  snprintf(check, sizeof(check), "%04X", crc16(payload));
  String packet = payload + "," + check;
  if (loraOK && packet.length() <= 255) {
    bool ok = LoRa.beginPacket() && LoRa.print(packet) == packet.length() && LoRa.endPacket();
    if (!ok)
      loraOK = false;
    if (ok) {
      sentOK++;
      txStatus = rtcTimeOK ? "Terkirim (belum ada konfirmasi RX)" : "Hanya status alat";
    } else
      txStatus = "Gagal mengirim";
  } else
    txStatus = loraOK ? "Paket terlalu panjang" : "LoRa tidak terdeteksi";
  Serial.printf("[LORA] Paket #%lu | %s\n", (unsigned long)seq, txStatus.c_str());
  if (loraOK && rtcOK && !rtcTimeOK)
    receiveClock();
  saveRain();
}

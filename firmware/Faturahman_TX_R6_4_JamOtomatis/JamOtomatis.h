#pragma once
// ---- Jam otomatis: terima jam dari RX ----
// Dipanggil setelah paket status, yaitu saat jam RTC belum valid.
// RX membalas "B01T,<detik WIB>,<CRC>". Hasilnya sama seperti tombol Atur waktu RTC.
bool receiveClock() {
  uint32_t start = millis();
  while (millis() - start < 2000UL) {
    if (!LoRa.parsePacket()) {
      delay(5);
      continue;
    }
    String packet;
    while (LoRa.available()) packet += (char)LoRa.read();
    int p = packet.lastIndexOf(',');
    if (!packet.startsWith("B01T,") || p < 6)
      continue;
    String body = packet.substring(0, p);
    char check[5];
    snprintf(check, sizeof(check), "%04X", crc16(body));
    if (packet.substring(p + 1) != check)
      continue;
    DateTime t((uint32_t)strtoul(body.c_str() + 5, nullptr, 10));
    if (!goodClock(t))
      continue;
    rtc.adjust(t);
    cachedNow = rtc.now();
    rtcTimeOK = goodClock(cachedNow) && !rtc.lostPower() &&
                labs((long)(cachedNow.unixtime() - t.unixtime())) <= 2;
    if (rtcTimeOK) {
      collectRain(cachedNow);
      txStatus = "Jam sudah diatur otomatis, data dikirim berikutnya";
    }
    Serial.println(rtcTimeOK ? "[JAM] Diatur otomatis: " + stamp(cachedNow) + " WIB"
                             : String("[JAM] Jam diterima, tetapi RTC gagal diatur"));
    return rtcTimeOK;
  }
  LoRa.idle();
  Serial.println("[JAM] Belum ada balasan jam dari RX, dicoba lagi nanti");
  return false;
}

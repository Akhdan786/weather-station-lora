#pragma once
// ---- Jam otomatis: kirim jam ke TX ----
// Dipanggil saat TX hanya mengirim status, yaitu jam RTC di TX belum valid.
void sendClock() {
  time_t now = time(nullptr);
  if (now < 1767225600) {
    Serial.println("[JAM] Jam internet belum tersedia, RX belum bisa membalas TX");
    return;
  }
  delay(50);  // Beri waktu TX pindah ke mode terima.
  // +7 jam = WIB, +1 detik = lama pengiriman LoRa.
  String body = "B01T," + String((uint32_t)(now + 7 * 3600 + 1));
  char check[5];
  snprintf(check, sizeof(check), "%04X", crc16(body));
  LoRa.setTxPower(14);
  if (!LoRa.beginPacket())
    return;
  LoRa.print(body + "," + check);
  LoRa.endPacket(true);
  delay(500);  // Paket ini selesai sekitar 0,4 detik.
  LoRa.receive();
  Serial.println("[JAM] Jam WIB dikirim ke TX");
}

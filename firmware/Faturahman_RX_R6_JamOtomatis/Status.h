#pragma once
// ---- Status langsung dan penerimaan ----
// Status RX berasal dari loop. Hanya frame radio valid yang memperbarui umur TX.
int64_t heardAt = -1, measuredAt = -1;
int flags = -1, lastRSSI = 0, statusHTTP = 0;
float lastSNR = 0;
uint32_t periodSec = 60;
String lastWeather = "null";
bool latestIsWeather = false;
int64_t secondsNow() {
  return esp_timer_get_time() / 1000000;
}
bool txFresh(int64_t age, uint32_t interval) {
  return age >= 0 && age <= 2 * interval + 15;
}
const char* flagJSON(int bit) {
  return flags < 0 ? "null" : ((flags & bit) ? "true" : "false");
}
void heard(int bits, uint32_t interval, int rssi, float snr) {
  latestIsWeather = false;
  heardAt = secondsNow();
  flags = bits;
  periodSec = interval;
  lastRSSI = rssi;
  lastSNR = snr;
}
String statusJSON() {
  int64_t now = secondsNow();
  long age = heardAt < 0 ? -1 : now - heardAt;
  String s;
  s.reserve(1450);
  s = R"({"schema":5,"rx_id":"RX01","tx_id":"B01","node_id":"TX01","rx_online":true)";
  s += ",\"tx_online\":" + String(txFresh(age, periodSec) ? "true" : "false");
  s += ",\"tx_age_s\":" + (age < 0 ? String("null") : String(age));
  s += ",\"interval_s\":" + String(periodSec);
  s += ",\"wifi\":" + String(WiFi.status() == WL_CONNECTED ? "true" : "false");
  s += ",\"lora_rx_init\":" + String(loraOK ? "true" : "false");
  s += ",\"sd_mounted\":" + String(sdOK ? "true" : "false");
  s += ",\"ram_pending\":" + String(ramCount) + ",\"ram_dropped\":" + String(ramDropped);
  s += ",\"sd_errors\":" + String(sdErrors) + ",\"bad_crc_or_format\":" + String(badCRC);
  s += ",\"cloud_accepted\":" + String(cloudAccepted) +
       ",\"cloud_rejected\":" + String(cloudRejected);
  s += ",\"lost_packets\":" + String((unsigned long)lost) + ",\"loss_pct\":" + String(lossPct(), 2);
  s += ",\"last_tx\":";
  if (age < 0)
    s += "null";
  else {
    s += "{\"rtc\":" + String(flagJSON(1)) + ",\"dht22\":" + flagJSON(2) +
         ",\"bme280\":" + flagJSON(4) + ",\"bmp280\":" + flagJSON(8) +
         ",\"bh1750\":" + flagJSON(16) + ",\"seq_ready\":" + flagJSON(32) +
         ",\"rain_tip_seen\":" + flagJSON(64);
    s += ",\"rssi\":" + String(lastRSSI) + ",\"snr\":" + String(lastSNR, 2) + "}";
  }
  s += ",\"weather_age_s\":" + (measuredAt < 0 ? String("null") : String((long)(now - measuredAt)));
  s += ",\"weather_current\":" +
       String(latestIsWeather && txFresh(age, periodSec) ? "true" : "false");
  s += ",\"last_weather\":" + lastWeather + "}";
  return s;
}
String jsonNumber(const String& s);
String makeJSON(const String& line);
void receivePacket() {
  if (!loraOK)
    return;
  int size = LoRa.parsePacket();
  if (!size)
    return;
  String packet;
  packet.reserve(size);
  while (LoRa.available()) packet += (char)LoRa.read();
  int rssi = LoRa.packetRssi();
  float snr = LoRa.packetSnr();
  LoRa.receive();
  int p = packet.lastIndexOf(',');
  if (p < 0 || packet.length() - p - 1 != 4) {
    badCRC++;
    Serial.println("RX: format salah");
    return;
  }
  String body = packet.substring(0, p), checksum = packet.substring(p + 1);
  char expected[5];
  snprintf(expected, sizeof(expected), "%04X", crc16(body));
  if (!checksum.equalsIgnoreCase(expected)) {
    badCRC++;
    Serial.println("RX: checksum salah");
    return;
  }
  int bits = -1;
  uint32_t interval = 60;
  int sep = body.indexOf('|');
  if (sep >= 0) {
    int cut = body.indexOf('|', sep + 1);
    uint32_t mask;
    if (cut < 0 || !unsignedNumber(body.substring(sep + 1, cut), mask) || mask > 127 ||
        !unsignedNumber(body.substring(cut + 1), interval) || interval < 10 || interval > 60) {
      badCRC++;
      return;
    }
    bits = mask;
    body = body.substring(0, sep);
    if (body == "B01") {
      Serial.println("TX hanya mengirim status. Periksa RTC WIB dan tahun di AP TX.");
      heard(bits, interval, rssi, snr);
      sendClock();
      return;
    }
  }
  String f[16];
  if (split(body, f, 16) != 16 || f[0] != "B01" || !validStamp(f[3])) {
    badCRC++;
    Serial.println("RX: field/ID/RTC salah");
    return;
  }
  uint32_t session, seq, tips;
  if (!unsignedNumber(f[1], session) || !unsignedNumber(f[2], seq) || !seq || seq > 2147483647UL ||
      !unsignedNumber(f[15], tips)) {
    badCRC++;
    return;
  }
  for (int i = 4; i <= 14; i++) {
    if (!numeric(f[i])) {
      badCRC++;
      return;
    }
  }
  if (!haveSeq || session != lastSession) {
    haveSeq = true;
    lastSession = session;
    lastSeq = seq;
    received = 1;
    lost = 0;
  } else {
    if (seq <= lastSeq) {
      duplicates++;
      return;
    }
    lost += (uint32_t)(seq - lastSeq - 1);
    lastSeq = seq;
    received++;
  }
  String line = body + "," + String(rssi) + "," + String(snr, 2) + "," +
                String((unsigned long)lost) + "," + String(lossPct(), 2);
  heard(bits, interval, rssi, snr);
  measuredAt = heardAt;
  lastWeather = makeJSON(line);
  if (!lastWeather.length())
    lastWeather = "null";
  else {
    lastWeather.remove(lastWeather.length() - 1);
    lastWeather +=
        ",\"rain_tips_today\":" + String(tips) + ",\"delta_temp_c\":" + jsonNumber(f[14]) + "}";
    latestIsWeather = true;
  }
  latest = "Waktu: " + f[3] + " WIB\nDHT22: " + f[4] + " C / " + f[5] + " %\nBME/BMP: " + f[6] +
           " C / " + f[7] + " % / " + f[8] + " hPa\nCahaya: " + f[9] +
           " lux\nHujan 60 menit: " + f[10] + " mm\nHujan harian: " + f[11] +
           " mm\nDew point: " + f[12] + " C\nHeat index: " + f[13] + " C\nSelisih suhu: " + f[14] +
           " C\nTip: " + f[15] + "\nRSSI: " + String(rssi) + " dBm | SNR: " + String(snr, 2) +
           " dB\nPaket: " + f[2] + " | Hilang: " + String((unsigned long)lost) + " (" +
           String(lossPct(), 2) + " %)\nStatus hujan: " +
           (f[10] == "nan" ? "N/A" : (f[10].toFloat() > 20 ? "HUJAN LEBAT" : "Normal"));
  lastPacketMs = millis();
  Serial.println("RX: " + line);
  bool logged = false;
  if (sdOK) {
    logged = appendLine(dailyPath(f[3]), line, true);
    if (logged && appendLine(QUEUE_PATH, line, false))
      return;
    Serial.println("SD gagal tulis: beralih ke RAM");
    markSDFailed();
  }
  ramPush(line, logged);
  Serial.printf("Fallback RAM: %u/%u\n", ramCount, RAM_CAP);
}

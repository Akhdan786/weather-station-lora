#pragma once
// ---- Pulsa hujan dan penyimpanan ----
void IRAM_ATTR rainISR() {
  uint32_t now = millis();
  portENTER_CRITICAL_ISR(&rainMux);
  if (!hadTip || (uint32_t)(now - lastTipMs) >= DEBOUNCE_MS) {
    pendingTips++;
    lastTipMs = now;
    hadTip = true;
  }
  portEXIT_CRITICAL_ISR(&rainMux);
}
uint32_t dateKey(const DateTime& t) {
  return (uint32_t)t.year() * 10000 + t.month() * 100 + t.day();
}
// Satu blob menjaga konsistensi total dan histori saat restart.
struct RainState {
  uint32_t magic, day, tips;
  float mm;
  MinuteBin history[60];
};
void saveRain() {
  if (!rainDirty)
    return;
  RainState s = {0x52414934, dayKey, dayTips, dayRain, {}};
  memcpy(s.history, bins, sizeof(bins));
  if (prefs.putBytes("rain4", &s, sizeof(s)) == sizeof(s)) {
    rainDirty = false;
    lastSave = millis();
  } else {
    lastSave = millis();
    Serial.println("[NVS] Gagal menyimpan hujan; akan dicoba ulang");
  }
}
void loadRain() {
  RainState s = {};
  if (prefs.getBytesLength("rain4") == sizeof(s) &&
      prefs.getBytes("rain4", &s, sizeof(s)) == sizeof(s) && s.magic == 0x52414934 &&
      isfinite(s.mm) && s.mm >= 0) {
    dayKey = s.day;
    dayTips = s.tips;
    dayRain = s.mm;
    memcpy(bins, s.history, sizeof(bins));
  } else {
    dayKey = prefs.getUInt("day", 0);
    dayTips = prefs.getUInt("tips", 0);
    dayRain = prefs.getFloat("rain", 0);
  }
}
void clearHour() {
  memset(bins, 0, sizeof(bins));
  rainDirty = true;
}
// Reset hanya atas permintaan pengguna. Pulsa selama penulisan tetap dihitung.
bool resetRain() {
  RainState empty = {};
  empty.magic = 0x52414934;
  empty.day = rtcTimeOK ? dateKey(cachedNow) : dayKey;
  portENTER_CRITICAL(&rainMux);
  uint32_t oldPending = pendingTips;
  pendingTips = 0;
  portEXIT_CRITICAL(&rainMux);
  if (prefs.putBytes("rain4", &empty, sizeof(empty)) != sizeof(empty)) {
    portENTER_CRITICAL(&rainMux);
    pendingTips += oldPending;
    portEXIT_CRITICAL(&rainMux);
    return false;
  }
  dayKey = empty.day;
  dayTips = unassignedTips = 0;
  dayRain = 0;
  tipSeen = false;
  memset(bins, 0, sizeof(bins));
  rainDirty = false;
  lastSave = millis();
  Serial.println("[RAIN] Reset tersimpan: 0 tip, 0.000 mm");
  return true;
}

void setRainEdge() {
  // Saat boot belum ada interrupt yang perlu dilepas.
  static bool configured = false;
  if (configured)
    detachInterrupt(digitalPinToInterrupt(RAIN_PIN));
  portENTER_CRITICAL(&rainMux);
  hadTip = false;
  portEXIT_CRITICAL(&rainMux);
  attachInterrupt(digitalPinToInterrupt(RAIN_PIN), rainISR, rainChange ? CHANGE : FALLING);
  configured = true;
}

void collectRain(const DateTime& t) {
  uint32_t n;
  portENTER_CRITICAL(&rainMux);
  n = pendingTips;
  pendingTips = 0;
  portEXIT_CRITICAL(&rainMux);
  uint32_t key = dateKey(t);
  if (key != dayKey) {
    dayKey = key;
    dayTips = 0;
    dayRain = 0;
    rainDirty = true;
    saveRain();
  }
  if (n) {
    tipSeen = true;
    dayTips += n;
    dayRain += n * factor;
    rainDirty = true;
    uint32_t m = t.unixtime() / 60;
    MinuteBin& b = bins[m % 60];
    if (b.minute != m) {
      b.minute = m;
      b.mm = 0;
    }
    b.mm += n * factor;
    Serial.printf("[RAIN] +%lu tip | Total: %lu tip | %.3f mm\n", (unsigned long)n,
                  (unsigned long)dayTips, dayRain);
  }
}
float hourlyRain(const DateTime& t) {
  uint32_t m = t.unixtime() / 60;
  float total = 0;
  for (auto& b : bins) {
    if (b.minute && m >= b.minute && m - b.minute < 60)
      total += b.mm;
  }
  return total;
}
uint16_t crc16(const String& s) {
  uint16_t crc = 0xFFFF;
  for (size_t i = 0; i < s.length(); i++) {
    crc ^= (uint16_t)(uint8_t)s[i] << 8;
    for (int j = 0; j < 8; j++)
      crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021) : (uint16_t)(crc << 1);
  }
  return crc;
}
String stamp(const DateTime& t) {
  char s[24];
  snprintf(s, sizeof(s), "%04u-%02u-%02uT%02u:%02u:%02u", t.year(), t.month(), t.day(), t.hour(),
           t.minute(), t.second());
  return String(s);
}
String val(float f, int digits = 2) {
  return isfinite(f) ? String(f, digits) : String("nan");
}
float dewPoint(float t, float h) {
  if (!isfinite(t) || !isfinite(h) || h <= 0 || h > 100 || t <= -243.12f)
    return NAN;
  float g = logf(h / 100) + 17.62f * t / (243.12f + t);
  return 243.12f * g / (17.62f - g);
}

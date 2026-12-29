#pragma once
// ---- Radio dan sensor ----
bool startRadio() {
  SPI.begin(LORA_SCK, LORA_MISO, LORA_MOSI, LORA_NSS);
  LoRa.setPins(LORA_NSS, LORA_RST, LORA_DIO0);
  if (!LoRa.begin(433E6))
    return false;
  LoRa.setSpreadingFactor(10);
  LoRa.setSignalBandwidth(125E3);
  LoRa.setCodingRate4(5);
  LoRa.setSyncWord(0x12);
  LoRa.enableCrc();
  LoRa.setTxPower(14);
  return true;
}
bool responds(uint8_t addr) {
  Wire.beginTransmission(addr);
  return Wire.endTransmission() == 0;
}
// Periksa alamat perangkat di PCB sekali saat boot.
void checkBus() {
  Serial.printf("[I2C] SDA=%d SCL=%d\n", SDA_PIN, SCL_PIN);
  const uint8_t addresses[] = {0x68, 0x76, 0x77, 0x23, 0x5C};
  for (uint8_t addr : addresses) {
    const char* name = addr == 0x68 ? "DS3231" :
        (addr == 0x76 || addr == 0x77 ? "BMP280" : "BH1750");
    Serial.printf("[I2C] %s 0x%02X %s\n", name, (unsigned)addr,
                  responds(addr) ? "ACK" : "tidak merespons");
  }
}
bool goodClock(const DateTime& t) {
  return t.year() >= 2026 && t.year() <= 2099 && t.isValid();
}
void probeSensors() {
  if (!bmpOK) {
    for (uint8_t addr : {0x76, 0x77}) {
      if (!responds(addr))
        continue;
      bmpOK = bmp.begin(addr);
      Serial.printf("[BMP280] 0x%02X %s\n", addr, bmpOK ? "OK" : "Gagal");
      if (bmpOK) {
        baroAddr = addr;
        break;
      }
    }
  }
  if (!lightOK) {
    lightOK = light.begin(BH1750::CONTINUOUS_HIGH_RES_MODE, 0x23, &Wire);
    if (!lightOK)
      lightOK = light.begin(BH1750::CONTINUOUS_HIGH_RES_MODE, 0x5C, &Wire);
  }
  if (!rtcOK) {
    rtcOK = responds(0x68) && rtc.begin(&Wire);
    rtcTimeOK = rtcOK && !rtc.lostPower();
    if (rtcTimeOK) {
      cachedNow = rtc.now();
      rtcTimeOK = goodClock(cachedNow);
    }
  }
  if (!loraOK)
    loraOK = startRadio();
}
void readSensors() {
  dt = dht.readTemperature();
  dh = dht.readHumidity();
  bt = NAN;
  bp = NAN;
  lux = NAN;
  if (dt < -40 || dt > 80 || dh < 0 || dh > 100 || !isfinite(dt) || !isfinite(dh))
    dt = dh = NAN;
  if (bmpOK && !responds(baroAddr))
    bmpOK = false;
  if (bmpOK) {
    bt = bmp.readTemperature();
    bp = bmp.readPressure() / 100.0f;
  }
  if (lightOK) {
    lux = light.readLightLevel();
    if (!isfinite(lux) || lux < 0) {
      lux = NAN;
      lightOK = false;
    }
  }
  if (bmpOK && (!isfinite(bt) || !isfinite(bp) || bp < 300 || bp > 1100 || bt < -40 || bt > 85)) {
    bmpOK = false;
    bt = bp = NAN;
  }
  dew = dewPoint(dt, dh);
  heat = isfinite(dt) && isfinite(dh) ? dht.computeHeatIndex(dt, dh, false) : NAN;

}
String displayVal(float f, const char* unit, int digits = 2) {
  return isfinite(f) ? String(f, digits) + " " + unit : String("Tidak terbaca / N/A");
}
void showWeather(const DateTime& t) {
  float hour = rtcTimeOK ? hourlyRain(t) : NAN;
  uint32_t elapsed = (uint32_t)(millis() - lastSend) / 1000UL;
  uint32_t remaining = elapsed >= intervalSec ? 0 : intervalSec - elapsed;
  latest = "Waktu          : " +
           (rtcTimeOK ? stamp(t) + " WIB" : String(rtcOK ? "RTC terdeteksi, atur WIB melalui AP" : "DS3231 tidak siap, periksa J5 dan 0x68"));
  latest += "\n[DHT22]\nSuhu           : " + displayVal(dt, "C") +
            "\nKelembapan     : " + displayVal(dh, "%");
  latest +=
      "\n[" + String("BMP280") + "]\nSuhu           : " + displayVal(bt, "C") +
      "\nTekanan udara  : " + displayVal(bp, "hPa");
  latest += "\n[BH1750]\nCahaya         : " + displayVal(lux, "lux");
  latest +=
      "\n[RAIN GAUGE]\nGPIO 6         : " + String(digitalRead(RAIN_PIN) ? "HIGH (1)" : "LOW (0)");
  latest += "\nJumlah tip     : " + String(dayTips) + " tip";
  latest += "\nKalibrasi      : " + String(factor, 3) + " mm/tip";
  latest += "\nMode reed      : " + String(rainChange ? "CHANGE" : "FALLING");
  latest += "\nTip tanpa RTC  : " + String(unassignedTips);
  latest += "\nHujan 60 menit : " + displayVal(hour, "mm/jam", 3);
  latest += "\nHujan hari ini : " + String(dayRain, 3) + " mm" +
            (rtcTimeOK ? String("") : String(" (total tersimpan, RTC belum valid)"));
  latest += "\n[DATA TAMBAHAN]\nDew point      : " + displayVal(dew, "C") +
            "\nHeat index     : " + displayVal(heat, "C");
  latest += "\nSelisih suhu   : " + displayVal(dt - bt, "C");
  latest += "\n[LORA TX]\nStatus         : " +
            (loraOK ? txStatus : String("LoRa gagal inisialisasi, cek Ra-02")) +
            "\nNomor paket    : " + String(seq) + "\nPaket terkirim : " + String(sentOK) +
            "\nInterval       : " + String(intervalSec) + " detik";
  latest += "\nKirim berikut  : " +
            (loraOK ? String(remaining) + " detik" : String("Tidak siap"));
  Serial.println("\n========================================");
  Serial.println(" WEATHER STATION - KELOMPOK B | TX");
  Serial.println("========================================");
  Serial.println(latest);
  Serial.println("========================================");
}

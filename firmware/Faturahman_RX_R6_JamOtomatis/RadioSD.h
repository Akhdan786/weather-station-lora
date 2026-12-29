#pragma once
// ---- Radio dan kartu SD ----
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
  return true;
}
// Card-specific checkpoint: never apply an old byte offset to a different card.
// An existing card without queue.id is replayed from offset zero; API dedup handles replay.
bool startSD() {
  pinMode(SD_CS, OUTPUT);
  digitalWrite(SD_CS, HIGH);
  sdSPI.begin(SD_SCK, SD_MISO, SD_MOSI, SD_CS);
  if (!SD.begin(SD_CS, sdSPI, 4000000)) {
    SD.end();
    if (!SD.begin(SD_CS, sdSPI, 1000000)) {
      Serial.println("SD gagal mount 4/1 MHz");
      return false;
    }
  }
  if (SD.cardType() == CARD_NONE) {
    SD.end();
    return false;
  }
  File f = SD.open(QUEUE_PATH, FILE_APPEND);
  if (!f) {
    SD.end();
    return false;
  }
  uint32_t size = f.size();
  f.close();
  uint32_t cardID = 0;
  File id = SD.open(QUEUE_ID_PATH, FILE_READ);
  if (id) {
    if (id.size() == sizeof(cardID))
      id.read((uint8_t*)&cardID, sizeof(cardID));
    id.close();
  }
  if (!cardID) {
    do {
      cardID = esp_random();
    } while (!cardID);
    id = SD.open(QUEUE_ID_PATH, FILE_WRITE);
    if (!id) {
      SD.end();
      return false;
    }
    bool ok = id.write((const uint8_t*)&cardID, sizeof(cardID)) == sizeof(cardID);
    id.flush();
    id.close();
    if (!ok) {
      SD.end();
      return false;
    }
  }
  if (prefs.getUInt("queueID", 0) != cardID || queueOffset > size) {
    if (prefs.putUInt("offset", 0) != sizeof(uint32_t) ||
        prefs.putUInt("queueID", cardID) != sizeof(uint32_t)) {
      SD.end();
      return false;
    }
    queueOffset = 0;
  }
  return true;
}
bool appendLine(const String& path, const String& line, bool header) {
  File f = SD.open(path.c_str(), FILE_APPEND);
  if (!f)
    return false;
  bool ok = true;
  if (header && f.size() == 0)
    ok = (f.println(HEADER) == strlen(HEADER) + 2);
  if (ok)
    ok = (f.println(line) == line.length() + 2);
  f.flush();
  f.close();
  return ok;
}

void markSDFailed() {
  sdErrors++;
  sdOK = false;
  SD.end();
  lastSDTry = millis();
}
// Once mounted, migrate pending RAM records to the daily CSV + SD queue.
void flushRamToSD() {
  if (!sdOK || !ramCount || cloudBusy)
    return;
  RamRecord& r = ramQueue[ramHead];
  String line(r.line);
  String f[FIELD_COUNT];
  if (split(line, f, FIELD_COUNT) != FIELD_COUNT) {
    ramDropped++;
    ramPop();
    return;
  }
  if (!r.logged) {
    if (!appendLine(dailyPath(f[3]), line, true)) {
      markSDFailed();
      return;
    }
    r.logged = true;
  }
  if (!appendLine(QUEUE_PATH, line, false)) {
    markSDFailed();
    return;
  }
  ramPop();
}

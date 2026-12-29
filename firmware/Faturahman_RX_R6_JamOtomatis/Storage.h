#pragma once
void ramPop() {
  if (ramCount) {
    ramHead = (ramHead + 1) % RAM_CAP;
    ramCount--;
  }
}
bool ramPush(const String& line, bool logged) {
  if (ramCount >= RAM_CAP || line.length() >= sizeof(ramQueue[0].line)) {
    ramDropped++;
    Serial.println("RAM penuh/paket panjang: data baru tidak tersimpan");
    return false;
  }
  RamRecord& r = ramQueue[(ramHead + ramCount) % RAM_CAP];
  line.toCharArray(r.line, sizeof(r.line));
  r.logged = logged;
  ramCount++;
  return true;
}

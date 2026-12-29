#pragma once
// ---- Validasi paket ----
uint16_t crc16(const String& s) {
  uint16_t crc = 0xFFFF;
  for (size_t i = 0; i < s.length(); i++) {
    crc ^= (uint16_t)(uint8_t)s[i] << 8;
    for (int j = 0; j < 8; j++)
      crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021) : (uint16_t)(crc << 1);
  }
  return crc;
}
unsigned split(const String& s, String* out, unsigned cap) {
  unsigned n = 0;
  int start = 0;
  for (unsigned i = 0; i <= s.length(); i++) {
    if (i == s.length() || s[i] == ',') {
      if (n >= cap)
        return cap + 1;
      out[n++] = s.substring(start, i);
      start = i + 1;
    }
  }
  return n;
}
bool unsignedNumber(const String& s, uint32_t& v) {
  if (!s.length())
    return false;
  uint64_t x = 0;
  for (unsigned i = 0; i < s.length(); i++) {
    if (s[i] < '0' || s[i] > '9')
      return false;
    x = x * 10 + s[i] - '0';
    if (x > UINT32_MAX)
      return false;
  }
  v = x;
  return true;
}
bool numeric(const String& s) {
  if (s == "nan")
    return true;
  if (!s.length())
    return false;
  char* e = nullptr;
  float x = strtof(s.c_str(), &e);
  return e && *e == 0 && e != s.c_str() && isfinite(x);
}
bool validStamp(const String& s) {
  if (s.length() != 19)
    return false;
  for (int i = 0; i < 19; i++) {
    char c = s[i];
    if (i == 4 || i == 7) {
      if (c != '-')
        return false;
    } else if (i == 10) {
      if (c != 'T')
        return false;
    } else if (i == 13 || i == 16) {
      if (c != ':')
        return false;
    } else if (c < '0' || c > '9')
      return false;
  }
  int y = s.substring(0, 4).toInt(), m = s.substring(5, 7).toInt(), d = s.substring(8, 10).toInt();
  if (y < 2020 || y > 2099 || m < 1 || m > 12)
    return false;
  int md[] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
  if (y % 4 == 0)
    md[1] = 29;
  return d >= 1 && d <= md[m - 1] && s.substring(11, 13).toInt() < 24 &&
         s.substring(14, 16).toInt() < 60 && s.substring(17, 19).toInt() < 60;
}
String esc(String s) {
  s.replace("&", "&amp;");
  s.replace("<", "&lt;");
  s.replace(">", "&gt;");
  s.replace("\"", "&quot;");
  s.replace("'", "&#39;");
  return s;
}
String dailyPath(const String& ts) {
  return "/" + ts.substring(0, 10) + ".csv";
}
float lossPct() {
  return received + lost ? 100.0 * (double)lost / (double)(received + lost) : 0;
}

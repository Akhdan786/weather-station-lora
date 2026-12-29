#pragma once
// ---- Unggah Supabase ----
// Convert validated CSV to numeric JSON; no ArduinoJson dependency.
String jsonNumber(const String& s) {
  if (s == "nan" || !numeric(s))
    return "null";
  float v = s.toFloat();
  return isfinite(v) ? String(v, 4) : String("null");
}
String makeJSON(const String& line) {
  String f[FIELD_COUNT];
  uint32_t seq;
  if (split(line, f, FIELD_COUNT) != FIELD_COUNT || f[0] != "B01" || !validStamp(f[3]) ||
      !unsignedNumber(f[2], seq) || seq > 2147483647UL)
    return "";
  String body;
  body.reserve(480);
  body = "{\"node_id\":\"";
  body += CLOUD_NODE;
  body += "\",\"seq\":";
  body += String(seq);
  body += ",\"measured_at\":\"";
  body += f[3];
  body += "+07:00\"";
  const char* names[] = {"temp_dht",     "hum_dht",    "temp_bme",      "hum_bme",
                         "pressure_hpa", "lux",        "rain_rate_mmh", "rain_today_mm",
                         "dew_point",    "heat_index", "rssi",          "snr"};
  const int indexes[] = {4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 16, 17};
  for (int i = 0; i < 12; i++) {
    body += ",\"";
    body += names[i];
    body += "\":";
    body += jsonNumber(f[indexes[i]]);
  }
  body += '}';
  return body;
}
// Single-object POST: require a real 200 response with one accounted-for item.
int replyCount(const String& s, const char* key) {
  String tag = "\"";
  tag += key;
  tag += '"';
  int p = s.indexOf(tag);
  if (p < 0)
    return -1;
  p = s.indexOf(':', p + tag.length());
  if (p < 0)
    return -1;
  p++;
  while (p < (int)s.length() && isspace((unsigned char)s[p])) p++;
  if (p >= (int)s.length() || s[p] < '0' || s[p] > '9')
    return -1;
  int n = 0;
  while (p < (int)s.length() && s[p] >= '0' && s[p] <= '9') {
    n = n * 10 + s[p++] - '0';
    if (n > 50)
      return -1;
  }
  return n;
}
void cloudWorker(void*) {
  CloudJob job;
  for (;;) {
    if (xQueueReceive(jobs, &job, portMAX_DELAY) != pdTRUE)
      continue;
    CloudResult res = {};
    res.httpCode = -1;
    String body = makeJSON(String(job.line));
    if (!body.length()) {
      res.advance = true;
      res.rejected = true;
      res.httpCode = -2;
      strcpy(res.reply, "CSV tidak valid untuk API");
    } else if (WiFi.status() == WL_CONNECTED) {
      WiFiClientSecure client;
      client.setCACert(ROOT_CA);
      client.setHandshakeTimeout(15);
      HTTPClient http;
      http.setConnectTimeout(10000);
      http.setTimeout(15000);
      String url = INGEST_URL;
      if (http.begin(client, url)) {
        http.addHeader("Content-Type", "application/json");
        http.addHeader("x-device-token", job.token);
        res.httpCode = http.POST(body);
        if (res.httpCode > 0) {
          String reply = http.getString();
          reply.toCharArray(res.reply, sizeof(res.reply));
          if (res.httpCode == 200) {
            int a = replyCount(reply, "accepted"), d = replyCount(reply, "duplicates"),
                r = replyCount(reply, "rejected");
            res.advance = (a >= 0 && d >= 0 && r >= 0 && a + d + r == 1 &&
                           replyCount(reply, "received") == 1);
            res.rejected = res.advance && r == 1;
            res.duplicate = res.advance && d == 1;
          } else if (res.httpCode == 400) {
            res.advance = true;
            res.rejected = true;
          }
        } else {
          HTTPClient::errorToString(res.httpCode).toCharArray(res.reply, sizeof(res.reply));
        }
        http.end();
      } else {
        strcpy(res.reply, "HTTP begin gagal");
      }
    } else {
      strcpy(res.reply, "Wi-Fi offline");
    }
    xQueueSend(results, &res, portMAX_DELAY);
  }
}
void serviceCloud() {
  if (!jobs || !results) {
    lastCloud = "Worker cloud gagal dibuat; restart RX";
    return;
  }
  CloudResult res;
  if (cloudBusy && xQueueReceive(results, &res, 0) == pdTRUE) {
    cloudBusy = false;
    statusHTTP = res.httpCode;
    lastCloudTry = millis();
    if (res.advance && res.rejected) {
      String reject = inflightLine + ",HTTP " + String(res.httpCode) + ",\"";
      String msg = res.reply;
      msg.replace("\r", " ");
      msg.replace("\n", " ");
      msg.replace("\"", "\"\"");
      reject += msg;
      reject += '"';
      if (sdOK) {
        if (!appendLine(REJECT_PATH, reject, false)) {
          markSDFailed();
          if (!inflightRAM)
            res.advance = false;
        }
      } else if (!inflightRAM)
        res.advance = false;
      if (res.advance) {
        lastReject = reject;
        Serial.println("REJECT: " + reject);
      }
    }
    if (res.advance) {
      bool committed = false;
      if (inflightRAM) {
        ramPop();
        committed = true;
      } else if (prefs.putUInt("offset", cloudNextOffset) == sizeof(uint32_t)) {
        queueOffset = cloudNextOffset;
        committed = true;
      }
      if (committed) {
        if (res.rejected)
          cloudRejected++;
        else if (res.duplicate)
          cloudDuplicates++;
        else
          cloudAccepted++;
        lastCloud = res.rejected ? "Ditolak API (lihat log)"
                                 : (res.duplicate ? "OK, duplicate" : "OK, accepted");
        retryDelay = 250;
        backoff = 10000;
      } else {
        lastCloud = "Gagal simpan offset NVS";
        retryDelay = 10000;
      }
    } else {
      lastCloud = "Retry, HTTP " + String(res.httpCode);
      if (res.httpCode == 401 || res.httpCode == 403)
        retryDelay = 300000;
      else {
        retryDelay = backoff;
        backoff = backoff < 150000 ? backoff * 2 : 300000;
      }
    }
    Serial.println("Supabase: " + lastCloud + " | HTTP " + String(res.httpCode));
    if (res.reply[0])
      Serial.println(res.reply);
  }
  if (cloudBusy) return;
  if (!deviceToken.length()) {
    lastCloud = "Isi device token di AP RX";
    return;
  }
  if (WiFi.status() != WL_CONNECTED) {
    lastCloud = "Wi-Fi belum terhubung";
    return;
  }
  if (time(nullptr) < 1767225600) {
    lastCloud = "Menunggu sinkronisasi NTP untuk HTTPS";
    return;
  }
  if (millis() - lastCloudTry < retryDelay)
    return;
  static uint32_t lastScan = 0;
  if (!ramCount && millis() - lastScan < 1000)
    return;
  lastScan = millis();
  String line;
  uint32_t next = 0;
  bool fromRAM = false;
  // Prefer durable backlog. RAM is used directly when SD is unavailable.
  if (sdOK) {
    File file = SD.open(QUEUE_PATH, FILE_READ);
    if (!file) {
      markSDFailed();
    } else {
      if (queueOffset < file.size()) {
        if (file.seek(queueOffset)) {
          line = file.readStringUntil('\n');
          next = file.position();
          line.trim();
        } else {
          file.close();
          markSDFailed();
          return;
        }
      }
      file.close();
    }
  }
  if (!next && ramCount) {
    line = ramQueue[ramHead].line;
    fromRAM = true;
  }
  if (!next && !fromRAM)
    return;
  String check[FIELD_COUNT];
  if (!line.length() || split(line, check, FIELD_COUNT) != FIELD_COUNT || line.length() >= 384) {
    Serial.println("Antrean rusak: " + line);
    if (fromRAM) {
      lastReject = line;
      cloudRejected++;
      ramPop();
    } else if (appendLine(REJECT_PATH, line, false) &&
               prefs.putUInt("offset", next) == sizeof(uint32_t))
      queueOffset = next;
    else
      markSDFailed();
    return;
  }
  static CloudJob job = {};
  line.toCharArray(job.line, sizeof(job.line));
  deviceToken.toCharArray(job.token, sizeof(job.token));
  if (xQueueSend(jobs, &job, 0) == pdTRUE) {
    inflightLine = line;
    inflightRAM = fromRAM;
    cloudNextOffset = next;
    cloudBusy = true;
    lastCloudTry = millis();
    Serial.println("POST TX01 | seq=" + check[2] + " | " + check[3] + " WIB");
  }
}

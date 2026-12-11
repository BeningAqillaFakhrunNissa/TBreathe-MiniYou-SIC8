
#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <SPI.h>
#include <Adafruit_GFX.h>
#include <Adafruit_ST7789.h>
#include <time.h>
#include <atomic>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <string.h>
#include <ctype.h>

#include "tbreathe_secrets.h"
#include "AudioTest.h"

// ==========================================
// 1. KONFIGURASI WIFI DAN SERVER
// ==========================================

const char* ssid = "YOUR_WIFI_SSID";
const char* password = "YOUR_WIFI_PASSWORD";

const char* DEVICE_ID = "TBREATHE-001";

const char* API_URL =
  "https://tbreathe-api.beningaqilla73.workers.dev/api/device/telemetry";

const char* SYNC_URL =
  "https://tbreathe-api.beningaqilla73.workers.dev/api/device/sync";

// ==========================================
// 2. KONFIGURASI PIN
// ==========================================

#define TFT_CS  -1
#define TFT_DC   2
#define TFT_RST  4
#define TFT_SCL 18
#define TFT_SDA 23

#define PIR_PIN    27
#define BUTTON_PIN 26
#define LED_PIN    25

Adafruit_ST7789 tft(
  TFT_CS, TFT_DC, TFT_RST
);

std::atomic<int> ledStatus{0};
// Snapshot dari loop; networkTask tidak membaca variabel audio lintas task.
// -1 = belum tersedia; stage 0=READY, 1=FIRST, 2=SECOND, 3=CONFIRMED.
std::atomic<int> monitorSpeaker{-1};
std::atomic<int> monitorMic{-1};
std::atomic<int> monitorStage{0};

// ==========================================
// 3. WARNA TFT
// ==========================================

const uint16_t BG     = 0xE75D;
const uint16_t FACE   = 0x08E5;
const uint16_t TEXT   = 0x2249;
const uint16_t CYAN   = 0x977D;
const uint16_t YELLOW = 0xFE68;
const uint16_t PINK   = 0xFB76;
const uint16_t RED    = 0xEB6D;
const uint16_t DIM    = 0x3B2D;

// ==========================================
// 4. STATUS EKSPRESI
// ==========================================

enum ScreenState {
  READY,
  REMINDER,
  UNCONFIRMED,
  CONFIRMED,
  LISTENING,
  THINKING,
  SPEAKING,
  FAMILY_MESSAGE,
  NO_WIFI,
  ERROR_STATE,
  SLEEPING
};

ScreenState currentState = READY;

void showState(ScreenState state);

// Tidak ada rotasi ekspresi otomatis pada mode normal.
// DEMO lokal hanya dijalankan melalui Serial Monitor.
bool demoActive = false;
bool demoConfirmed = false;
unsigned long demoStarted = 0;
unsigned long demoLastReminder = 0;
int demoRepeatCount = 0;
const unsigned long DEMO_GRACE_MS = 30000;
const unsigned long DEMO_REPEAT_MS = 15000;
const int DEMO_MAX_REPEATS = 2;

// Antrean satu elemen mengisolasi networkTask dari loop/TFT/audio.
struct SyncReply {
  char ack[7];
  char ackId[37];
  char activeId[37];
  char receipt[65];
  uint32_t due, expiry, repeat, next;
  uint8_t sound, volume;
  unsigned long receivedAt;
};
struct ConfirmationRequest { char id[37]; };
struct ScheduleReceipt { char token[65]; };
QueueHandle_t scheduleReceipts = NULL;
bool parseSyncReply(String line, SyncReply& reply);
QueueHandle_t syncReplies = NULL, confirmationRequests = NULL;
SyncReply latestSync = {};
bool haveSync = false;
bool realActive = false, realConfirmed = false, confirmPending = false;
bool confirmRejected = false;
char currentOccurrence[37] = {}, pendingOccurrence[37] = {};
char rejectedOccurrence[37] = {};
uint32_t nextRepeatAt = 0;
unsigned long confirmationDisplayAt = 0;

unsigned long stateStarted = 0;

const char* titles[] = {
  "Halo, saya siap",
  "DEMO: Pengingat obat",
  "DEMO: Belum konfirmasi",
  "DEMO: Dikonfirmasi",
  "Saya mendengarkan",
  "Sebentar ya...",
  "Menjawab...",
  "Pesan dari keluarga",
  "Tidak ada Wi-Fi",
  "Terjadi kesalahan",
  "Istirahat"
};

const char* subtitles[] = {
  "Menunggu jadwal dari website",
  "Tes lokal: tekan tombol",
  "Tes lokal: menunggu tombol",
  "Konfirmasi lokal, belum ke web",
  "Simulasi mikrofon",
  "Simulasi pemrosesan",
  "Simulasi audio",
  "Simulasi pesan keluarga",
  "Menunggu koneksi Wi-Fi",
  "Periksa koneksi dan sinkronisasi",
  "Mode istirahat"
};


// ==========================================
// 5. TEKS RATA TENGAH
// ==========================================

void centerText(
  const char* text,
  int y,
  int size,
  uint16_t color
) {

  int16_t x1, y1;
  uint16_t w, h;

  tft.setTextWrap(false);

  do {

    tft.setTextSize(size);

    tft.getTextBounds(
      text, 0, y,
      &x1, &y1, &w, &h
    );

    if (w <= 230 || size == 1) {
      break;
    }

    size--;

  } while (size >= 1);

  tft.setTextColor(color);
  tft.setCursor((240 - w) / 2, y);
  tft.print(text);
}

// ==========================================
// 6. FUNGSI GAMBAR WAJAH
// ==========================================

void arc(
  int cx, int cy,
  int rx, int ry,
  int start, int finish,
  uint16_t color,
  int thickness = 3
) {

  for (int a = start; a <= finish; a += 2) {

    float rad = a * PI / 180.0;

    int x = cx + cos(rad) * rx;
    int y = cy + sin(rad) * ry;

    tft.fillCircle(
      x, y, thickness, color
    );
  }
}

void eye(int x, int y, uint16_t color) {

  tft.fillCircle(x, y, 15, color);

  tft.fillCircle(
    x - 4, y - 5, 3, FACE
  );
}

void happyEye(int x, int y) {

  arc(
    x, y, 15, 12,
    180, 360, CYAN
  );
}

void smile() {

  arc(
    120, 116, 19, 15,
    15, 165, CYAN
  );
}

void heart(int x, int y) {

  tft.fillCircle(x - 6, y, 7, PINK);
  tft.fillCircle(x + 6, y, 7, PINK);

  tft.fillTriangle(
    x - 12, y + 2,
    x + 12, y + 2,
    x, y + 18,
    PINK
  );
}

// ==========================================
// 7. SEBELAS EKSPRESI TFT
// ==========================================

void showState(ScreenState state) {

  currentState = state;

  tft.fillScreen(BG);

  centerText("TBreathe", 16, 3, TEXT);

  tft.fillRoundRect(
    10, 48, 220, 110, 25, FACE
  );

  switch (state) {

    case READY:

      eye(78, 91, CYAN);
      eye(162, 91, CYAN);
      smile();

      break;

    case REMINDER:

      eye(78, 91, YELLOW);
      eye(162, 91, YELLOW);

      tft.drawCircle(120, 131, 8, YELLOW);
      tft.drawCircle(120, 131, 7, YELLOW);

      break;

    case UNCONFIRMED:

      eye(78, 91, YELLOW);
      eye(162, 91, YELLOW);

      tft.fillRect(61, 72, 35, 13, FACE);
      tft.fillRect(145, 72, 35, 13, FACE);

      arc(
        120, 140, 16, 12,
        195, 345, YELLOW
      );

      break;

    case CONFIRMED:

      happyEye(78, 95);
      happyEye(162, 95);
      smile();

      break;

    case LISTENING:

      eye(78, 85, CYAN);
      eye(162, 85, CYAN);

      for (int i = 0; i < 5; i++) {

        int h = (i % 2 == 0) ? 18 : 9;

        tft.fillRoundRect(
          91 + i * 14,
          130 - h / 2,
          7, h, 3, CYAN
        );
      }

      break;

    case THINKING:

      tft.fillCircle(80, 105, 7, DIM);
      tft.fillCircle(120, 105, 11, CYAN);
      tft.fillCircle(160, 105, 7, DIM);

      break;

    case SPEAKING:

      eye(78, 89, CYAN);
      eye(162, 89, CYAN);

      tft.fillRoundRect(
        102, 123, 36, 17, 8, CYAN
      );

      break;

    case FAMILY_MESSAGE:

      eye(78, 91, CYAN);
      happyEye(162, 96);
      smile();
      heart(203, 66);

      break;

    case NO_WIFI:

      centerText("?", 76, 7, YELLOW);

      break;

    case ERROR_STATE:

      centerText("!", 76, 7, RED);

      break;

    case SLEEPING:

      tft.fillRoundRect(
        65, 94, 28, 5, 2, DIM
      );

      tft.fillRoundRect(
        147, 94, 28, 5, 2, DIM
      );

      tft.fillRoundRect(
        109, 126, 22, 5, 2, DIM
      );

      tft.setTextColor(DIM);
      tft.setTextSize(2);
      tft.setCursor(193, 63);
      tft.print("Z");

      break;
  }

  const char* title = titles[state];
  const char* subtitle = subtitles[state];
  if (realActive && state == REMINDER) {
    title = "Waktunya pengingat"; subtitle = "Tekan tombol setelah konfirmasi";
  } else if (realActive && state == UNCONFIRMED) {
    title = "Belum dikonfirmasi"; subtitle = "Pengingat diulang";
  } else if (confirmPending && state == THINKING) {
    title = "Konfirmasi menunggu"; subtitle = "Menunggu respons server";
  } else if (realConfirmed && state == CONFIRMED) {
    title = "Konfirmasi tercatat"; subtitle = "Tersimpan di website";
  } else if (confirmRejected && state == ERROR_STATE) {
    title = "Konfirmasi ditolak"; subtitle = "Periksa jadwal pada website";
  }
  centerText(title, 180, 2, TEXT);
  centerText(subtitle, 211, 1, TEXT);

  int led = (
    state == REMINDER ||
    state == UNCONFIRMED
  ) ? 1 : 0;

  digitalWrite(LED_PIN, led);
  ledStatus.store(led);

  stateStarted = millis();

  Serial.print("Status TFT: ");
  Serial.println(title);
}

// ==========================================
// 8. MENGIRIM DATA KE CLOUDFLARE
// ==========================================

void sendTelemetry() {

  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("WiFi belum terhubung");
    return;
  }

  // Memastikan waktu tersedia untuk HTTPS

  if (time(nullptr) < 1704067200) {
    Serial.println("Menunggu sinkronisasi waktu");
    return;
  }

  int pir = digitalRead(PIR_PIN) == HIGH ? 1 : 0;

  int button =
    digitalRead(BUTTON_PIN) == LOW ? 1 : 0;

  int led = ledStatus.load();

  int rssi = WiFi.RSSI();

  String payload = "{";

  payload += "\"device_id\":\"";
  payload += DEVICE_ID;
  payload += "\",";

  payload += "\"pir\":";
  payload += String(pir);
  payload += ",";

  payload += "\"button\":";
  payload += String(button);
  payload += ",";

  payload += "\"led\":";
  payload += String(led);
  payload += ",";

  payload += "\"rssi\":";
  payload += String(rssi);

  int speaker = monitorSpeaker.load();
  int mic = monitorMic.load();
  int stage = monitorStage.load();
  const char* stages[] = {"READY", "FIRST", "SECOND", "CONFIRMED"};

  payload += ",\"speaker_on\":";
  payload += speaker < 0 ? "null" : (speaker ? "1" : "0");
  payload += ",\"mic_ready\":";
  payload += mic < 0 ? "null" : (mic ? "1" : "0");
  payload += ",\"stage\":\"";
  payload += stages[stage];
  payload += "\"}";

  WiFiClientSecure client;

  // Verifikasi sertifikat server

  client.setCACert(ROOT_CA);

  HTTPClient http;

  http.setConnectTimeout(5000);
  http.setTimeout(5000);

  if (!http.begin(client, API_URL)) {

    Serial.println("Gagal membuka API");

    return;
  }

  http.addHeader(
    "Content-Type",
    "application/json"
  );

  http.addHeader(
    "Authorization",
    String("Bearer ") + DEVICE_TOKEN
  );

  int code = http.POST(payload);

  Serial.println();
  Serial.println("======================");
  Serial.println("PENGIRIMAN DATA TBREATHE");
  Serial.println(payload);

  Serial.print("HTTP Code: ");
  Serial.println(code);

  if (code == 200) {

    Serial.println("DATA BERHASIL DIKIRIM");
    Serial.println(http.getString());

  } else if (code > 0) {

    Serial.println("Server menolak request");
    Serial.println(http.getString());

  } else {

    Serial.println(
      HTTPClient::errorToString(code)
    );
  }

  http.end();

  Serial.println("======================");
}

// ==========================================
// SINKRONISASI JADWAL — NETWORK TASK SAJA
// ==========================================
bool validOccurrenceId(const String& value) {
  if (value.length() != 36) return false;
  for (int i=0;i<36;i++) {
    char c=value[i];
    if (i==8 || i==13 || i==18 || i==23) { if(c!='-') return false; }
    else if (!isxdigit((unsigned char)c)) return false;
  }
  return true;
}

bool parseSyncNumber(const String& value, uint32_t& out) {
  if (!value.length() || value.length()>10) return false;
  uint64_t n=0;
  for (unsigned i=0;i<value.length();i++) {
    char c=value[i]; if(c<'0'||c>'9') return false;
    n=n*10+(c-'0'); if(n>4294967295ULL) return false;
  }
  out=(uint32_t)n; return true;
}

bool parseSyncReply(String line, SyncReply& reply) {
  line.trim(); if(line.length()>320) return false;
  bool v2=line.startsWith("TB2|");
  int count=v2?11:10; // Kompatibel dengan Worker sebelumnya.
  String part[11]; int begin=0;
  for(int i=0;i<count;i++) {
    int end=line.indexOf('|',begin);
    if(i==count-1) { if(end>=0) return false; part[i]=line.substring(begin); }
    else { if(end<0) return false; part[i]=line.substring(begin,end); begin=end+1; }
  }
  if((part[0]!="TB1" && part[0]!="TB2") || (part[1]!="-" && part[1]!="OK" && part[1]!="REJECT")) return false;
  if(v2 && part[10]!="-") {
    if(part[10].length()!=64) return false;
    for(int i=0;i<64;i++) {
      char c=part[10][i];
      if(!((c>='0'&&c<='9')||(c>='a'&&c<='f'))) return false;
    }
    part[10].toCharArray(reply.receipt,sizeof(reply.receipt));
  }
  if(part[1]=="-") { if(part[2]!="-") return false; }
  else if(!validOccurrenceId(part[2])) return false;
  if(part[3]!="-" && !validOccurrenceId(part[3])) return false;
  uint32_t n[6];
  for(int i=0;i<6;i++) if(!parseSyncNumber(part[i+4],n[i])) return false;
  if(n[3]>1 || n[4]>100) return false;
  if(part[3]!="-" && (n[0]<1704067200UL || n[1]<=n[0] || n[2]<60 || n[2]>86400)) return false;
  part[1].toCharArray(reply.ack,sizeof(reply.ack));
  if(part[2]!="-") part[2].toCharArray(reply.ackId,sizeof(reply.ackId));
  if(part[3]!="-") part[3].toCharArray(reply.activeId,sizeof(reply.activeId));
  reply.due=n[0]; reply.expiry=n[1]; reply.repeat=n[2];
  reply.sound=n[3]; reply.volume=n[4]; reply.next=n[5];
  reply.receivedAt=millis();
  return true;
}

void syncScheduleFromServer() {
  if (!syncReplies || !confirmationRequests || time(nullptr)<1704067200) return;
  ConfirmationRequest pending = {};
  bool hasPending=xQueuePeek(confirmationRequests,&pending,0)==pdTRUE;
  String payload=String("{\"device_id\":\"")+DEVICE_ID+"\",\"protocol\":2";
  if(hasPending) payload+=String(",\"confirm_id\":\"")+pending.id+"\"";
  ScheduleReceipt receipt={};
  if(scheduleReceipts && xQueuePeek(scheduleReceipts,&receipt,0)==pdTRUE && receipt.token[0]) {
    payload+=String(",\"receipt\":\"")+receipt.token+"\"";
  }
  payload+="}";
  WiFiClientSecure client; client.setCACert(ROOT_CA);
  HTTPClient http; http.setConnectTimeout(5000); http.setTimeout(5000);
  if(!http.begin(client,SYNC_URL)) { Serial.println("SYNC: gagal membuka API"); return; }
  http.addHeader("Content-Type","application/json");
  http.addHeader("Authorization",String("Bearer ")+DEVICE_TOKEN);
  int code=http.POST(payload);
  if(code==200) {
    SyncReply reply={};
    if(parseSyncReply(http.getString(),reply)) {
      xQueueOverwrite(syncReplies,&reply);
      Serial.println("SYNC JADWAL: HTTP 200");
    } else Serial.println("SYNC: format respons tidak valid");
  } else Serial.printf("SYNC JADWAL: HTTP %d\n",code);
  http.end();
}

// ==========================================
// 9. WIFI DAN PENGIRIMAN BERKALA
// ==========================================

void networkTask(void* parameter) {

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(ssid, password);

  bool wasConnected = false;

  while (true) {

    if (WiFi.status() == WL_CONNECTED) {

      if (!wasConnected) {

        Serial.println("TBREATHE ONLINE");

        Serial.print("IP Address: ");
        Serial.println(WiFi.localIP());

        configTime(
          0, 0,
          "pool.ntp.org",
          "time.google.com"
        );

        wasConnected = true;
      }

      syncScheduleFromServer();
      sendTelemetry();

    } else {

      wasConnected = false;

      Serial.println("Menghubungkan WiFi...");
      WiFi.reconnect();
    }

    vTaskDelay(pdMS_TO_TICKS(10000));
  }
}

// ==========================================
// 10. MODE NORMAL DAN DEMO PENGINGAT LOKAL
// ==========================================

void showIdleState() {
  ScreenState target = WiFi.status() == WL_CONNECTED ? READY : NO_WIFI;
  if (currentState != target) showState(target);
}

// ==========================================
// PENGINGAT OTOMATIS — LOOP SAJA
// ==========================================
void printNextSchedule(uint32_t epoch) {
  if (!epoch) { Serial.println("JADWAL: tidak ada pengingat aktif hingga besok"); return; }
  time_t wib=(time_t)epoch+7*3600;
  struct tm localTime={}; gmtime_r(&wib,&localTime);
  char formatted[32]; strftime(formatted,sizeof(formatted),"%Y-%m-%d %H:%M",&localTime);
  Serial.printf("JADWAL BERIKUTNYA: %s WIB\n",formatted);
}

void playScheduledReminder(bool repeat) {
  audioCommand("stop"); // hentikan mode mic/clap; tidak mengaktifkan rekaman atau AI.
  if (latestSync.sound && latestSync.volume>0) {
    audioAmplitude=max(200,min(6750,(int)latestSync.volume*6750/100));
    playReminderVoice(repeat);
  } else Serial.println("Suara pengingat dinonaktifkan di pengaturan website.");
}

void queueScheduleConfirmation() {
  if (!realActive || confirmPending || !confirmationRequests) return;
  ConfirmationRequest req={}; strlcpy(req.id,currentOccurrence,sizeof(req.id));
  strlcpy(pendingOccurrence,req.id,sizeof(pendingOccurrence));
  confirmPending=true; realActive=false;
  xQueueOverwrite(confirmationRequests,&req);
  audioCommand("stop"); showState(THINKING);
  Serial.println("TOMBOL: konfirmasi dikirim pada sinkronisasi berikutnya.");
}

bool serviceSchedule() {
  SyncReply received={};
  if(syncReplies && xQueueReceive(syncReplies,&received,0)==pdTRUE) {
    bool nextChanged=!haveSync || latestSync.next!=received.next || strcmp(latestSync.activeId,received.activeId)!=0;
    latestSync=received; haveSync=true;
    // ACK hanya sesudah loop menerima respons yang sudah divalidasi.
    if(scheduleReceipts) {
      ScheduleReceipt receipt={};
      strlcpy(receipt.token,received.receipt,sizeof(receipt.token));
      xQueueOverwrite(scheduleReceipts,&receipt);
      if(receipt.token[0]) Serial.println("SYNC: jadwal diterima, ACK pada permintaan berikutnya");
    }
    if(nextChanged && !received.activeId[0]) printNextSchedule(received.next);
    if(confirmPending && !strcmp(pendingOccurrence,received.ackId) && strcmp(received.ack,"-")!=0) {
      confirmPending=false; xQueueReset(confirmationRequests);
      if(!strcmp(received.ack,"OK")) {
        realConfirmed=true; confirmationDisplayAt=millis();
        showState(CONFIRMED); Serial.println("KONFIRMASI: tersimpan di server");
      } else {
        confirmRejected=true; confirmationDisplayAt=millis();
        strlcpy(rejectedOccurrence,pendingOccurrence,sizeof(rejectedOccurrence));
        showState(ERROR_STATE); Serial.println("KONFIRMASI: ditolak server; cek website");
      }
      pendingOccurrence[0]=0;
    }
  }
  if(confirmPending) return true; // jangan tampilkan sukses sebelum ACK server.
  if(realConfirmed || confirmRejected) {
    if(millis()-confirmationDisplayAt<5000) return true;
    realConfirmed=confirmRejected=false;
  }
  bool fresh=haveSync && millis()-latestSync.receivedAt<45000UL;
  time_t now=time(nullptr);
  bool active=fresh && latestSync.activeId[0] && now>=(time_t)latestSync.due && now<(time_t)latestSync.expiry;
  if(rejectedOccurrence[0] && strcmp(rejectedOccurrence,latestSync.activeId)!=0) rejectedOccurrence[0]=0;
  if(active && rejectedOccurrence[0] && !strcmp(rejectedOccurrence,latestSync.activeId)) active=false;
  if(!active) {
    if(realActive) { realActive=false; currentOccurrence[0]=0; audioCommand("stop"); showIdleState(); }
    if(!fresh && !demoActive && !demoConfirmed) {
      if(WiFi.status()==WL_CONNECTED && currentState!=ERROR_STATE) showState(ERROR_STATE);
      else if(WiFi.status()!=WL_CONNECTED && currentState!=NO_WIFI) showState(NO_WIFI);
      return true;
    }
    return false;
  }
  if(!realActive || strcmp(currentOccurrence,latestSync.activeId)!=0) {
    demoActive=demoConfirmed=false;
    realActive=true; strlcpy(currentOccurrence,latestSync.activeId,sizeof(currentOccurrence));
    nextRepeatAt=(uint32_t)now+latestSync.repeat;
    showState(REMINDER); playScheduledReminder(false);
    Serial.println("PENGINGAT OTOMATIS: jadwal dari website tiba");
  } else if((uint32_t)now>=nextRepeatAt) {
    nextRepeatAt=(uint32_t)now+latestSync.repeat;
    showState(UNCONFIRMED); playScheduledReminder(true);
    Serial.println("PENGINGAT OTOMATIS: diulang");
  }
  // Pengaturan bisu yang berubah saat nada berlangsung tetap dihormati.
  if((!latestSync.sound || latestSync.volume==0) && audioIsPlaying()) audioCommand("stop");
  return true;
}

void startReminderDemo() {
  // Ini BUKAN jadwal obat sungguhan dan tidak membuat konfirmasi di server.
  audioCommand("stop");
  demoActive = true;
  demoConfirmed = false;
  demoStarted = millis();
  demoLastReminder = demoStarted;
  demoRepeatCount = 0;
  showState(REMINDER);
  playReminderVoice(false);
  Serial.println("DEMO LOKAL: pengingat dimulai; tekan tombol untuk konfirmasi tes.");
}

void cancelReminderDemo() {
  demoActive = false;
  demoConfirmed = false;
  audioCommand("stop");
  showIdleState();
  Serial.println("Kembali ke mode normal.");
}

void serviceDeviceState() {
  if (serviceSchedule()) return;
  unsigned long now = millis();
  if (demoConfirmed) {
    if (now - stateStarted >= 5000) {
      demoConfirmed = false;
      showIdleState();
    }
    return;
  }
  if (!demoActive) {
    showIdleState();
    return;
  }
  if (currentState == REMINDER && now - demoStarted >= DEMO_GRACE_MS) {
    showState(UNCONFIRMED);
    Serial.println("DEMO LOKAL: belum ada konfirmasi. Tidak ada notifikasi keluarga dikirim.");
  }
  if (demoRepeatCount < DEMO_MAX_REPEATS && now - demoLastReminder >= DEMO_REPEAT_MS) {
    demoLastReminder = now;
    demoRepeatCount++;
    playReminderVoice(true);
    Serial.println("DEMO LOKAL: suara pengingat diulang.");
  }
}

// ==========================================
// 11. PUSH BUTTON
// ==========================================

void checkButton() {

  static int previous = HIGH;
  static int stable = HIGH;

  static unsigned long changedAt = 0;

  int button = digitalRead(BUTTON_PIN);

  if (button != previous) {

    previous = button;
    changedAt = millis();
  }

  if (
    millis() - changedAt >= 35 &&
    button != stable
  ) {

    stable = button;

    if (stable == LOW) {

      Serial.println("TOMBOL DITEKAN");

      if (realActive) {
        queueScheduleConfirmation();
      } else if (demoActive && (currentState == REMINDER || currentState == UNCONFIRMED)) {
        demoActive = false;
        demoConfirmed = true;
        audioCommand("stop");
        showState(CONFIRMED);
        playAudioTone(800, 180);
        Serial.println("DEMO LOKAL: tombol dikonfirmasi. Bukan catatan minum obat di server.");
      }
    }
  }
}

// ==========================================
// 12. SENSOR PIR
// ==========================================

void checkPIR() {

  static int previous = -1;

  int pir = digitalRead(PIR_PIN);

  if (pir != previous) {

    previous = pir;

    Serial.print("PIR: ");
    Serial.println(pir);
  }

  if (
    pir == HIGH &&
    currentState == SLEEPING
  ) {

    showState(READY);
  }
}

// ==========================================
// 13. SERIAL MONITOR
// ==========================================

void checkSerial() {

  if (!Serial.available()) return;

  String command =
    Serial.readStringUntil('\n');

  command.trim();

  if (realActive || confirmPending || realConfirmed || confirmRejected) {
    if(command.length()) Serial.println("Pengingat jadwal aktif; perintah tes dinonaktifkan sementara.");
    return;
  }
  if (audioCommand(command)) {
    return;
}

  if (command == "demo") {
    startReminderDemo();
    return;
  }
  if (command == "ready" || command == "auto") {
    cancelReminderDemo();
    return;
  }
  if (command.length()) {
    Serial.println("Perintah: demo, ready, spk, mic, clap, stop, +, -");
  }
}

// ==========================================
// 14. SETUP
// ==========================================

void setup() {

  Serial.begin(115200);
  Serial.setTimeout(50);

  pinMode(PIR_PIN, INPUT);

  pinMode(
    BUTTON_PIN,
    INPUT_PULLUP
  );

  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LOW);

  SPI.begin(
    TFT_SCL,
    -1,
    TFT_SDA,
    -1
  );

  tft.init(
    240,
    240,
    SPI_MODE3
  );

  tft.setRotation(0);

  tft.fillScreen(BG);

  centerText(
    "TBreathe", 65, 3, TEXT
  );

  centerText(
    "Menyiapkan perangkat...",
    110, 1, TEXT
  );

  delay(1500);

  showState(NO_WIFI);
  initAudioTest();
  monitorSpeaker.store(speakerReady ? 0 : -1);
  monitorMic.store(micReady ? 1 : 0);

  Serial.println("TBREATHE - SINKRONISASI JADWAL ONLINE (TB2 ACK)");
  Serial.println("Mode normal: status jaringan nyata, tanpa ekspresi simulasi otomatis.");
  Serial.println("demo: pengingat lokal; ready: keluar dari demo.");
  Serial.println("Jadwal web dan konfirmasi tombol otomatis; AI, RTC, dan notifikasi offline belum aktif.");
  syncReplies=xQueueCreate(1,sizeof(SyncReply));
  confirmationRequests=xQueueCreate(1,sizeof(ConfirmationRequest));
  scheduleReceipts=xQueueCreate(1,sizeof(ScheduleReceipt));
  if(!syncReplies || !confirmationRequests || !scheduleReceipts) Serial.println("ERROR: antrean sinkronisasi tidak tersedia");

  // Koneksi jaringan diproses terpisah
  // agar TFT dan tombol tetap responsif.

  if (xTaskCreate(
    networkTask,
    "TBreatheNetwork",
    12288,
    NULL,
    1,
    NULL
  ) != pdPASS) {

    Serial.println(
      "Gagal memulai tugas jaringan"
    );
  }
}

// ==========================================
// 15. LOOP
// ==========================================

// Status lokal: bukan verifikasi suara atau konsumsi obat.
void updateMonitoringSnapshot() {
  monitorSpeaker.store(speakerReady ? (audioIsPlaying() ? 1 : 0) : -1);
  monitorMic.store(micReady ? 1 : 0);
  int stage = 0;
  if (realConfirmed || demoConfirmed) stage = 3;
  else if (realActive) stage = currentState == UNCONFIRMED ? 2 : 1;
  else if (demoActive) stage = (demoRepeatCount > 0 || currentState == UNCONFIRMED) ? 2 : 1;
  monitorStage.store(stage);
}

void loop() {

  serviceDeviceState();

  checkButton();

  checkPIR();

  checkSerial();

  updateMonitoringSnapshot();
  testMicrophone();
  updateMonitoringSnapshot();

  delay(1);
}

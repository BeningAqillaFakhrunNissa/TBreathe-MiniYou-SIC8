#pragma once
#include <Arduino.h>
#include <driver/i2s_std.h>
#include <math.h>
#include "ReminderAudio.h"

// Konfigurasi T5 yang berhasil
#define AMP_BCLK 14
#define AMP_LRC  13
#define AMP_DIN  17
#define MIC_SCK 32
#define MIC_WS  19
#define MIC_SD  33

const int AUDIO_RATE = 16000;
const int AUDIO_FRAMES = 256;
const int AUDIO_VOLUME = 3000;
i2s_chan_handle_t audioRx = NULL, audioTx = NULL;
bool speakerReady = false, micReady = false;
bool micTesting = false, clapTesting = false;
static int32_t micBuffer[AUDIO_FRAMES * 2];
static int32_t speakerBuffer[AUDIO_FRAMES * 2];
float audioPhase = 0, audioPeak = 0;
float audioBaseline = 0, audioThreshold = 0.03f;
unsigned long audioCalStarted = 0, audioLastPrint = 0;
unsigned long audioCooldownUntil = 0;
bool audioCalibrating = false;
int audioCalCount = 0, audioAmplitude = AUDIO_VOLUME;
int audioFrequencies[5], audioDurations[5];
int audioToneCount = 0, audioToneIndex = 0, audioToneFrame = 0;

static const int16_t* voiceSamples = nullptr;
static size_t voiceCount = 0, voicePosition = 0;
bool audioIsPlaying() {
  return voicePosition < voiceCount || audioToneIndex < audioToneCount;
}
void stopReminderVoice() { voiceSamples = nullptr; voiceCount = voicePosition = 0; }
void playReminderVoice(bool repeat) {
  if (!speakerReady) { Serial.println("Speaker belum siap"); return; }
  micTesting = clapTesting = audioCalibrating = false;
  audioToneCount = audioToneIndex = 0;
  voiceSamples = repeat ? reminder_ulang : reminder_pertama;
  voiceCount = repeat ? sizeof(reminder_ulang)/sizeof(int16_t) : sizeof(reminder_pertama)/sizeof(int16_t);
  voicePosition = 0;
  Serial.println(repeat ? "AUDIO: pengingat ulang" : "AUDIO: pengingat pertama");
}

bool audioCheck(esp_err_t error, const char* name) {
  if (error == ESP_OK) return true;
  Serial.printf("%s: %s\n", name, esp_err_to_name(error));
  return false;
}

bool initMicrophone() {
  i2s_chan_config_t channel = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);
  if (!audioCheck(i2s_new_channel(&channel, NULL, &audioRx), "MIC channel")) return false;
  i2s_std_config_t config = {};
  config.clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(AUDIO_RATE);
  config.slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_STEREO);
  config.gpio_cfg.mclk = I2S_GPIO_UNUSED;
  config.gpio_cfg.bclk = (gpio_num_t)MIC_SCK;
  config.gpio_cfg.ws = (gpio_num_t)MIC_WS;
  config.gpio_cfg.dout = I2S_GPIO_UNUSED;
  config.gpio_cfg.din = (gpio_num_t)MIC_SD;
  if (!audioCheck(i2s_channel_init_std_mode(audioRx, &config), "MIC config")) return false;
  return audioCheck(i2s_channel_enable(audioRx), "MIC enable");
}

bool initSpeaker() {
  i2s_chan_config_t channel = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_1, I2S_ROLE_MASTER);
  if (!audioCheck(i2s_new_channel(&channel, &audioTx, NULL), "SPK channel")) return false;
  i2s_std_config_t config = {};
  config.clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(AUDIO_RATE);
  config.slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_STEREO);
  config.slot_cfg.slot_mask = I2S_STD_SLOT_BOTH;
  config.gpio_cfg.mclk = I2S_GPIO_UNUSED;
  config.gpio_cfg.bclk = (gpio_num_t)AMP_BCLK;
  config.gpio_cfg.ws = (gpio_num_t)AMP_LRC;
  config.gpio_cfg.dout = (gpio_num_t)AMP_DIN;
  config.gpio_cfg.din = I2S_GPIO_UNUSED;
  if (!audioCheck(i2s_channel_init_std_mode(audioTx, &config), "SPK config")) return false;
  return audioCheck(i2s_channel_enable(audioTx), "SPK enable");
}

void initAudioTest() {
  Serial.println("\n=== AUDIO TBREATHE - SPK 32 BIT + VOICE ===");
  speakerReady = initSpeaker();
  micReady = initMicrophone();
  Serial.printf("Speaker I2S: %s\n", speakerReady ? "SIAP" : "GAGAL");
  Serial.printf("Microphone I2S: %s\n", micReady ? "SIAP" : "GAGAL");
  Serial.println("voice1: Pengingat pertama\nvoice2: Pengingat ulang\nspk: Tes speaker\nmic: Tes microphone\nclap: Tes tepuk tangan\nstop: Hentikan audio\n+: Naikkan volume\n-: Turunkan volume");
}

void playAudioTone(int frequency, int duration) {
  if (!speakerReady || duration <= 0) return;
  stopReminderVoice();
  audioFrequencies[0] = frequency;
  audioDurations[0] = duration;
  audioToneCount = 1;
  audioToneIndex = audioToneFrame = 0;
  audioPhase = 0;
}

void testSpeaker() {
  if (!speakerReady) { Serial.println("Speaker belum siap"); return; }
  stopReminderVoice();
  Serial.println("=== TES SPEAKER ===");
  const int freq[] = {500, 0, 800, 0, 1000};
  const int dur[] = {400, 150, 400, 150, 400};
  for (int i = 0; i < 5; i++) {
    audioFrequencies[i] = freq[i]; audioDurations[i] = dur[i];
  }
  audioToneCount = 5;
  audioToneIndex = audioToneFrame = 0;
  audioPhase = 0;
}

void serviceAudioSpeaker() {
  if (!speakerReady) return;
  for (int i = 0; i < AUDIO_FRAMES; i++) {
    int16_t sample = 0;
    if (voicePosition < voiceCount) {
      // Pertahankan batas amplitudo yang sudah diuji pada perangkat.
      sample = (int16_t)(((int32_t)voiceSamples[voicePosition++] * audioAmplitude) / 32768);
      if (voicePosition == voiceCount) {
        audioCooldownUntil = millis() + 700;
        Serial.println("AUDIO: suara selesai");
      }
    } else if (audioToneIndex < audioToneCount) {
      int frequency = audioFrequencies[audioToneIndex];
      int totalFrames = AUDIO_RATE * audioDurations[audioToneIndex] / 1000;
      if (frequency > 0) {
        float envelope = fminf(1.0f, audioToneFrame / 160.0f);
        envelope = fminf(envelope, (totalFrames - audioToneFrame) / 160.0f);
        sample = (int16_t)(sinf(audioPhase) * audioAmplitude * envelope);
        audioPhase += 2.0f * PI * frequency / AUDIO_RATE;
        if (audioPhase >= 2.0f * PI) audioPhase -= 2.0f * PI;
      }
      if (++audioToneFrame >= totalFrames) {
        audioToneIndex++;
        audioToneFrame = 0;
        audioPhase = 0;
        if (audioToneIndex >= audioToneCount) {
          audioCooldownUntil = millis() + 700;
          Serial.println("Nada selesai");
        }
      }
    }
    speakerBuffer[i * 2] = speakerBuffer[i * 2 + 1] = (int32_t)sample * 65536;
  }
  size_t written = 0;
  esp_err_t result = i2s_channel_write(audioTx, speakerBuffer, sizeof(speakerBuffer), &written, 30);
  if (result != ESP_OK || written != sizeof(speakerBuffer)) {
    static unsigned long lastError = 0;
    if (millis() - lastError >= 1000) {
      lastError = millis();
      Serial.printf("SPK write: %s (%u/%u bytes)\n", esp_err_to_name(result), (unsigned)written, (unsigned)sizeof(speakerBuffer));
    }
  }
}

bool readAudioMicrophone() {
  if (!micReady) return false;
  size_t received = 0;
  esp_err_t result = i2s_channel_read(audioRx, micBuffer, sizeof(micBuffer), &received, 30);
  int frames = received / 8;
  if (result != ESP_OK || frames == 0) {
    if ((micTesting || clapTesting) && millis() - audioLastPrint >= 300) {
      audioLastPrint = millis();
      Serial.printf("MIC read: %s (%u bytes)\n", esp_err_to_name(result), (unsigned)received);
    }
    return false;
  }
  audioPeak = 0;
  int nonzero = 0;
  for (int i = 0; i < frames; i++) {
    int32_t raw = micBuffer[i * 2] >> 8;
    if (raw != 0) nonzero++;
    audioPeak = fmaxf(audioPeak, fabsf((float)raw) / 8388608.0f);
  }
  if (micTesting && millis() - audioLastPrint >= 300) {
    audioLastPrint = millis();
    Serial.printf("MIC | Peak: %.4f | Nonzero: %d/%d | ", audioPeak, nonzero, frames);
    int bars = min(40, (int)(audioPeak * 100));
    for (int i = 0; i < bars; i++) Serial.print('#');
    Serial.println();
  }
  return true;
}

void serviceClapDetection() {
  if (!clapTesting) return;
  unsigned long now = millis();
  if (audioCalibrating) {
    unsigned long elapsed = now - audioCalStarted;
    if (elapsed < 1000) return;
    if (elapsed < 2000) { audioBaseline += audioPeak; audioCalCount++; return; }
    audioCalibrating = false;
    if (!audioCalCount) { Serial.println("Kalibrasi gagal. Ketik clap untuk ulangi."); clapTesting = false; return; }
    audioBaseline /= audioCalCount;
    audioThreshold = fmaxf(audioBaseline * 4.0f, 0.03f);
    if (audioThreshold >= 1.0f) {
      Serial.println("Baseline terlalu tinggi. Ketik clap untuk ulangi.");
      clapTesting = false;
      return;
    }
    Serial.printf("Baseline=%.4f | Ambang=%.4f -> SIAP\n", audioBaseline, audioThreshold);
    return;
  }
  if (audioIsPlaying() || (int32_t)(now - audioCooldownUntil) < 0) return;
  if (audioPeak > audioThreshold) {
    Serial.printf("TERDETEKSI peak=%.4f -> BIP\n", audioPeak);
    playAudioTone(1000, 150);
    audioCooldownUntil = now + 850;
  }
}

// Dipanggil dari loop() firmware utama.
void testMicrophone() {
  if (readAudioMicrophone()) serviceClapDetection();
  serviceAudioSpeaker();
}

bool audioCommand(String command) {
  if (command == "voice1" || command == "voice2") {
    playReminderVoice(command == "voice2");
    return true;
  }
  if (command == "spk") {
    micTesting = clapTesting = audioCalibrating = false;
    testSpeaker();
    return true;
  }
  if (command == "mic") {
    if (!micReady) { Serial.println("Microphone belum siap"); return true; }
    clapTesting = audioCalibrating = false;
    micTesting = true;
    Serial.println("Tes microphone aktif. Silakan berbicara.");
    return true;
  }
  if (command == "clap") {
    if (!micReady || !speakerReady) { Serial.println("Audio belum siap"); return true; }
    micTesting = false;
    clapTesting = audioCalibrating = true;
    stopReminderVoice();
    audioToneCount = audioToneIndex = 0;
    audioCalStarted = millis();
    audioBaseline = 0;
    audioCalCount = 0;
    Serial.println("=== TES GABUNGAN AUDIO ===\nDiam selama 2 detik.");
    return true;
  }
  if (command == "stop") {
    micTesting = clapTesting = audioCalibrating = false;
    stopReminderVoice();
    audioToneCount = audioToneIndex = 0;
    Serial.println("Tes audio berhenti.");
    return true;
  }
  if (command == "+" || command == "-") {
    audioAmplitude = command == "+" ? min(6750, audioAmplitude * 3 / 2) : max(200, audioAmplitude * 2 / 3);
    Serial.printf("Volume: %d\n", audioAmplitude);
    return true;
  }
  return false;
}

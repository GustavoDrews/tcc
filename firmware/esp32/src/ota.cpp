#include "ota.h"

#include "config.h"
#include "ota_version.h"
#include <Preferences.h>
#include <Update.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <mbedtls/sha256.h>
#include <esp_ota_ops.h>
#include <esp_image_format.h>
#include <esp_partition.h>
#include <time.h>

// Hook do core Arduino: mantém uma imagem nova em PENDING_VERIFY até o próprio firmware confirmá-la (ver main.cpp).
extern "C" bool verifyRollbackLater() {
    return true;
}

namespace {
constexpr uint32_t ioTimeoutMs = 15000;
Preferences preferences;
bool stateReady = false;
// Lido uma vez no boot: o estado da imagem só muda por confirmRunningFirmware ou por um reinício.
bool pendingVerification = false;
constexpr char securityFloorKey[] = "secFloor";
constexpr char reportIntervalKey[] = "reportIntv";
constexpr char attemptKey[] = "attempt";
constexpr char failedKey[] = "failed";
constexpr char retryVersionKey[] = "retryVer";
constexpr char retryCountKey[] = "retryCnt";
constexpr char retryAtKey[] = "retryAt";

bool openConnection(WiFiClientSecure &client) {
    client.setCACert(OTA_CA_CERT);
    client.setTimeout(Config::otaTimeoutMs / 1000);
    // Mesmo sombreamento de transport.cpp: o timeout de leitura do Stream precisa ser definido à parte.
    static_cast<Stream &>(client).setTimeout(Config::otaTimeoutMs);
    IPAddress address;
    const bool connected = address.fromString(OTA_HOST)
        ? client.connect(address, Config::otaPort, OTA_TLS_SERVER_NAME, OTA_CA_CERT, nullptr, nullptr)
        : client.connect(OTA_HOST, Config::otaPort);
    if (!connected) {
        char tlsError[96] = {};
        client.lastError(tlsError, sizeof(tlsError));
        Serial.printf("[OTA] TLS connection or certificate verification failed: %s\n", tlsError);
        return false;
    }
    Serial.println("[OTA] Server certificate verified");
    return true;
}

// Envia o GET e consome os cabeçalhos; retorna o status HTTP ou -1. contentLength é -1 quando ausente.
int sendGet(WiFiClientSecure &client, const char *path, int32_t &contentLength) {
    client.print("GET ");
    client.print(path);
    client.print(" HTTP/1.1\r\nHost: ");
    client.print(OTA_TLS_SERVER_NAME);
    client.print("\r\nConnection: close\r\n\r\n");

    const String statusLine = client.readStringUntil('\n');
    const int separator = statusLine.indexOf(' ');
    if (separator < 0) return -1;
    const int status = statusLine.substring(separator + 1).toInt();
    contentLength = -1;
    while (client.connected() || client.available()) {
        String header = client.readStringUntil('\n');
        header.trim();
        if (header.isEmpty()) break;
        if (header.startsWith("Content-Length:") || header.startsWith("content-length:")) {
            contentLength = header.substring(15).toInt();
        }
    }
    return status > 0 ? status : -1;
}

String toHex(const uint8_t *bytes, size_t length) {
    static const char digits[] = "0123456789abcdef";
    String out;
    for (size_t i = 0; i < length; ++i) {
        out += digits[bytes[i] >> 4];
        out += digits[bytes[i] & 0x0f];
    }
    return out;
}

bool downloadAndInstall(uint32_t version, const char *path, const String &expectedSha256) {
    WiFiClientSecure client;
    if (!openConnection(client)) return false;
    int32_t contentLength = -1;
    const int status = sendGet(client, path, contentLength);
    if (status != 200 || contentLength <= 0) {
        Serial.printf("[OTA] Download failed: HTTP %d\n", status);
        client.stop();
        return false;
    }
    const uint32_t expectedSize = static_cast<uint32_t>(contentLength);
    // Update.begin rejeita uma imagem maior que a partição OTA.
    if (!Update.begin(expectedSize)) {
        Serial.printf("[OTA] Update.begin failed: %s\n", Update.errorString());
        client.stop();
        return false;
    }

    mbedtls_sha256_context hash;
    mbedtls_sha256_init(&hash);
    mbedtls_sha256_starts(&hash, 0);
    uint8_t buffer[1024];
    uint32_t received = 0;
    uint32_t lastData = millis();
    bool failed = false;
    while (received < expectedSize) {
        const int available = client.available();
        if (available <= 0) {
            if (!client.connected() || millis() - lastData > ioTimeoutMs) break;
            delay(1);
            continue;
        }
        const size_t want = min(static_cast<size_t>(available), min(sizeof(buffer), static_cast<size_t>(expectedSize - received)));
        const int read = client.read(buffer, want);
        if (read <= 0) continue;
        lastData = millis();
        mbedtls_sha256_update(&hash, buffer, read);
        if (Update.write(buffer, read) != static_cast<size_t>(read)) {
            Serial.printf("[OTA] Flash write failed: %s\n", Update.errorString());
            failed = true;
            break;
        }
        received += read;
    }
    client.stop();

    uint8_t digest[32];
    mbedtls_sha256_finish(&hash, digest);
    mbedtls_sha256_free(&hash);

    if (failed || received != expectedSize) {
        if (!failed) Serial.printf("[OTA] Download incomplete: %u/%u bytes\n", received, expectedSize);
        Update.abort();
        return false;
    }
    if (!toHex(digest, sizeof(digest)).equalsIgnoreCase(expectedSha256)) {
        Serial.println("[OTA] SHA-256 mismatch with the on-chain firmware hash; update aborted");
        Update.abort();
        // O hash on-chain de uma versão nunca muda: tentar de novo regravaria a partição OTA a cada consulta.
        if (stateReady) preferences.putULong(failedKey, version);
        Serial.printf("[OTA] Version %u will not be retried; publish the correct binary under a new version\n", version);
        return false;
    }
    Serial.println("[OTA] SHA-256 matches the on-chain firmware hash");
    if (!Update.end(true)) {
        Serial.printf("[OTA] Update.end failed: %s\n", Update.errorString());
        return false;
    }
    return true;
}

// image_len cobre cabeçalho, segmentos, checksum e o SHA-256 anexado pelo esptool: exatamente o firmware.bin.
bool computeRunningImageSha256(String &hex) {
    const esp_partition_t *running = esp_ota_get_running_partition();
    if (running == nullptr) return false;
    const esp_partition_pos_t position = {running->address, running->size};
    esp_image_metadata_t metadata = {};
    if (esp_image_get_metadata(&position, &metadata) != ESP_OK || metadata.image_len == 0 || metadata.image_len > running->size) {
        return false;
    }
    mbedtls_sha256_context hash;
    mbedtls_sha256_init(&hash);
    mbedtls_sha256_starts(&hash, 0);
    uint8_t buffer[1024];
    bool ok = true;
    for (uint32_t offset = 0; offset < metadata.image_len; offset += sizeof(buffer)) {
        const size_t length = min(static_cast<size_t>(metadata.image_len - offset), sizeof(buffer));
        if (esp_partition_read(running, offset, buffer, length) != ESP_OK) {
            ok = false;
            break;
        }
        mbedtls_sha256_update(&hash, buffer, length);
    }
    uint8_t digest[32];
    mbedtls_sha256_finish(&hash, digest);
    mbedtls_sha256_free(&hash);
    if (ok) hex = toHex(digest, sizeof(digest));
    return ok;
}

bool runningImagePendingVerify() {
    esp_ota_img_states_t state;
    return esp_ota_get_state_partition(esp_ota_get_running_partition(), &state) == ESP_OK
        && state == ESP_OTA_IMG_PENDING_VERIFY;
}

// Falha transitória (rede, servidor, gravação): conta as falhas seguidas da mesma versão e agenda a próxima tentativa.
void recordTransientFailure(uint32_t version) {
    if (!stateReady) return;
    const uint32_t previous = preferences.getULong(retryVersionKey, 0) == version ? preferences.getULong(retryCountKey, 0) : 0;
    const uint32_t failures = previous + 1;
    const uint32_t delaySeconds = otaRetryDelaySeconds(failures);
    preferences.putULong(retryVersionKey, version);
    preferences.putULong(retryCountKey, failures);
    preferences.putULong(retryAtKey, static_cast<uint32_t>(time(nullptr)) + delaySeconds);
    Serial.printf("[OTA] Failure %u in a row for version %u; next attempt in %u s\n", failures, version, delaySeconds);
}

void clearTransientFailures() {
    if (!stateReady) return;
    preferences.remove(retryVersionKey);
    preferences.remove(retryCountKey);
    preferences.remove(retryAtKey);
}

void raiseSecurityFloor() {
    if (!stateReady) return;
    const uint32_t floor = preferences.getULong(securityFloorKey, 0);
    if (Config::firmwareSecurityVersion <= floor) return;
    preferences.putULong(securityFloorKey, Config::firmwareSecurityVersion);
    Serial.printf("[OTA] Anti-rollback floor raised to securityVersion %u\n", Config::firmwareSecurityVersion);
}
}

bool beginOtaState(uint32_t runningVersion) {
    pendingVerification = runningImagePendingVerify();
    stateReady = preferences.begin("ota", false);
    if (!stateReady) return false;
    if (pendingVerification) {
        Serial.println("[OTA] New firmware pending verification; rollback armed until the Oracle is reached");
        return true;
    }
    raiseSecurityFloor();
    const uint32_t attempted = preferences.getULong(attemptKey, 0);
    if (attempted != 0 && attempted != runningVersion) {
        preferences.putULong(failedKey, attempted);
        Serial.printf("[OTA] Version %u was rolled back; it will not be retried (publish a fix under a new version)\n", attempted);
    }
    if (attempted != 0) preferences.remove(attemptKey);
    return true;
}

uint32_t failedFirmwareVersion() {
    return stateReady ? preferences.getULong(failedKey, 0) : 0;
}

uint32_t otaSecurityFloor() {
    const uint32_t stored = stateReady ? preferences.getULong(securityFloorKey, 0) : 0;
    return max(stored, Config::firmwareSecurityVersion);
}

uint32_t storedReportIntervalSeconds() {
    return stateReady ? preferences.getULong(reportIntervalKey, 0) : 0;
}

bool storeReportIntervalSeconds(uint32_t seconds) {
    return stateReady && preferences.putULong(reportIntervalKey, seconds) == sizeof(uint32_t);
}

bool firmwarePendingVerification() {
    return pendingVerification;
}

void confirmRunningFirmware() {
    if (esp_ota_mark_app_valid_cancel_rollback() != ESP_OK) {
        Serial.println("[OTA] Unable to mark firmware valid");
        return;
    }
    pendingVerification = false;
    Serial.println("[OTA] Firmware verified; rollback cancelled");
    raiseSecurityFloor();
    if (stateReady) preferences.remove(attemptKey);
}

void rollbackRunningFirmware() {
    Serial.println("[OTA] Firmware not verified in time; rolling back to the previous image");
    Serial.flush();
    esp_ota_mark_app_invalid_rollback_and_reboot();
    // Só chega aqui quando não há imagem válida anterior para onde voltar: mantém esta em vez de tentar para sempre.
    Serial.println("[OTA] Rollback unavailable; keeping current firmware");
    esp_ota_mark_app_valid_cancel_rollback();
    pendingVerification = false;
}

bool firmwareRetryDue(uint32_t version) {
    if (!stateReady) return true;
    return otaRetryDue(version, preferences.getULong(retryVersionKey, 0), preferences.getULong(retryAtKey, 0),
                       static_cast<uint32_t>(time(nullptr)));
}

bool installFirmware(uint32_t version, const char *expectedSha256Hex) {
    const String sha256 = expectedSha256Hex == nullptr ? String() : String(expectedSha256Hex);
    if (sha256.length() != 64) {
        Serial.println("[OTA] Target firmware hash is missing or malformed");
        return false;
    }
    if (WiFi.status() != WL_CONNECTED || time(nullptr) < Config::minimumValidEpoch) {
        Serial.println("[OTA] Wi-Fi or time unavailable; update skipped");
        return false;
    }
    char path[32];
    snprintf(path, sizeof(path), "/firmware/%u.bin", version);
    Serial.printf("[OTA] Installing version %u (running %s)\n", version, Config::firmwareVersion);
    if (!downloadAndInstall(version, path, sha256)) {
        Serial.println("[OTA] Update failed; keeping current firmware");
        // Hash divergente já marcou a versão como falha definitiva; o resto pode ser passageiro.
        if (failedFirmwareVersion() != version) recordTransientFailure(version);
        return false;
    }
    clearTransientFailures();
    // Verificado no próximo boot da imagem anterior: se ela voltou a rodar, esta versão sofreu rollback.
    if (stateReady) preferences.putULong(attemptKey, version);
    Serial.println("[OTA] Update installed; restarting");
    Serial.flush();
    delay(200);
    ESP.restart();
    return true;
}

const char *runningImageSha256Hex() {
    static String cached;
    static bool attempted = false;
    if (!attempted) {
        attempted = true;
        if (computeRunningImageSha256(cached)) Serial.printf("[OTA] Running image SHA-256: %s\n", cached.c_str());
        else Serial.println("[OTA] Running image SHA-256 unavailable");
    }
    return cached.c_str();
}

#include "ota.h"

#include "config.h"
#include "ota_version.h"
#include <ArduinoJson.h>
#include <Update.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <mbedtls/sha256.h>
#include <time.h>

namespace {
constexpr uint32_t ioTimeoutMs = 15000;
constexpr size_t maxManifestBytes = 1024;
constexpr char latestPath[] = "/api/firmware/latest";

bool openConnection(WiFiClientSecure &client) {
    client.setCACert(OTA_CA_CERT);
    client.setTimeout(Config::otaTimeoutMs / 1000);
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

// Sends GET and consumes headers; returns HTTP status or -1. contentLength is -1 when absent.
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

bool downloadAndInstall(const char *path, uint32_t expectedSize, const String &expectedSha256) {
    WiFiClientSecure client;
    if (!openConnection(client)) return false;
    int32_t contentLength = -1;
    const int status = sendGet(client, path, contentLength);
    if (status != 200) {
        Serial.printf("[OTA] Download failed: HTTP %d\n", status);
        client.stop();
        return false;
    }
    if (contentLength != static_cast<int32_t>(expectedSize)) {
        Serial.println("[OTA] Download size does not match manifest");
        client.stop();
        return false;
    }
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
        Serial.println("[OTA] SHA-256 mismatch; update aborted");
        Update.abort();
        return false;
    }
    Serial.println("[OTA] SHA-256 verified");
    if (!Update.end(true)) {
        Serial.printf("[OTA] Update.end failed: %s\n", Update.errorString());
        return false;
    }
    return true;
}
}

bool checkAndApplyOta() {
    Serial.printf("[OTA] Current version: %s\n", Config::firmwareVersion);
    if (WiFi.status() != WL_CONNECTED) {
        Serial.println("[OTA] Wi-Fi not connected; check skipped");
        return false;
    }
    if (time(nullptr) < Config::minimumValidEpoch) {
        Serial.println("[OTA] Time is not synchronized; check skipped");
        return false;
    }

    String manifestBody;
    {
        WiFiClientSecure client;
        if (!openConnection(client)) return false;
        int32_t contentLength = -1;
        const int status = sendGet(client, latestPath, contentLength);
        if (status != 200 || contentLength <= 0 || contentLength > static_cast<int32_t>(maxManifestBytes)) {
            Serial.printf("[OTA] Version check failed: HTTP %d\n", status);
            client.stop();
            return false;
        }
        const uint32_t start = millis();
        while (manifestBody.length() < static_cast<size_t>(contentLength) && millis() - start < ioTimeoutMs) {
            if (client.available()) manifestBody += static_cast<char>(client.read());
            else if (!client.connected()) break;
            else delay(1);
        }
        client.stop();
    }

    JsonDocument manifest;
    if (deserializeJson(manifest, manifestBody) != DeserializationError::Ok) {
        Serial.println("[OTA] Invalid manifest");
        return false;
    }
    const char *version = manifest["version"] | "";
    const char *downloadUrl = manifest["downloadUrl"] | "";
    const uint32_t size = manifest["size"] | 0;
    const String sha256 = manifest["sha256"] | "";
    if (size == 0 || sha256.length() != 64 || downloadUrl[0] != '/') {
        Serial.println("[OTA] Manifest missing size, sha256 or downloadUrl");
        return false;
    }
    Serial.printf("[OTA] Available version: %s\n", version);
    if (!isNewerVersion(Config::firmwareVersion, version)) {
        Serial.println("[OTA] Firmware is up to date");
        return false;
    }

    Serial.printf("[OTA] Downloading %u bytes\n", size);
    if (!downloadAndInstall(downloadUrl, size, sha256)) {
        Serial.println("[OTA] Update failed; keeping current firmware");
        return false;
    }
    Serial.println("[OTA] Update installed; restarting");
    Serial.flush();
    delay(200);
    ESP.restart();
    return true;
}

#include "transport.h"

#include "config.h"
#include <WiFiClientSecure.h>
#include <WiFi.h>
#include <time.h>

bool connectWiFi() {
    if (WiFi.status() == WL_CONNECTED) return true;
    Serial.printf("[WIFI] Connecting to %s\n", WIFI_SSID);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    const uint32_t start = millis();
    while (WiFi.status() != WL_CONNECTED && millis() - start < 20000) {
        delay(250);
        Serial.print(".");
    }
    Serial.println();
    if (WiFi.status() != WL_CONNECTED) {
        Serial.println("[WIFI] Connection failed");
        return false;
    }
    Serial.printf("[WIFI] IP: %s\n", WiFi.localIP().toString().c_str());
    return true;
}

namespace {
int postPayload(const char *path, const String &payload) {
    if (time(nullptr) < Config::minimumValidEpoch) {
        Serial.println("[NTP] Time is not synchronized; TLS send skipped");
        return -1002;
    }

    WiFiClientSecure client;
    client.setCACert(ORACLE_CA_CERT);
    client.setTimeout(Config::httpTimeoutMs / 1000);
    Serial.printf("[TLS] Connecting to Oracle %s:%d\n", ORACLE_HOST, ORACLE_PORT);
    IPAddress oracleAddress;
    const bool isIpAddress = oracleAddress.fromString(ORACLE_HOST);
    const bool connected = isIpAddress
        ? client.connect(oracleAddress, ORACLE_PORT, ORACLE_TLS_SERVER_NAME, ORACLE_CA_CERT, nullptr, nullptr)
        : client.connect(ORACLE_HOST, ORACLE_PORT);
    if (!connected) {
        char tlsError[96] = {};
        client.lastError(tlsError, sizeof(tlsError));
        Serial.printf("[TLS] Handshake or certificate verification failed: %s\n", tlsError);
        client.stop();
        return -1000;
    }
    Serial.println("[TLS] Certificate verified");

    Serial.printf("[HTTP] POST %s over HTTPS\n", path);
    client.print("POST ");
    client.print(path);
    client.print(" HTTP/1.1\r\nHost: ");
    client.print(ORACLE_TLS_SERVER_NAME);
    client.print(":");
    client.print(ORACLE_PORT);
    client.print("\r\nContent-Type: application/json\r\nContent-Length: ");
    client.print(payload.length());
    client.print("\r\nConnection: close\r\n\r\n");
    client.print(payload);

    const String statusLine = client.readStringUntil('\n');
    const int statusSeparator = statusLine.indexOf(' ');
    const int status = statusSeparator >= 0
        ? statusLine.substring(statusSeparator + 1).toInt()
        : -1003;
    if (status <= 0) {
        Serial.println("[HTTP] Invalid response from Oracle");
    } else {
        Serial.printf("[ORACLE] HTTPS response: %d\n", status);
    }
    client.stop();
    return status;
}
}

int postReading(const String &payload) {
    return postPayload(Config::oraclePath, payload);
}

int postEnrollment(const String &payload) {
    return postPayload(Config::enrollmentPath, payload);
}

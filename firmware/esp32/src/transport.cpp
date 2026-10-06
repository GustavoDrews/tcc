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
int postPayload(const char *path, uint16_t port, const String &payload, const TlsIdentity *tlsIdentity) {
    if (time(nullptr) < Config::minimumValidEpoch) {
        Serial.println("[NTP] Time is not synchronized; TLS send skipped");
        return -1002;
    }
    if (tlsIdentity != nullptr && (!tlsIdentity->hasPrivateKey() || !tlsIdentity->hasCertificate())) {
        Serial.println("[TLS] Client certificate missing");
        return -1004;
    }

    WiFiClientSecure client;
    client.setCACert(ORACLE_CA_CERT);
    client.setTimeout(Config::httpTimeoutMs / 1000);
    if (tlsIdentity != nullptr) {
        client.setCertificate(tlsIdentity->certificatePem().c_str());
        client.setPrivateKey(tlsIdentity->privateKeyPem().c_str());
        Serial.printf("[TLS] Client identity: %s\n", Config::deviceId);
        Serial.println("[TLS] Mutual authentication enabled");
    }
    Serial.printf("[TLS] Connecting to Oracle %s:%u\n", ORACLE_HOST, port);
    IPAddress oracleAddress;
    const bool isIpAddress = oracleAddress.fromString(ORACLE_HOST);
    const bool connected = isIpAddress
        ? client.connect(oracleAddress, port, ORACLE_TLS_SERVER_NAME, ORACLE_CA_CERT,
                         tlsIdentity == nullptr ? nullptr : tlsIdentity->certificatePem().c_str(),
                         tlsIdentity == nullptr ? nullptr : tlsIdentity->privateKeyPem().c_str())
        : client.connect(ORACLE_HOST, port);
    if (!connected) {
        char tlsError[96] = {};
        client.lastError(tlsError, sizeof(tlsError));
        if (tlsIdentity != nullptr) Serial.printf("[TLS] Mutual TLS handshake failed: %s\n", tlsError);
        else Serial.printf("[TLS] Server TLS handshake or certificate verification failed: %s\n", tlsError);
        client.stop();
        return -1000;
    }
    Serial.println("[TLS] Server certificate verified");
    if (tlsIdentity != nullptr) Serial.println("[TLS] Client certificate accepted");

    Serial.printf("[HTTP] POST %s over HTTPS\n", path);
    client.print("POST ");
    client.print(path);
    client.print(" HTTP/1.1\r\nHost: ");
    client.print(ORACLE_TLS_SERVER_NAME);
    client.print(":");
    client.print(port);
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

int postReading(const String &payload, const TlsIdentity &tlsIdentity) {
    return postPayload(Config::oraclePath, Config::oraclePort, payload, &tlsIdentity);
}

int postEnrollment(const String &payload) {
    return postPayload(Config::enrollmentPath, Config::enrollmentPort, payload, nullptr);
}

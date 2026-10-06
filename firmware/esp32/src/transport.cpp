#include "transport.h"

#include "config.h"
#include <HTTPClient.h>
#include <WiFi.h>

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

int postReading(const String &payload) {
    WiFiClient client;
    if (!client.connect(ORACLE_HOST, ORACLE_PORT)) {
        Serial.printf("[HTTP] TCP connection failed: %s:%d\n", ORACLE_HOST, ORACLE_PORT);
        return -1000;
    }
    client.stop();

    HTTPClient http;
    String url = "http://" + String(ORACLE_HOST) + ":" + String(ORACLE_PORT) + Config::oraclePath;
    if (!http.begin(client, url)) {
        Serial.println("[HTTP] Client initialization failed");
        return -1001;
    }
    http.setTimeout(Config::httpTimeoutMs);
    http.addHeader("Content-Type", "application/json");
    const int status = http.POST(payload);
    if (status < 0) Serial.printf("[HTTP] Error: %s\n", http.errorToString(status).c_str());
    http.end();
    return status;
}

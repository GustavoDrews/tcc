#include <Arduino.h>
#include <time.h>
#include <WiFi.h>

#include "config.h"
#include "identity.h"
#include "measurement.h"
#include "protocol.h"
#include "sequence_store.h"
#include "transport.h"

namespace {
Identity identity;
SequenceStore sequenceStore;
uint32_t nextMeasurementAt = 0;
}

void setup() {
    Serial.begin(115200);
    delay(500);
    Serial.println("[BOOT] ESP32 starting");

    if (!identity.begin()) {
        Serial.println("[IDENTITY] Initialization failed");
        return;
    }
    identity.printPublicIdentity();

    if (!sequenceStore.begin()) {
        Serial.println("[SEQUENCE] NVS initialization failed");
        return;
    }
    Serial.println("[SEQUENCE] Persistent store ready");

    configTime(0, 0, "pool.ntp.org", "time.nist.gov");
    connectWiFi();
    nextMeasurementAt = millis();
}

void loop() {
    if (WiFi.status() != WL_CONNECTED) {
        connectWiFi();
        delay(1000);
        return;
    }
    if (static_cast<int32_t>(millis() - nextMeasurementAt) < 0) {
        delay(10);
        return;
    }
    nextMeasurementAt = millis() + Config::measurementIntervalMs;

    uint64_t sequence;
    if (!sequenceStore.reserveNext(sequence)) {
        Serial.println("[SEQUENCE] Unable to reserve next sequence");
        delay(1000);
        return;
    }

    const time_t now = time(nullptr);
    if (now <= 0) {
        Serial.println("[TIME] NTP time unavailable");
        return;
    }

    Serial.printf("[MEASUREMENT] Preparing sequence %llu\n", sequence);
    const Measurement measurement = createSimulatedMeasurement(static_cast<uint64_t>(now));
    uint8_t signature[64] = {};
    if (!signReading(sequence, measurement, identity.privateKey(), identity.publicKey(), signature)) {
        Serial.println("[CRYPTO] Signature failed");
        return;
    }

    const String payload = buildPayload(sequence, measurement, signature);
    Serial.println("[CRYPTO] Signature generated");
    Serial.println("[HTTP] POST /readings");
    const int status = postReading(payload);
    Serial.printf("[HTTP] Response: %d\n", status);
}

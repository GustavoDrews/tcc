#include <Arduino.h>
#include <time.h>
#include <WiFi.h>

#include "config.h"
#include "identity.h"
#include "measurement.h"
#include "protocol.h"
#include "sequence_store.h"
#include "sensors.h"
#include "tamper_simulator.h"
#include "transport.h"

namespace {
Identity identity;
SequenceStore sequenceStore;
TamperSimulator tamperSimulator;
TamperSource &tamperSource = tamperSimulator;
uint32_t nextMeasurementAt = 0;

void printTamperState() {
    Serial.printf("[TAMPER] State: %s\n", tamperSource.read() ? "DETECTED" : "NORMAL");
}

void processTamperSerial() {
    while (Serial.available() > 0) {
        const char command = static_cast<char>(Serial.read());
        if (tamperSource.processCommand(command)) {
            printTamperState();
        }
    }
}
}

void setup() {
    Serial.begin(115200);
    delay(500);
    Serial.println("[BOOT] ESP32 starting");
    printTamperState();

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

    if (Config::firmwareMode == Config::FirmwareMode::SENSOR_TEST) {
        beginSensorTest();
    } else if (Config::firmwareMode == Config::FirmwareMode::REAL) {
        beginSensors();
        if (!Config::calibration.calibrationValid) {
            Serial.println("[MEASUREMENT] Calibration not validated");
            Serial.println("[MEASUREMENT] Real measurement transmission disabled");
        }
    }

    if (Config::firmwareMode == Config::FirmwareMode::SENSOR_TEST) return;

    configTime(0, 0, "pool.ntp.org", "time.nist.gov");
    if (Config::firmwareMode == Config::FirmwareMode::SIMULATION
        || Config::calibration.calibrationValid) {
        connectWiFi();
    }
    nextMeasurementAt = millis();
}

void loop() {
    processTamperSerial();

    if (Config::firmwareMode == Config::FirmwareMode::SENSOR_TEST) {
        runSensorTest();
        return;
    }

    if (Config::firmwareMode == Config::FirmwareMode::REAL
        && !calibrationAllowsRealTransmission(Config::calibration)) {
        delay(1000);
        return;
    }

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
    Measurement measurement;
    if (Config::firmwareMode == Config::FirmwareMode::SIMULATION) {
        measurement = createSimulatedMeasurement(static_cast<uint64_t>(now));
    } else {
        RawMeasurement raw;
        if (!captureRawMeasurement(static_cast<uint64_t>(now), raw)
            || !convertRawMeasurement(raw, Config::calibration, measurement)) {
            Serial.println("[MEASUREMENT] Calibration not validated");
            Serial.println("[MEASUREMENT] Real measurement transmission disabled");
            return;
        }
    }
    measurement.tamperDetected = tamperSource.read();
    Serial.printf("[MEASUREMENT] tamperDetected=%s\n",
                  measurement.tamperDetected ? "true" : "false");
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

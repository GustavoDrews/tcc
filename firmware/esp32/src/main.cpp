#include <Arduino.h>
#include <time.h>
#include <WiFi.h>

#include "config.h"
#include "crypto.h"
#include "enrollment_protocol.h"
#include "identity.h"
#include "measurement.h"
#include "protocol.h"
#include "sequence_store.h"
#include "sensors.h"
#include "tamper_simulator.h"
#include "transport.h"
#include <mbedtls/sha256.h>
#include <string>

namespace {
Identity identity;
SequenceStore sequenceStore;
TamperSimulator tamperSimulator;
TamperSource &tamperSource = tamperSimulator;
uint32_t nextMeasurementAt = 0;
uint32_t nextEnrollmentAttemptAt = 0;
String serialLine;
String pendingEnrollmentToken;

void printTamperState() {
    Serial.printf("[TAMPER] State: %s\n", tamperSource.read() ? "DETECTED" : "NORMAL");
}

void processSerialCommands() {
    while (Serial.available() > 0) {
        const char command = static_cast<char>(Serial.read());
        if (command == '\r') continue;
        if (command == '\n') {
            if (serialLine.startsWith("e:")) {
                if (identity.isProvisioned()) {
                    Serial.println("[ENROLLMENT] Device is already provisioned");
                } else {
                    std::string normalized;
                    const std::string token = serialLine.substring(2).c_str();
                    if (normalizeEnrollmentToken(token, normalized)) {
                        pendingEnrollmentToken = normalized.c_str();
                        Serial.println("[ENROLLMENT] Token accepted into volatile memory");
                    } else {
                        Serial.println("[ENROLLMENT] Invalid token; expected 64 hex characters");
                    }
                }
            }
            serialLine = "";
            continue;
        }
        if (serialLine.length() == 0 && (command == 't' || command == 'r')) {
            if (tamperSource.processCommand(command)) printTamperState();
            continue;
        }
        if (serialLine.length() < 72) {
            serialLine += command;
        } else {
            serialLine = "";
        }
    }
}

void attemptEnrollment() {
    if (identity.isProvisioned() || pendingEnrollmentToken.isEmpty()) return;
    if (static_cast<int32_t>(millis() - nextEnrollmentAttemptAt) < 0) return;
    nextEnrollmentAttemptAt = millis() + Config::measurementIntervalMs;
    if (time(nullptr) < Config::minimumValidEpoch) {
        Serial.println("[NTP] Time unavailable; waiting before enrollment TLS");
        return;
    }

    const std::string publicKey = "0x" + bytesToHex(identity.publicKey(), 32);
    const std::string token = pendingEnrollmentToken.c_str();
    const std::string canonical = canonicalEnrollment(Config::meterId, Config::deviceId, publicKey, token);
    uint8_t digest[32];
    mbedtls_sha256(reinterpret_cast<const uint8_t *>(canonical.data()), canonical.size(), digest, 0);
    uint8_t proof[64] = {};
    if (!signDigest(digest, sizeof(digest), identity.privateKey(), identity.publicKey(), proof)) {
        Serial.println("[ENROLLMENT] Proof signature failed");
        return;
    }

    const std::string proofHex = "0x" + bytesToHex(proof, sizeof(proof));
    const std::string payload = buildEnrollmentPayload(Config::meterId, Config::deviceId, publicKey, token, proofHex);
    const int status = postEnrollment(String(payload.c_str()));
    if (status == 201) {
        pendingEnrollmentToken = "";
        if (!identity.markProvisioned()) {
            Serial.println("[ENROLLMENT] Chain accepted identity but NVS state write failed");
            return;
        }
        Serial.println("[ENROLLMENT] Device state: PROVISIONED");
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
    Serial.printf("[IDENTITY] Provisioning state: %s\n", identity.isProvisioned() ? "PROVISIONED" : "UNPROVISIONED");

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
        || !identity.isProvisioned()
        || Config::calibration.calibrationValid) {
        connectWiFi();
    }
    nextMeasurementAt = millis();
    nextEnrollmentAttemptAt = millis();
}

void loop() {
    processSerialCommands();

    if (Config::firmwareMode == Config::FirmwareMode::SENSOR_TEST) {
        runSensorTest();
        return;
    }

    if (!identity.isProvisioned()) {
        if (WiFi.status() != WL_CONNECTED) {
            connectWiFi();
            delay(1000);
            return;
        }
        attemptEnrollment();
        delay(10);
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
    if (now < Config::minimumValidEpoch) {
        Serial.println("[NTP] Time unavailable; waiting before TLS");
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
    const int status = postReading(payload);
    Serial.printf("[ORACLE] Response: %d\n", status);
}

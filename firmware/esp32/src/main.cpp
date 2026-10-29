#include <Arduino.h>
#include <time.h>
#include <WiFi.h>

#include "config.h"
#include "crypto.h"
#include "enrollment_protocol.h"
#include "identity.h"
#include "measurement.h"
#include "protocol.h"
#include "report_scheduler.h"
#include "sequence_store.h"
#include "sensors.h"
#include "tamper_simulator.h"
#include "tls_identity.h"
#include "transport.h"
#include <ArduinoJson.h>
#include <mbedtls/sha256.h>
#include <string>

namespace {
Identity identity;
TlsIdentity tlsIdentity;
SequenceStore sequenceStore;
TamperSimulator tamperSimulator;
TamperSource &tamperSource = tamperSimulator;
ReportScheduler reportScheduler(sequenceStore, {
    Config::energyCheckpointIntervalMs,
    Config::reportIntervalMs / 1000,
    Config::reportRetryIntervalMs,
    Config::reportRejectedRetryIntervalMs,
});
uint32_t nextMeasurementAt = 0;
uint32_t lastMeasurementAt = 0;
uint32_t nextEnrollmentAttemptAt = 0;
uint32_t nextConfigSyncAt = 0;
bool configSyncRequested = false;
String serialLine;
String pendingEnrollmentToken;
Measurement latestMeasurement = {};
bool hasMeasurement = false;

void printTamperState() {
    Serial.printf("[TAMPER] State: %s\n", tamperSource.read() ? "DETECTED" : "NORMAL");
}

// Monta e envia a leitura consolidada; o payload é mantido para reenvios até o resultado ser conhecido.
class OracleReadingSender final : public ReadingSender {
public:
    bool prepare(uint64_t epoch, uint64_t energyWh, bool tamperDetected) override {
        if (!hasMeasurement) return false;
        uint64_t sequence;
        if (!sequenceStore.reserveNext(sequence)) {
            Serial.println("[SEQUENCE] Unable to reserve next sequence");
            return false;
        }
        Measurement measurement = latestMeasurement;
        measurement.timestamp = epoch;
        measurement.energyWh = energyWh;
        measurement.tamperDetected = tamperDetected;
        uint8_t signature[64] = {};
        if (!signReading(sequence, measurement, identity.privateKey(), identity.publicKey(), signature)) {
            Serial.println("[CRYPTO] Signature failed");
            return false;
        }
        payload_ = buildPayload(sequence, measurement, signature);
        Serial.printf("[REPORT] sequence=%llu energyWh=%llu tamperDetected=%s\n",
                      sequence, energyWh, tamperDetected ? "true" : "false");
        return true;
    }

    int send() override {
        if (!connectWiFi()) return -1001;
        const int status = postReading(payload_, tlsIdentity);
        Serial.printf("[ORACLE] Response: %d\n", status);
        return status;
    }

private:
    String payload_;
};

OracleReadingSender readingSender;

// Consulta o Oracle via mTLS (POST /device-config, corpo vazio) e limpa o latch local de tamper quando a distribuidora
// regularizou o medidor on-chain. Retorna true quando o Oracle respondeu 200.
bool syncDeviceConfig() {
    if (!connectWiFi()) return false;
    String body;
    const int status = postDeviceConfig("{}", tlsIdentity, body);
    if (status != 200) {
        Serial.printf("[CONFIG] Sync failed: %d\n", status);
        return false;
    }

    JsonDocument config;
    if (deserializeJson(config, body) != DeserializationError::Ok) {
        Serial.println("[CONFIG] Invalid configuration response");
        return true;
    }
    // Campo ausente mantém o latch local.
    if (!(config["tamperDetected"] | true) && reportScheduler.clearConfirmedTamper()) {
        Serial.println("[TAMPER] Cleared on-chain by the distributor; reporting local sensor state again");
    }
    return true;
}

bool measurementAllowed() {
    return Config::firmwareMode == Config::FirmwareMode::SIMULATION
        || calibrationAllowsRealTransmission(Config::calibration);
}

// Aquisição local: roda a cada measurementIntervalMs, independentemente de rede, enrollment ou período de envio.
void measureIfDue() {
    const uint32_t nowMs = millis();
    if (static_cast<int32_t>(nowMs - nextMeasurementAt) < 0) return;
    nextMeasurementAt = nowMs + Config::measurementIntervalMs;
    const double elapsedHours = static_cast<double>(nowMs - lastMeasurementAt) / 3600000.0;
    lastMeasurementAt = nowMs;

    Measurement measurement;
    if (Config::firmwareMode == Config::FirmwareMode::SIMULATION) {
        measurement = createSimulatedMeasurement(0, 0);
    } else {
        RawMeasurement raw;
        if (!captureRawMeasurement(0, raw) || !convertRawMeasurement(raw, Config::calibration, measurement)) {
            Serial.println("[MEASUREMENT] Calibration not validated");
            return;
        }
    }
    reportScheduler.addEnergy(static_cast<double>(measurement.activePowerMw) / 1000.0, elapsedHours);
    latestMeasurement = measurement;
    hasMeasurement = true;
}

uint64_t validEpoch() {
    const time_t now = time(nullptr);
    return now < Config::minimumValidEpoch ? 0 : static_cast<uint64_t>(now);
}

void processSerialCommands() {
    while (Serial.available() > 0) {
        const char command = static_cast<char>(Serial.read());
        if (command == '\r') continue;
        if (command == '\n') {
            if (serialLine.startsWith("e:")) {
                if (identity.isTlsProvisioned()) {
                    Serial.println("[ENROLLMENT] TLS identity is already provisioned");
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
            } else if (serialLine.startsWith("c:")) {
                if (!identity.isProvisioned()) {
                    Serial.println("[TLS] Complete Ed25519 enrollment before importing certificate");
                } else if (!tlsIdentity.installCertificateBase64(Config::deviceId, serialLine.substring(2))) {
                    Serial.println("[TLS] Client certificate rejected");
                } else if (!identity.markTlsProvisioned()) {
                    Serial.println("[TLS] Certificate stored but TLS state persistence failed");
                } else {
                    Serial.printf("[TLS] Client identity: %s\n", Config::deviceId);
                    Serial.printf("[TLS] Certificate fingerprint: %s\n", tlsIdentity.certificateFingerprint().c_str());
                    Serial.println("[TLS] TLS_PROVISIONED");
                }
            }
            serialLine = "";
            continue;
        }
        if (serialLine.length() == 0 && command == 'o') {
            configSyncRequested = true;
            continue;
        }
        if (serialLine.length() == 0 && (command == 't' || command == 'r')) {
            if (tamperSource.processCommand(command)) printTamperState();
            continue;
        }
        if (serialLine.length() < 6000) {
            serialLine += command;
        } else {
            serialLine = "";
        }
    }
}

void attemptEnrollment() {
    if (identity.isTlsProvisioned() || pendingEnrollmentToken.isEmpty()) return;
    if (static_cast<int32_t>(millis() - nextEnrollmentAttemptAt) < 0) return;
    nextEnrollmentAttemptAt = millis() + Config::measurementIntervalMs;
    if (time(nullptr) < Config::minimumValidEpoch) {
        Serial.println("[NTP] Time unavailable; waiting before enrollment TLS");
        return;
    }

    const std::string publicKey = "0x" + bytesToHex(identity.publicKey(), 32);
    String tlsCsr;
    if (!tlsIdentity.createCsr(Config::deviceId, tlsCsr)) {
        Serial.println("[TLS] CSR generation failed");
        return;
    }
    const std::string token = pendingEnrollmentToken.c_str();
    uint8_t tlsCsrDigest[32];
    mbedtls_sha256(reinterpret_cast<const uint8_t *>(tlsCsr.c_str()), tlsCsr.length(), tlsCsrDigest, 0);
    const std::string canonical = canonicalEnrollment(
        Config::meterId,
        Config::deviceId,
        publicKey,
        token,
        bytesToHex(tlsCsrDigest, sizeof(tlsCsrDigest)));
    uint8_t digest[32];
    mbedtls_sha256(reinterpret_cast<const uint8_t *>(canonical.data()), canonical.size(), digest, 0);
    uint8_t proof[64] = {};
    if (!signDigest(digest, sizeof(digest), identity.privateKey(), identity.publicKey(), proof)) {
        Serial.println("[ENROLLMENT] Proof signature failed");
        return;
    }

    const std::string proofHex = "0x" + bytesToHex(proof, sizeof(proof));
    const std::string payload = buildEnrollmentPayload(Config::meterId, Config::deviceId, publicKey, token, proofHex, tlsCsr.c_str());
    const int status = postEnrollment(String(payload.c_str()));
    if (status == 201) {
        pendingEnrollmentToken = "";
        if (!identity.markProvisioned()) {
            Serial.println("[ENROLLMENT] Chain accepted identity but NVS state write failed");
            return;
        }
        Serial.println("[ENROLLMENT] Device state: PROVISIONED");
        Serial.println("[TLS] CSR accepted; waiting for administrator-issued client certificate");
    }
}
}

void setup() {
    Serial.begin(115200);
    delay(500);
    Serial.println("[BOOT] ESP32 starting");
    Serial.printf("[BOOT] Firmware version: %s\n", Config::firmwareVersion);
    printTamperState();

    if (!identity.begin()) {
        Serial.println("[IDENTITY] Initialization failed");
        return;
    }
    if (!tlsIdentity.begin()) {
        Serial.println("[TLS] TLS identity initialization failed");
        return;
    }
    Serial.printf("[TLS] Client private key loaded; state: %s\n",
                  identity.isTlsProvisioned() && tlsIdentity.hasCertificate() ? "TLS_PROVISIONED" : "TLS_UNPROVISIONED");
    if (tlsIdentity.hasCertificate()) {
        Serial.println("[TLS] Client certificate loaded");
        Serial.printf("[TLS] Certificate fingerprint: %s\n", tlsIdentity.certificateFingerprint().c_str());
    } else {
        Serial.println("[TLS] Client certificate missing");
    }
    identity.printPublicIdentity();
    Serial.printf("[IDENTITY] Provisioning state: %s\n", identity.isProvisioned() ? "PROVISIONED" : "UNPROVISIONED");

    if (!sequenceStore.begin()) {
        Serial.println("[SEQUENCE] NVS initialization failed");
        return;
    }
    Serial.println("[SEQUENCE] Persistent store ready");
    if (!reportScheduler.begin(millis())) {
        Serial.println("[ENERGY] Unable to restore persisted report state");
        return;
    }
    const ReportState &restored = reportScheduler.state();
    Serial.printf("[ENERGY] Restored counter: %.3f Wh\n", reportScheduler.energyWh());
    Serial.printf("[REPORT] Interval: %llu s, last report epoch: %llu\n",
                  reportScheduler.reportIntervalSeconds(), restored.lastReportAtEpoch);
    Serial.printf("[TAMPER] Pending notification: %s, confirmed on-chain: %s\n",
                  restored.tamperPending ? "yes" : "no", restored.tamperConfirmed ? "yes" : "no");

    // SENSOR_TEST fica no caminho de diagnóstico; nunca pode chegar ao enrollment nem ao envio de leituras.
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
        || !identity.isTlsProvisioned()
        || Config::calibration.calibrationValid) {
        connectWiFi();
    }
    nextMeasurementAt = millis();
    lastMeasurementAt = millis();
    nextEnrollmentAttemptAt = millis();
    // Logo após o boot, com tempo para o NTP sincronizar o relógio.
    nextConfigSyncAt = millis() + 30000;
}

void loop() {
    processSerialCommands();

    if (Config::firmwareMode == Config::FirmwareMode::SENSOR_TEST) {
        runSensorTest();
        return;
    }

    if (measurementAllowed()) measureIfDue();

    if (!identity.isTlsProvisioned() || !tlsIdentity.hasCertificate()) {
        // epoch 0: persiste notificações de tamper e checkpoints de energia, mas nunca envia antes do provisionamento.
        if (measurementAllowed()) reportScheduler.service(millis(), 0, tamperSource.read(), readingSender);
        if (WiFi.status() != WL_CONNECTED) {
            connectWiFi();
            delay(1000);
            return;
        }
        attemptEnrollment();
        delay(10);
        return;
    }

    // Roda antes do bloqueio de calibração, para que o latch de tamper regularizado on-chain seja limpo mesmo sem envio de leituras.
    if (configSyncRequested || static_cast<int32_t>(millis() - nextConfigSyncAt) >= 0) {
        configSyncRequested = false;
        syncDeviceConfig();
        nextConfigSyncAt = millis() + Config::configSyncIntervalMs;
    }

    // Bloqueia o envio de leituras REAL até a calibração física ser validada explicitamente.
    if (!measurementAllowed()) {
        delay(1000);
        return;
    }

    // Comunicação: só envia quando o período venceu, há notificação de tamper pendente ou um reenvio está programado.
    reportScheduler.service(millis(), validEpoch(), tamperSource.read(), readingSender);
    delay(10);
}

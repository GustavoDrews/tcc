#include <Arduino.h>
#include <time.h>
#include <WiFi.h>

#include "config.h"
#include "crypto.h"
#include "enrollment_protocol.h"
#include "identity.h"
#include "measurement.h"
#include "ota.h"
#include "ota_version.h"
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
// Codificação on-chain de FIRMWARE_VERSION; 0 se malformada (a configuração remota fica desabilitada).
const uint32_t runningFirmwareVersion = encodeVersion(Config::firmwareVersion);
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

// 0 (ou fora dos limites do contrato) restaura REPORT_INTERVAL_MS.
void applyReportInterval(uint32_t remoteSeconds) {
    const uint64_t effective = ReportTiming::effectiveIntervalSeconds(remoteSeconds, Config::reportIntervalMs / 1000);
    if (effective == reportScheduler.reportIntervalSeconds()) return;
    reportScheduler.setReportIntervalSeconds(effective);
    if (!storeReportIntervalSeconds(effective == remoteSeconds ? remoteSeconds : 0)) {
        Serial.println("[CONFIG] Unable to persist report interval");
    }
    Serial.printf("[REPORT] Interval: %llu s (%s)\n", effective,
                  effective == remoteSeconds ? "set by distributor" : "firmware default");
}

// Consulta de configuração remota via mTLS: relata a versão e o SHA-256 da imagem em execução, aplica o período de envio on-chain e instala
// o firmware alvo on-chain. Retorna true quando o Oracle respondeu 200.
bool syncDeviceConfig() {
    if (runningFirmwareVersion == 0) {
        Serial.println("[CONFIG] FIRMWARE_VERSION is not major.minor.patch; remote configuration disabled");
        return false;
    }
    if (!connectWiFi()) return false;
    JsonDocument request;
    request["runningFirmwareVersion"] = runningFirmwareVersion;
    // Omitido se a leitura da flash falhar: o contrato trata ausência como "não informado".
    const char *imageSha256 = runningImageSha256Hex();
    if (imageSha256[0] != '\0') request["runningFirmwareSha256"] = imageSha256;
    String payload;
    serializeJson(request, payload);
    String body;
    const int status = postDeviceConfig(payload, tlsIdentity, body);
    if (status != 200) {
        Serial.printf("[CONFIG] Sync failed: %d\n", status);
        return false;
    }
    // A imagem nova alcançou o Oracle via mTLS: está saudável o bastante para ser mantida.
    if (firmwarePendingVerification()) confirmRunningFirmware();

    JsonDocument config;
    if (deserializeJson(config, body) != DeserializationError::Ok) {
        Serial.println("[CONFIG] Invalid configuration response");
        return true;
    }
    applyReportInterval(config["reportIntervalSeconds"] | 0u);
    // Campo ausente (Oracle antigo) mantém o latch local.
    if (!(config["tamperDetected"] | true) && reportScheduler.clearConfirmedTamper()) {
        Serial.println("[TAMPER] Cleared on-chain by the distributor; reporting local sensor state again");
    }

    JsonVariantConst target = config["targetFirmware"];
    Serial.printf("[CONFIG] Synced: running %u, target %u, report interval %llu s\n", runningFirmwareVersion,
                  target["version"] | 0u, reportScheduler.reportIntervalSeconds());
    if (target.isNull()) {
        Serial.println("[CONFIG] No authorized target firmware assigned");
        return true;
    }
    const uint32_t targetVersion = target["version"] | 0u;
    const uint32_t targetSecurity = target["securityVersion"] | 0u;
    if (targetVersion == runningFirmwareVersion) return true;
    if (targetVersion == failedFirmwareVersion()) {
        Serial.printf("[OTA] Target %u failed before (rollback or hash mismatch); waiting for a different target\n", targetVersion);
        return true;
    }
    if (!shouldInstallFirmware(runningFirmwareVersion, targetVersion, targetSecurity, otaSecurityFloor(), failedFirmwareVersion())) {
        Serial.printf("[OTA] Target %u refused: securityVersion %u below anti-rollback floor %u\n",
                      targetVersion, targetSecurity, otaSecurityFloor());
        return true;
    }
    if (!firmwareRetryDue(targetVersion)) {
        Serial.printf("[OTA] Target %u: retry postponed after a failed download or write\n", targetVersion);
        return true;
    }
    // A instalação termina em reinício: preserva a energia acumulada desde o último checkpoint periódico.
    if (!reportScheduler.checkpointNow()) Serial.println("[ENERGY] Checkpoint before update failed");
    installFirmware(targetVersion, target["sha256"] | "");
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
    Serial.printf("[BOOT] Firmware version: %s (%u), securityVersion %u\n",
                  Config::firmwareVersion, runningFirmwareVersion, Config::firmwareSecurityVersion);
    if (!beginOtaState(runningFirmwareVersion)) Serial.println("[OTA] NVS state unavailable");
    runningImageSha256Hex();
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
    applyReportInterval(storedReportIntervalSeconds());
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
    // Logo após o boot (tempo para o NTP), para que uma imagem recém-instalada seja verificada bem antes do timeout de rollback.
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

    if (firmwarePendingVerification() && millis() >= Config::firmwareVerifyTimeoutMs) rollbackRunningFirmware();

    // Roda antes do bloqueio de calibração, para que um dispositivo em modo REAL ainda possa receber um firmware corrigido.
    if (configSyncRequested || static_cast<int32_t>(millis() - nextConfigSyncAt) >= 0) {
        configSyncRequested = false;
        const bool synced = syncDeviceConfig();
        // Enquanto a imagem nova não foi verificada, tenta mais cedo, para que o rollback só ocorra se o Oracle estiver mesmo inacessível.
        nextConfigSyncAt = millis() + (synced || !firmwarePendingVerification() ? Config::configSyncIntervalMs : 30000);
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

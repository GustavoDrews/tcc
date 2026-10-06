#include "protocol.h"

#include "config.h"
#include "crypto.h"
#include <ArduinoJson.h>
#include <mbedtls/sha256.h>

String canonicalReading(uint64_t sequence, const Measurement &measurement) {
    String result;
    result.reserve(256);
    result += "version=1\n";
    result += "meterId=" + String(Config::meterId) + "\n";
    result += "deviceId=" + String(Config::deviceId) + "\n";
    result += "sequence=" + String(sequence) + "\n";
    result += "timestamp=" + String(measurement.timestamp) + "\n";
    result += "voltageMv=" + String(measurement.voltageMv) + "\n";
    result += "currentMa=" + String(measurement.currentMa) + "\n";
    result += "activePowerMw=" + String(measurement.activePowerMw) + "\n";
    result += "energyWh=" + String(measurement.energyWh) + "\n";
    result += "powerFactor=" + String(measurement.powerFactor) + "\n";
    result += "tamperDetected=" + String(measurement.tamperDetected ? "true" : "false");
    return result;
}

bool signReading(uint64_t sequence, const Measurement &measurement, const uint8_t *privateKey, const uint8_t *publicKey, uint8_t *signature) {
    const String canonical = canonicalReading(sequence, measurement);
    uint8_t digest[32];
    mbedtls_sha256(reinterpret_cast<const uint8_t *>(canonical.c_str()), canonical.length(), digest, 0);
    return signDigest(digest, sizeof(digest), privateKey, publicKey, signature);
}

String buildPayload(uint64_t sequence, const Measurement &measurement, const uint8_t *signature) {
    JsonDocument document;
    document["meterId"] = Config::meterId;
    document["deviceId"] = Config::deviceId;
    document["sequence"] = sequence;
    document["timestamp"] = measurement.timestamp;
    document["voltageMv"] = measurement.voltageMv;
    document["currentMa"] = measurement.currentMa;
    document["activePowerMw"] = measurement.activePowerMw;
    document["energyWh"] = measurement.energyWh;
    document["powerFactor"] = measurement.powerFactor;
    document["tamperDetected"] = measurement.tamperDetected;

    String signatureHex = "0x";
    for (size_t index = 0; index < 64; ++index) {
        char byteText[3];
        snprintf(byteText, sizeof(byteText), "%02x", signature[index]);
        signatureHex += byteText;
    }
    document["signature"] = signatureHex;

    String payload;
    serializeJson(document, payload);
    return payload;
}

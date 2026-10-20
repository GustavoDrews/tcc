#pragma once

#include "measurement.h"
#include <Arduino.h>
#include <stdint.h>

/// Texto canônico da leitura (um campo por linha). Pareado com services/oracle/src/canonical.ts;
/// especificação em docs/protocol/esp32-oracle.md.
String canonicalReading(uint64_t sequence, const Measurement &measurement);
/// Assina o SHA-256 do texto canônico com Ed25519.
bool signReading(uint64_t sequence, const Measurement &measurement, const uint8_t *privateKey, const uint8_t *publicKey, uint8_t *signature);
/// Corpo JSON de POST /readings com a assinatura em hexadecimal.
String buildPayload(uint64_t sequence, const Measurement &measurement, const uint8_t *signature);

#pragma once

#include "measurement.h"
#include <Arduino.h>
#include <stdint.h>

String canonicalReading(uint64_t sequence, const Measurement &measurement);
bool signReading(uint64_t sequence, const Measurement &measurement, const uint8_t *privateKey, const uint8_t *publicKey, uint8_t *signature);
String buildPayload(uint64_t sequence, const Measurement &measurement, const uint8_t *signature);

#pragma once

#include <stddef.h>
#include <stdint.h>

bool signDigest(const uint8_t *digest, size_t digestLength, const uint8_t *privateKey, const uint8_t *publicKey, uint8_t *signature);

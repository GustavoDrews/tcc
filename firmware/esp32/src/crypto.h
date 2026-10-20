#pragma once

#include <stddef.h>
#include <stdint.h>

/// Assina digest com Ed25519 (chaves cruas de 32 bytes; signature recebe 64 bytes).
/// Retorna false para ponteiro nulo ou digest vazio.
bool signDigest(const uint8_t *digest, size_t digestLength, const uint8_t *privateKey, const uint8_t *publicKey, uint8_t *signature);

#pragma once

#include <stddef.h>
#include <stdint.h>

/// Ed25519 com chaves cruas de 32 bytes; `assinatura` recebe 64 bytes. False com ponteiro nulo ou hash vazio.
bool assinarHash(const uint8_t *hash, size_t tamanhoHash, const uint8_t *chavePrivada, const uint8_t *chavePublica, uint8_t *assinatura);

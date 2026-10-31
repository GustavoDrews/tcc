#include "cripto.h"

#include <Ed25519.h>

bool assinarHash(const uint8_t *hash, size_t tamanhoHash, const uint8_t *chavePrivada, const uint8_t *chavePublica, uint8_t *assinatura) {
    if (hash == nullptr || chavePrivada == nullptr || chavePublica == nullptr || assinatura == nullptr || tamanhoHash == 0) return false;
    Ed25519::sign(assinatura, chavePrivada, chavePublica, hash, tamanhoHash);
    return true;
}

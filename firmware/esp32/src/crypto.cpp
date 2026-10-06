#include "crypto.h"

#include <Ed25519.h>

bool signDigest(const uint8_t *digest, size_t digestLength, const uint8_t *privateKey, const uint8_t *publicKey, uint8_t *signature) {
    if (digest == nullptr || privateKey == nullptr || publicKey == nullptr || signature == nullptr || digestLength == 0) return false;
    Ed25519::sign(signature, privateKey, publicKey, digest, digestLength);
    return true;
}

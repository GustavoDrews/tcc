#include "identity.h"

#include "config.h"
#include <Ed25519.h>
#include <Preferences.h>

namespace {
Preferences preferences;
constexpr char namespaceName[] = "identity";
constexpr char privateKeyKey[] = "private";
constexpr char publicKeyKey[] = "public";
constexpr char provisionedKey[] = "provisioned";
}

bool Identity::begin() {
    if (!preferences.begin(namespaceName, false)) return false;
    if (!provisioning.begin(*this)) return false;
    ready = load();
    if (!ready && provisioning.isProvisioned()) return false;
    if (!ready) ready = generateAndStore();
    return ready;
}

bool Identity::load() {
    if (preferences.getBytesLength(privateKeyKey) != sizeof(privateKeyBytes)) return false;
    if (preferences.getBytesLength(publicKeyKey) != sizeof(publicKeyBytes)) return false;
    preferences.getBytes(privateKeyKey, privateKeyBytes, sizeof(privateKeyBytes));
    preferences.getBytes(publicKeyKey, publicKeyBytes, sizeof(publicKeyBytes));
    return true;
}

bool Identity::generateAndStore() {
    Ed25519::generatePrivateKey(privateKeyBytes);
    Ed25519::derivePublicKey(publicKeyBytes, privateKeyBytes);
    return preferences.putBytes(privateKeyKey, privateKeyBytes, sizeof(privateKeyBytes)) == sizeof(privateKeyBytes)
        && preferences.putBytes(publicKeyKey, publicKeyBytes, sizeof(publicKeyBytes)) == sizeof(publicKeyBytes);
}

const uint8_t *Identity::privateKey() const { return ready ? privateKeyBytes : nullptr; }
const uint8_t *Identity::publicKey() const { return ready ? publicKeyBytes : nullptr; }
bool Identity::isProvisioned() const { return provisioning.isProvisioned(); }
bool Identity::isTlsProvisioned() const { return provisioning.isTlsProvisioned(); }
bool Identity::markProvisioned() { return ready && provisioning.markProvisioned(); }
bool Identity::markTlsProvisioned() { return ready && provisioning.markTlsProvisioned(); }

bool Identity::read(uint8_t &value, bool &found) {
    found = preferences.isKey(provisionedKey);
    value = found ? preferences.getUChar(provisionedKey, 0) : 0;
    return true;
}

bool Identity::write(uint8_t value) {
    return preferences.putUChar(provisionedKey, value) == sizeof(value);
}

void Identity::printPublicIdentity() const {
    Serial.printf("[IDENTITY] Device ID: %s\n", Config::deviceId);
    Serial.printf("[IDENTITY] Meter ID: %llu\n", Config::meterId);
    Serial.print("[IDENTITY] Public key: 0x");
    for (uint8_t byte : publicKeyBytes) Serial.printf("%02x", byte);
    Serial.println();
}

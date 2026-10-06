#pragma once

#include <stdint.h>
#include "provisioning_state.h"

class Identity : private ProvisioningStateStorage {
public:
    bool begin();
    const uint8_t *privateKey() const;
    const uint8_t *publicKey() const;
    bool isProvisioned() const;
    bool isTlsProvisioned() const;
    bool markProvisioned();
    bool markTlsProvisioned();
    void printPublicIdentity() const;

private:
    bool read(uint8_t &value, bool &found) override;
    bool write(uint8_t value) override;
    bool load();
    bool generateAndStore();
    uint8_t privateKeyBytes[32] = {};
    uint8_t publicKeyBytes[32] = {};
    ProvisioningState provisioning;
    bool ready = false;
};

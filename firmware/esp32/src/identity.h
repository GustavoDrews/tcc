#pragma once

#include <stdint.h>

class Identity {
public:
    bool begin();
    const uint8_t *privateKey() const;
    const uint8_t *publicKey() const;
    void printPublicIdentity() const;

private:
    bool load();
    bool generateAndStore();
    uint8_t privateKeyBytes[32] = {};
    uint8_t publicKeyBytes[32] = {};
    bool ready = false;
};

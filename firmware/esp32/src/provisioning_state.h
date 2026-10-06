#pragma once

#include <stdint.h>

enum class ProvisioningStatus : uint8_t {
    UNPROVISIONED = 0,
    PROVISIONED = 1,
    TLS_PROVISIONED = 2,
};

class ProvisioningStateStorage {
public:
    virtual ~ProvisioningStateStorage() = default;
    virtual bool read(uint8_t &value, bool &found) = 0;
    virtual bool write(uint8_t value) = 0;
};

class ProvisioningState {
public:
    bool begin(ProvisioningStateStorage &storage);
    bool markProvisioned();
    bool markTlsProvisioned();
    bool isReady() const;
    bool isProvisioned() const;
    bool isTlsProvisioned() const;

private:
    ProvisioningStateStorage *storage = nullptr;
    ProvisioningStatus status = ProvisioningStatus::UNPROVISIONED;
    bool ready = false;
};

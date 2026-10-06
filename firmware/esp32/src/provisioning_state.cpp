#include "provisioning_state.h"

bool ProvisioningState::begin(ProvisioningStateStorage &storageValue) {
    uint8_t storedValue = 0;
    bool found = false;
    if (!storageValue.read(storedValue, found)) return false;
    if (found && storedValue > static_cast<uint8_t>(ProvisioningStatus::TLS_PROVISIONED)) return false;

    storage = &storageValue;
    status = found ? static_cast<ProvisioningStatus>(storedValue) : ProvisioningStatus::UNPROVISIONED;
    ready = true;
    return true;
}

bool ProvisioningState::markProvisioned() {
    if (!ready || storage == nullptr) return false;
    if (status != ProvisioningStatus::UNPROVISIONED) return true;
    if (!storage->write(static_cast<uint8_t>(ProvisioningStatus::PROVISIONED))) return false;
    status = ProvisioningStatus::PROVISIONED;
    return true;
}

bool ProvisioningState::markTlsProvisioned() {
    if (!ready || storage == nullptr || status == ProvisioningStatus::UNPROVISIONED) return false;
    if (status == ProvisioningStatus::TLS_PROVISIONED) return true;
    if (!storage->write(static_cast<uint8_t>(ProvisioningStatus::TLS_PROVISIONED))) return false;
    status = ProvisioningStatus::TLS_PROVISIONED;
    return true;
}

bool ProvisioningState::isReady() const { return ready; }

bool ProvisioningState::isProvisioned() const {
    return ready && status != ProvisioningStatus::UNPROVISIONED;
}

bool ProvisioningState::isTlsProvisioned() const {
    return ready && status == ProvisioningStatus::TLS_PROVISIONED;
}

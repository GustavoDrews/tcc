#pragma once

#include <stdint.h>

/// Estado persistido do provisionamento: chave Ed25519 aceita on-chain (PROVISIONED) e, depois, certificado
/// mTLS instalado (TLS_PROVISIONED). Só avança; nunca volta.
enum class ProvisioningStatus : uint8_t {
    UNPROVISIONED = 0,
    PROVISIONED = 1,
    TLS_PROVISIONED = 2,
};

/// Armazenamento do estado (NVS no dispositivo, fake nos testes nativos).
class ProvisioningStateStorage {
public:
    virtual ~ProvisioningStateStorage() = default;
    virtual bool read(uint8_t &value, bool &found) = 0;
    virtual bool write(uint8_t value) = 0;
};

/// Máquina de estados UNPROVISIONED -> PROVISIONED -> TLS_PROVISIONED; begin() rejeita valores desconhecidos.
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

#pragma once

#include <stdint.h>
#include "provisioning_state.h"

/// Identidade Ed25519 do dispositivo, persistida no namespace NVS "identity".
///
/// begin() gera o par de chaves na primeira execução; se o estado já é PROVISIONED e a chave sumiu, falha em vez
/// de gerar outra (a chave pública on-chain não pode mudar). A chave privada nunca é impressa nem transmitida.
class Identity : private ProvisioningStateStorage {
public:
    bool begin();
    const uint8_t *privateKey() const;
    const uint8_t *publicKey() const;
    bool isProvisioned() const;
    bool isTlsProvisioned() const;
    bool markProvisioned();
    bool markTlsProvisioned();
    /// Imprime deviceId, meterId e a chave pública (nunca a privada).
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

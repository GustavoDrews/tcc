#pragma once

#include <stdint.h>
#include "estado_provisionamento.h"

/// Identidade Ed25519 do dispositivo, no namespace NVS "identidade". iniciar() gera o par na primeira vez; se o
/// estado já é PROVISIONADO e a chave sumiu, falha em vez de gerar outra, porque a chave on-chain não muda. A chave
/// privada nunca é impressa nem transmitida.
class Identidade : private ArmazenamentoEstadoProvisionamento {
public:
    bool iniciar();
    const uint8_t *chavePrivada() const;
    const uint8_t *chavePublica() const;
    bool isProvisionado() const;
    bool isTlsProvisionado() const;
    bool marcarProvisionado();
    bool marcarTlsProvisionado();
    /// idDispositivo, idMedidor e a chave pública; nunca a privada.
    void imprimirIdentidadePublica() const;

private:
    bool ler(uint8_t &valor, bool &encontrado) override;
    bool gravar(uint8_t valor) override;
    bool carregar();
    bool gerarEGravar();
    uint8_t bytesChavePrivada_[32] = {};
    uint8_t bytesChavePublica_[32] = {};
    EstadoProvisionamento provisionamento_;
    bool pronta_ = false;
};

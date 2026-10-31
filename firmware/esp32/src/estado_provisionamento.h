#pragma once

#include <stdint.h>

/// Só avança: chave Ed25519 aceita on-chain (PROVISIONADO) e depois certificado mTLS instalado (TLS_PROVISIONADO).
enum class SituacaoProvisionamento : uint8_t {
    NAO_PROVISIONADO = 0,
    PROVISIONADO = 1,
    TLS_PROVISIONADO = 2,
};

/// NVS no dispositivo, falso nos testes nativos.
class ArmazenamentoEstadoProvisionamento {
public:
    virtual ~ArmazenamentoEstadoProvisionamento() = default;
    virtual bool ler(uint8_t &valor, bool &encontrado) = 0;
    virtual bool gravar(uint8_t valor) = 0;
};

/// NAO_PROVISIONADO -> PROVISIONADO -> TLS_PROVISIONADO; iniciar() recusa valor desconhecido.
class EstadoProvisionamento {
public:
    bool iniciar(ArmazenamentoEstadoProvisionamento &armazenamento);
    bool marcarProvisionado();
    bool marcarTlsProvisionado();
    bool isPronto() const;
    bool isProvisionado() const;
    bool isTlsProvisionado() const;

private:
    ArmazenamentoEstadoProvisionamento *armazenamento_ = nullptr;
    SituacaoProvisionamento situacao_ = SituacaoProvisionamento::NAO_PROVISIONADO;
    bool pronto_ = false;
};

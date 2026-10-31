#include "estado_provisionamento.h"

bool EstadoProvisionamento::iniciar(ArmazenamentoEstadoProvisionamento &armazenamento) {
    uint8_t valorGravado = 0;
    bool encontrado = false;
    if (!armazenamento.ler(valorGravado, encontrado)) return false;
    if (encontrado && valorGravado > static_cast<uint8_t>(SituacaoProvisionamento::TLS_PROVISIONADO)) return false;

    armazenamento_ = &armazenamento;
    situacao_ = encontrado ? static_cast<SituacaoProvisionamento>(valorGravado) : SituacaoProvisionamento::NAO_PROVISIONADO;
    pronto_ = true;
    return true;
}

bool EstadoProvisionamento::marcarProvisionado() {
    if (!pronto_ || armazenamento_ == nullptr) return false;
    if (situacao_ != SituacaoProvisionamento::NAO_PROVISIONADO) return true;
    if (!armazenamento_->gravar(static_cast<uint8_t>(SituacaoProvisionamento::PROVISIONADO))) return false;
    situacao_ = SituacaoProvisionamento::PROVISIONADO;
    return true;
}

bool EstadoProvisionamento::marcarTlsProvisionado() {
    if (!pronto_ || armazenamento_ == nullptr || situacao_ == SituacaoProvisionamento::NAO_PROVISIONADO) return false;
    if (situacao_ == SituacaoProvisionamento::TLS_PROVISIONADO) return true;
    if (!armazenamento_->gravar(static_cast<uint8_t>(SituacaoProvisionamento::TLS_PROVISIONADO))) return false;
    situacao_ = SituacaoProvisionamento::TLS_PROVISIONADO;
    return true;
}

bool EstadoProvisionamento::isPronto() const { return pronto_; }

bool EstadoProvisionamento::isProvisionado() const {
    return pronto_ && situacao_ != SituacaoProvisionamento::NAO_PROVISIONADO;
}

bool EstadoProvisionamento::isTlsProvisionado() const {
    return pronto_ && situacao_ == SituacaoProvisionamento::TLS_PROVISIONADO;
}

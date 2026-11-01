#pragma once

#include <stdint.h>

#include "agendador_envio.h"

// Regra pura, também usada pelos testes nativos: sempre cresce e nunca dá a volta.
inline bool proximaSequenciaApos(uint64_t atual, uint64_t &proxima) {
    if (atual == UINT64_MAX) return false;
    proxima = atual + 1;
    return true;
}

// Namespace NVS "energia": sequência, contador de energia, último envio e estado do aviso de violação.
class ArmazenamentoSequencia final : public ArmazenamentoEstadoEnvio {
public:
    bool iniciar();
    /// Grava e devolve a próxima sequência antes do uso; false se a NVS falhar ou a sequência acabar.
    bool reservarProxima(uint64_t &sequencia);

    bool carregarEstadoEnvio(EstadoEnvio &estado) override;
    bool gravarEnergiaMilliWh(uint64_t energiaMilliWh) override;
    bool gravarUltimoEnvioEm(uint64_t epoch) override;
    bool gravarViolacao(bool pendente, bool confirmada) override;

private:
    bool pronto_ = false;
};

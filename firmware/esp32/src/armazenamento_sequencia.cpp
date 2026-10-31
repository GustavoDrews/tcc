#include "armazenamento_sequencia.h"

#include <Preferences.h>

namespace {
Preferences preferencias;
constexpr char nomeNamespace[] = "energia";
constexpr char chaveSequencia[] = "sequencia";
constexpr char chaveEnergia[] = "energiaMilliWh";
constexpr char chaveUltimoEnvio[] = "ultimoEnvioEm";
constexpr char chaveViolacaoPendente[] = "violacaoPend";
constexpr char chaveViolacaoConfirmada[] = "violacaoConf";

bool gravarBool(const char *chave, bool valor) {
    return preferencias.putBool(chave, valor) == sizeof(uint8_t);
}
}

bool ArmazenamentoSequencia::iniciar() {
    pronto_ = preferencias.begin(nomeNamespace, false);
    return pronto_;
}

bool ArmazenamentoSequencia::reservarProxima(uint64_t &sequencia) {
    if (!pronto_) return false;
    uint64_t proxima;
    if (!proximaSequenciaApos(preferencias.getULong64(chaveSequencia, 0), proxima)) return false;
    // Reservada antes do uso: reiniciar depois do envio nunca reaproveita esta sequência.
    if (preferencias.putULong64(chaveSequencia, proxima) != sizeof(proxima)) return false;
    sequencia = proxima;
    return true;
}

bool ArmazenamentoSequencia::carregarEstadoEnvio(EstadoEnvio &estado) {
    if (!pronto_) return false;
    estado.energiaMilliWh = preferencias.getULong64(chaveEnergia, 0);
    estado.ultimoEnvioEmEpoch = preferencias.getULong64(chaveUltimoEnvio, 0);
    estado.violacaoPendente = preferencias.getBool(chaveViolacaoPendente, false);
    estado.violacaoConfirmada = preferencias.getBool(chaveViolacaoConfirmada, false);
    return true;
}

bool ArmazenamentoSequencia::gravarEnergiaMilliWh(uint64_t energiaMilliWh) {
    return pronto_ && preferencias.putULong64(chaveEnergia, energiaMilliWh) == sizeof(energiaMilliWh);
}

bool ArmazenamentoSequencia::gravarUltimoEnvioEm(uint64_t epoch) {
    return pronto_ && preferencias.putULong64(chaveUltimoEnvio, epoch) == sizeof(epoch);
}

bool ArmazenamentoSequencia::gravarViolacao(bool pendente, bool confirmada) {
    if (!pronto_) return false;
    // `confirmada` primeiro: faltar energia entre as duas gravações só deixa um aviso pendente redundante.
    return gravarBool(chaveViolacaoConfirmada, confirmada) && gravarBool(chaveViolacaoPendente, pendente);
}

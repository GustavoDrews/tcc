#include "agendador_envio.h"

#include <cmath>

namespace TempoEnvio {

bool passouMs(uint32_t agoraMs, uint32_t ultimoMs, uint32_t intervaloMs) {
    return static_cast<uint32_t>(agoraMs - ultimoMs) >= intervaloMs;
}

bool periodoVencido(uint64_t agoraEpoch, uint64_t ultimoEpoch, uint64_t intervaloSegundos) {
    if (ultimoEpoch == 0) return true;
    if (agoraEpoch < ultimoEpoch) return false;
    return agoraEpoch - ultimoEpoch >= intervaloSegundos;
}

bool isBordaSubidaViolacao(bool violacaoLocal, bool violacaoPendente, bool violacaoConfirmada) {
    return violacaoLocal && !violacaoPendente && !violacaoConfirmada;
}

}

namespace {

bool chegou(uint32_t agoraMs, uint32_t momentoMs) {
    return static_cast<int32_t>(agoraMs - momentoMs) >= 0;
}

}

ResultadoEnvio classificarCodigoOracle(int codigoHttp) {
    if (codigoHttp >= 200 && codigoHttp < 300) return ResultadoEnvio::Confirmado;
    if (codigoHttp >= 400 && codigoHttp < 500) return ResultadoEnvio::Recusado;
    return ResultadoEnvio::Transitorio;
}

AgendadorEnvio::AgendadorEnvio(ArmazenamentoEstadoEnvio &armazenamento, const ConfigAgendadorEnvio &config)
    : armazenamento_(armazenamento), config_(config) {}

bool AgendadorEnvio::iniciar(uint32_t agoraMs) {
    EstadoEnvio carregado = {};
    if (!armazenamento_.carregarEstadoEnvio(carregado)) return false;
    estado_ = carregado;
    energia_ = CalculoSensores::AcumuladorEnergia();
    energia_.retomar(static_cast<double>(estado_.energiaMilliWh) / 1000.0);
    ultimaGravacaoMs_ = agoraMs;
    proximaTentativaMs_ = agoraMs;
    pendente_ = false;
    return true;
}

uint64_t AgendadorEnvio::intervaloEnvioSegundos() const {
    return config_.intervaloEnvioSegundos;
}

void AgendadorEnvio::adicionarEnergia(double potenciaW, double horasDecorridas) {
    if (potenciaW > 0.0) energia_.adicionar(potenciaW, horasDecorridas);
}

void AgendadorEnvio::atender(uint32_t agoraMs, uint64_t epoch, bool violacaoLocal, EnviadorLeitura &enviador) {
    observarViolacao(violacaoLocal);
    gravarEnergiaSeVencido(agoraMs);
    if (epoch == 0) return;

    if (pendente_) {
        if (!chegou(agoraMs, proximaTentativaMs_)) return;
        onResultadoEnvio(classificarCodigoOracle(enviador.enviar()), agoraMs);
        return;
    }

    const MotivoEnvio motivo = proximoMotivo(agoraMs, epoch);
    if (motivo == MotivoEnvio::Nenhum) return;

    const uint64_t energiaWh = energiaWhParaEnviar();
    const bool violacao = violacaoParaEnviar(violacaoLocal);
    // O contador gravado nunca pode ficar abaixo de um valor já enviado, senão depois de reiniciar o próximo regride.
    if (!gravarEnergia() || !enviador.preparar(epoch, energiaWh, violacao)) {
        proximaTentativaMs_ = agoraMs + config_.reenvioTransitorioMs;
        return;
    }
    pendente_ = true;
    motivoPendente_ = motivo;
    violacaoPendenteEnvio_ = violacao;
    epochPendente_ = epoch;
    onResultadoEnvio(classificarCodigoOracle(enviador.enviar()), agoraMs);
}

double AgendadorEnvio::energiaWh() const {
    return energia_.energiaWh();
}

uint64_t AgendadorEnvio::energiaWhParaEnviar() const {
    // floor é monotônico: contador crescente nunca sai menor por arredondamento.
    return static_cast<uint64_t>(std::floor(energia_.energiaWh()));
}

uint64_t AgendadorEnvio::energiaMilliWhGravada() const {
    return estado_.energiaMilliWh;
}

bool AgendadorEnvio::violacaoParaEnviar(bool violacaoLocal) const {
    return violacaoLocal || estado_.violacaoPendente || estado_.violacaoConfirmada;
}

bool AgendadorEnvio::limparViolacaoConfirmada() {
    // Um aviso ainda não entregue não é apagado: ele é uma violação nova.
    if (!estado_.violacaoConfirmada || estado_.violacaoPendente) return false;
    estado_.violacaoConfirmada = false;
    armazenamento_.gravarViolacao(false, false);
    return true;
}

bool AgendadorEnvio::hasPayloadPendente() const {
    return pendente_;
}

const EstadoEnvio &AgendadorEnvio::estado() const {
    return estado_;
}

void AgendadorEnvio::observarViolacao(bool violacaoLocal) {
    if (!TempoEnvio::isBordaSubidaViolacao(violacaoLocal, estado_.violacaoPendente, estado_.violacaoConfirmada)) return;
    // Grava antes de qualquer tentativa de rede; se a gravação falhar, fica na RAM e ainda é enviada.
    estado_.violacaoPendente = true;
    armazenamento_.gravarViolacao(true, estado_.violacaoConfirmada);
}

void AgendadorEnvio::gravarEnergiaSeVencido(uint32_t agoraMs) {
    if (!TempoEnvio::passouMs(agoraMs, ultimaGravacaoMs_, config_.intervaloGravacaoMs)) return;
    if (gravarEnergia()) ultimaGravacaoMs_ = agoraMs;
}

bool AgendadorEnvio::gravarEnergia() {
    const uint64_t milliWh = static_cast<uint64_t>(std::floor(energia_.energiaWh() * 1000.0));
    if (milliWh == estado_.energiaMilliWh) return true;
    if (!armazenamento_.gravarEnergiaMilliWh(milliWh)) return false;
    estado_.energiaMilliWh = milliWh;
    return true;
}

MotivoEnvio AgendadorEnvio::proximoMotivo(uint32_t agoraMs, uint64_t epoch) const {
    if (!chegou(agoraMs, proximaTentativaMs_)) return MotivoEnvio::Nenhum;
    if (estado_.violacaoPendente && !estado_.violacaoConfirmada) return MotivoEnvio::Violacao;
    if (TempoEnvio::periodoVencido(epoch, estado_.ultimoEnvioEmEpoch, config_.intervaloEnvioSegundos)) {
        return MotivoEnvio::Programado;
    }
    return MotivoEnvio::Nenhum;
}

void AgendadorEnvio::onResultadoEnvio(ResultadoEnvio resultado, uint32_t agoraMs) {
    if (resultado == ResultadoEnvio::Transitorio) {
        proximaTentativaMs_ = agoraMs + config_.reenvioTransitorioMs;
        return;
    }

    pendente_ = false;
    if (resultado == ResultadoEnvio::Recusado) {
        // Descarta este payload; depois da espera monta um novo, com outra sequência e dados.
        proximaTentativaMs_ = agoraMs + config_.reenvioRecusadoMs;
        return;
    }

    proximaTentativaMs_ = agoraMs;
    if (violacaoPendenteEnvio_ && !estado_.violacaoConfirmada) {
        estado_.violacaoConfirmada = true;
        estado_.violacaoPendente = false;
        armazenamento_.gravarViolacao(false, true);
    }
    // O envio da violação é uma leitura extra e não mexe na cadência programada.
    if (motivoPendente_ == MotivoEnvio::Programado) {
        // A RAM avança mesmo se a gravação falhar, então este boot nunca envia o mesmo período duas vezes.
        estado_.ultimoEnvioEmEpoch = epochPendente_;
        armazenamento_.gravarUltimoEnvioEm(epochPendente_);
    }
}

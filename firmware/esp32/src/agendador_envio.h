#pragma once

#include <stdint.h>

#include "calculo_sensores.h"

// Sem dependência do Arduino, para `pio test -e native` exercitar o mesmo código do dispositivo.
namespace TempoEnvio {
// Seguro contra o estouro de millis(): verdadeiro quando intervaloMs passou desde ultimoMs.
bool passouMs(uint32_t agoraMs, uint32_t ultimoMs, uint32_t intervaloMs);
// Período pelo relógio de parede (epoch do NTP). O primeiro envio (ultimoEpoch == 0) é imediato; relógio que voltou
// não dispara.
bool periodoVencido(uint64_t agoraEpoch, uint64_t ultimoEpoch, uint64_t intervaloSegundos);
// Só a primeira vez é aviso novo; depois disso a violação fica travada on-chain até a distribuidora regularizar.
bool isBordaSubidaViolacao(bool violacaoLocal, bool violacaoPendente, bool violacaoConfirmada);
}

enum class ResultadoEnvio { Confirmado, Transitorio, Recusado };

// 2xx = confirmado on-chain (inclusive "ja-registrada"); 4xx = recusa definitiva deste payload; o resto (5xx,
// timeout, falha de TLS ou rede, resposta ilegível) = desconhecido, reenviar o mesmo payload.
ResultadoEnvio classificarCodigoOracle(int codigoHttp);

enum class MotivoEnvio { Nenhum, Programado, Violacao };

/// Persistido entre reinícios: contador em mWh, último envio programado e aviso de violação.
struct EstadoEnvio {
    uint64_t energiaMilliWh;
    uint64_t ultimoEnvioEmEpoch;
    bool violacaoPendente;
    bool violacaoConfirmada;
};

class ArmazenamentoEstadoEnvio {
public:
    virtual ~ArmazenamentoEstadoEnvio() = default;
    virtual bool carregarEstadoEnvio(EstadoEnvio &estado) = 0;
    virtual bool gravarEnergiaMilliWh(uint64_t energiaMilliWh) = 0;
    virtual bool gravarUltimoEnvioEm(uint64_t epoch) = 0;
    // Grava `confirmada` antes de `pendente`, então faltar energia entre as duas só causa um envio redundante.
    virtual bool gravarViolacao(bool pendente, bool confirmada) = 0;
};

class EnviadorLeitura {
public:
    virtual ~EnviadorLeitura() = default;
    // Reserva uma sequência nova, monta e assina o payload, que fica guardado enquanto o resultado for Transitorio.
    virtual bool preparar(uint64_t epoch, uint64_t energiaWh, bool violacaoDetectada) = 0;
    // Envia o payload preparado (primeira vez ou reenvio); devolve o código HTTP do Oracle ou um erro negativo.
    virtual int enviar() = 0;
};

struct ConfigAgendadorEnvio {
    uint32_t intervaloGravacaoMs;
    uint64_t intervaloEnvioSegundos;
    uint32_t reenvioTransitorioMs;
    uint32_t reenvioRecusadoMs;
};

/// Decide quando enviar a leitura consolidada (período, violação, reenvio) e cuida do contador de energia.
class AgendadorEnvio {
public:
    AgendadorEnvio(ArmazenamentoEstadoEnvio &armazenamento, const ConfigAgendadorEnvio &config);

    // Restaura o contador, o último envio e o estado da violação.
    bool iniciar(uint32_t agoraMs);
    // Lado da medição: só potência ativa positiva soma no contador.
    void adicionarEnergia(double potenciaW, double horasDecorridas);
    // Lado da comunicação. epoch == 0 = ainda sem hora de parede, nada é enviado.
    void atender(uint32_t agoraMs, uint64_t epoch, bool violacaoLocal, EnviadorLeitura &enviador);

    uint64_t intervaloEnvioSegundos() const;
    double energiaWh() const;
    uint64_t energiaWhParaEnviar() const;
    uint64_t energiaMilliWhGravada() const;
    bool violacaoParaEnviar(bool violacaoLocal) const;
    // A trava foi liberada on-chain (regularizarViolacao depois da vistoria): esquece a violação já confirmada.
    bool limparViolacaoConfirmada();
    bool hasPayloadPendente() const;
    const EstadoEnvio &estado() const;

private:
    void observarViolacao(bool violacaoLocal);
    void gravarEnergiaSeVencido(uint32_t agoraMs);
    bool gravarEnergia();
    MotivoEnvio proximoMotivo(uint32_t agoraMs, uint64_t epoch) const;
    void onResultadoEnvio(ResultadoEnvio resultado, uint32_t agoraMs);

    ArmazenamentoEstadoEnvio &armazenamento_;
    ConfigAgendadorEnvio config_;
    CalculoSensores::AcumuladorEnergia energia_;
    EstadoEnvio estado_ = {};
    uint32_t ultimaGravacaoMs_ = 0;
    uint32_t proximaTentativaMs_ = 0;
    bool pendente_ = false;
    MotivoEnvio motivoPendente_ = MotivoEnvio::Nenhum;
    bool violacaoPendenteEnvio_ = false;
    uint64_t epochPendente_ = 0;
};

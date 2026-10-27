#pragma once

#include <stdint.h>

#include "sensor_math.h"

// Lógica de agendamento pura (sem dependência do Arduino), para que `pio test -e native` exercite o mesmo código do dispositivo.
namespace ReportTiming {
// Seguro contra o estouro de millis(): verdadeiro quando intervalMs passou desde lastAtMs.
bool elapsedMs(uint32_t nowMs, uint32_t lastAtMs, uint32_t intervalMs);
// Período pelo relógio de parede (epoch NTP). O primeiro envio (lastAtEpoch == 0) é imediato; relógio que voltou não dispara.
bool periodDue(uint64_t nowEpoch, uint64_t lastAtEpoch, uint64_t intervalSeconds);
// Uma notificação de tamper só é nova na primeira vez; depois disso o flag on-chain fica travado até a distribuidora regularizar.
bool isTamperRisingEdge(bool localTamper, bool tamperPending, bool tamperConfirmed);
// Mesmos limites de EnergyRegistry.setMeterReportInterval; 0 ou qualquer valor fora deles mantém o padrão compilado.
constexpr uint64_t minRemoteIntervalSeconds = 60;
constexpr uint64_t maxRemoteIntervalSeconds = 7 * 86400;
uint64_t effectiveIntervalSeconds(uint64_t remoteSeconds, uint64_t defaultSeconds);
}

/// Resultado de um envio ao Oracle, derivado do status HTTP por classifyOracleStatus.
enum class SendOutcome { Confirmed, Transient, Rejected };

// 2xx = confirmado on-chain (inclusive "already recorded"); 4xx = rejeição definitiva deste payload;
// qualquer outro (5xx, timeout, falha de TLS ou rede, resposta ilegível) = desconhecido, reenviar o mesmo payload.
SendOutcome classifyOracleStatus(int httpStatus);

enum class ReportReason { None, Scheduled, Tamper };

/// Estado persistido entre reinícios: contador em mWh, último envio programado e notificação de tamper.
struct ReportState {
    uint64_t energyMilliWh;
    uint64_t lastReportAtEpoch;
    bool tamperPending;
    bool tamperConfirmed;
};

class ReportStateStorage {
public:
    virtual ~ReportStateStorage() = default;
    virtual bool loadReportState(ReportState &state) = 0;
    virtual bool saveEnergyMilliWh(uint64_t energyMilliWh) = 0;
    virtual bool saveLastReportAt(uint64_t epoch) = 0;
    // Implementações gravam `confirmed` antes de `pending`, então uma queda de energia entre as duas só causa um envio redundante.
    virtual bool saveTamper(bool pending, bool confirmed) = 0;
};

class ReadingSender {
public:
    virtual ~ReadingSender() = default;
    // Reserva uma nova sequence, monta e assina o payload. Ele é mantido até o resultado deixar de ser Transient.
    virtual bool prepare(uint64_t epoch, uint64_t energyWh, bool tamperDetected) = 0;
    // Envia o payload preparado (primeira tentativa ou reenvio) e retorna o status HTTP do Oracle ou um erro negativo.
    virtual int send() = 0;
};

struct ReportSchedulerConfig {
    uint32_t checkpointIntervalMs;
    uint64_t reportIntervalSeconds;
    uint32_t transientRetryMs;
    uint32_t rejectedRetryMs;
};

/// Decide quando enviar a leitura consolidada (período, tamper, reenvio) e mantém o contador de energia.
/// Não depende do Arduino; é exercitado pelos testes nativos de test_scheduler.
class ReportScheduler {
public:
    ReportScheduler(ReportStateStorage &storage, const ReportSchedulerConfig &config);

    // Restaura o contador, o agendamento e o estado de tamper persistidos.
    bool begin(uint32_t nowMs);
    // Lado da medição: só potência ativa positiva incrementa o contador cumulativo.
    void addEnergy(double powerW, double deltaTimeHours);
    // Lado da comunicação. epoch == 0 significa que ainda não há hora de parede (nenhum envio é tentado).
    void service(uint32_t nowMs, uint64_t epoch, bool localTamper, ReadingSender &sender);

    // Persiste o contador agora (antes de um reinício planejado, como a instalação OTA); false se a gravação na NVS falhar.
    bool checkpointNow();
    // Período de envio definido remotamente pela distribuidora; vale a partir da próxima verificação.
    void setReportIntervalSeconds(uint64_t seconds);
    uint64_t reportIntervalSeconds() const;
    double energyWh() const;
    uint64_t energyWhToReport() const;
    uint64_t persistedEnergyMilliWh() const;
    bool tamperToReport(bool localTamper) const;
    // Latch liberado on-chain (clearTamper após vistoria): esquece o tamper já confirmado. Retorna true se limpou.
    bool clearConfirmedTamper();
    bool hasPendingPayload() const;
    const ReportState &state() const;

private:
    void observeTamper(bool localTamper);
    void checkpointIfDue(uint32_t nowMs);
    bool persistEnergy();
    ReportReason nextReason(uint32_t nowMs, uint64_t epoch) const;
    void onSendResult(SendOutcome outcome, uint32_t nowMs);

    ReportStateStorage &storage_;
    ReportSchedulerConfig config_;
    SensorMath::EnergyAccumulator energy_;
    ReportState state_ = {};
    uint32_t lastCheckpointMs_ = 0;
    uint32_t nextAttemptAtMs_ = 0;
    bool pending_ = false;
    ReportReason pendingReason_ = ReportReason::None;
    bool pendingTamper_ = false;
    uint64_t pendingEpoch_ = 0;
};

#include "report_scheduler.h"

#include <cmath>

namespace ReportTiming {

bool elapsedMs(uint32_t nowMs, uint32_t lastAtMs, uint32_t intervalMs) {
    return static_cast<uint32_t>(nowMs - lastAtMs) >= intervalMs;
}

bool periodDue(uint64_t nowEpoch, uint64_t lastAtEpoch, uint64_t intervalSeconds) {
    if (lastAtEpoch == 0) return true;
    if (nowEpoch < lastAtEpoch) return false;
    return nowEpoch - lastAtEpoch >= intervalSeconds;
}

bool isTamperRisingEdge(bool localTamper, bool tamperPending, bool tamperConfirmed) {
    return localTamper && !tamperPending && !tamperConfirmed;
}

uint64_t effectiveIntervalSeconds(uint64_t remoteSeconds, uint64_t defaultSeconds) {
    if (remoteSeconds < minRemoteIntervalSeconds || remoteSeconds > maxRemoteIntervalSeconds) return defaultSeconds;
    return remoteSeconds;
}

}

namespace {

bool reached(uint32_t nowMs, uint32_t atMs) {
    return static_cast<int32_t>(nowMs - atMs) >= 0;
}

}

SendOutcome classifyOracleStatus(int httpStatus) {
    if (httpStatus >= 200 && httpStatus < 300) return SendOutcome::Confirmed;
    if (httpStatus >= 400 && httpStatus < 500) return SendOutcome::Rejected;
    return SendOutcome::Transient;
}

ReportScheduler::ReportScheduler(ReportStateStorage &storage, const ReportSchedulerConfig &config)
    : storage_(storage), config_(config) {}

bool ReportScheduler::begin(uint32_t nowMs) {
    ReportState loaded = {};
    if (!storage_.loadReportState(loaded)) return false;
    state_ = loaded;
    energy_ = SensorMath::EnergyAccumulator();
    energy_.seed(static_cast<double>(state_.energyMilliWh) / 1000.0);
    lastCheckpointMs_ = nowMs;
    nextAttemptAtMs_ = nowMs;
    pending_ = false;
    return true;
}

void ReportScheduler::setReportIntervalSeconds(uint64_t seconds) {
    config_.reportIntervalSeconds = seconds;
}

uint64_t ReportScheduler::reportIntervalSeconds() const {
    return config_.reportIntervalSeconds;
}

void ReportScheduler::addEnergy(double powerW, double deltaTimeHours) {
    if (powerW > 0.0) energy_.add(powerW, deltaTimeHours);
}

void ReportScheduler::service(uint32_t nowMs, uint64_t epoch, bool localTamper, ReadingSender &sender) {
    observeTamper(localTamper);
    checkpointIfDue(nowMs);
    if (epoch == 0) return;

    if (pending_) {
        if (!reached(nowMs, nextAttemptAtMs_)) return;
        onSendResult(classifyOracleStatus(sender.send()), nowMs);
        return;
    }

    const ReportReason reason = nextReason(nowMs, epoch);
    if (reason == ReportReason::None) return;

    const uint64_t energyWh = energyWhToReport();
    const bool tamper = tamperToReport(localTamper);
    // O contador persistido nunca pode ficar abaixo de um valor já enviado, senão um reinício faria o próximo regredir.
    if (!persistEnergy() || !sender.prepare(epoch, energyWh, tamper)) {
        nextAttemptAtMs_ = nowMs + config_.transientRetryMs;
        return;
    }
    pending_ = true;
    pendingReason_ = reason;
    pendingTamper_ = tamper;
    pendingEpoch_ = epoch;
    onSendResult(classifyOracleStatus(sender.send()), nowMs);
}

double ReportScheduler::energyWh() const {
    return energy_.energyWh();
}

uint64_t ReportScheduler::energyWhToReport() const {
    // floor é monotônico: um contador crescente nunca é reportado menor por causa de arredondamento.
    return static_cast<uint64_t>(std::floor(energy_.energyWh()));
}

uint64_t ReportScheduler::persistedEnergyMilliWh() const {
    return state_.energyMilliWh;
}

bool ReportScheduler::tamperToReport(bool localTamper) const {
    return localTamper || state_.tamperPending || state_.tamperConfirmed;
}

bool ReportScheduler::clearConfirmedTamper() {
    // Uma notificação ainda não entregue não é apagada: ela registra uma violação nova.
    if (!state_.tamperConfirmed || state_.tamperPending) return false;
    state_.tamperConfirmed = false;
    storage_.saveTamper(false, false);
    return true;
}

bool ReportScheduler::hasPendingPayload() const {
    return pending_;
}

const ReportState &ReportScheduler::state() const {
    return state_;
}

void ReportScheduler::observeTamper(bool localTamper) {
    if (!ReportTiming::isTamperRisingEdge(localTamper, state_.tamperPending, state_.tamperConfirmed)) return;
    // Persistido antes de qualquer tentativa de rede; mantido em RAM mesmo se a gravação falhar, para ainda ser reportado.
    state_.tamperPending = true;
    storage_.saveTamper(true, state_.tamperConfirmed);
}

void ReportScheduler::checkpointIfDue(uint32_t nowMs) {
    if (!ReportTiming::elapsedMs(nowMs, lastCheckpointMs_, config_.checkpointIntervalMs)) return;
    if (persistEnergy()) lastCheckpointMs_ = nowMs;
}

bool ReportScheduler::checkpointNow() {
    return persistEnergy();
}

bool ReportScheduler::persistEnergy() {
    const uint64_t milliWh = static_cast<uint64_t>(std::floor(energy_.energyWh() * 1000.0));
    if (milliWh == state_.energyMilliWh) return true;
    if (!storage_.saveEnergyMilliWh(milliWh)) return false;
    state_.energyMilliWh = milliWh;
    return true;
}

ReportReason ReportScheduler::nextReason(uint32_t nowMs, uint64_t epoch) const {
    if (!reached(nowMs, nextAttemptAtMs_)) return ReportReason::None;
    if (state_.tamperPending && !state_.tamperConfirmed) return ReportReason::Tamper;
    if (ReportTiming::periodDue(epoch, state_.lastReportAtEpoch, config_.reportIntervalSeconds)) {
        return ReportReason::Scheduled;
    }
    return ReportReason::None;
}

void ReportScheduler::onSendResult(SendOutcome outcome, uint32_t nowMs) {
    if (outcome == SendOutcome::Transient) {
        nextAttemptAtMs_ = nowMs + config_.transientRetryMs;
        return;
    }

    pending_ = false;
    if (outcome == SendOutcome::Rejected) {
        // Descarta este payload; um novo (nova sequence e dados) é montado após a espera.
        nextAttemptAtMs_ = nowMs + config_.rejectedRetryMs;
        return;
    }

    nextAttemptAtMs_ = nowMs;
    if (pendingTamper_ && !state_.tamperConfirmed) {
        state_.tamperConfirmed = true;
        state_.tamperPending = false;
        storage_.saveTamper(false, true);
    }
    // Um envio de tamper é uma leitura extra: não desloca a cadência programada.
    if (pendingReason_ == ReportReason::Scheduled) {
        // A RAM avança mesmo se a gravação falhar, então este boot nunca reporta o mesmo período duas vezes.
        state_.lastReportAtEpoch = pendingEpoch_;
        storage_.saveLastReportAt(pendingEpoch_);
    }
}

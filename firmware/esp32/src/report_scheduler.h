#pragma once

#include <stdint.h>

#include "sensor_math.h"

// Pure scheduling logic (no Arduino dependency) so `pio test -e native` exercises the same code as the device.
namespace ReportTiming {
// Wrap-safe for millis(): true once intervalMs elapsed since lastAtMs.
bool elapsedMs(uint32_t nowMs, uint32_t lastAtMs, uint32_t intervalMs);
// Wall-clock (NTP epoch) period. The first report (lastAtEpoch == 0) is due at once; a clock that moved back is not due.
bool periodDue(uint64_t nowEpoch, uint64_t lastAtEpoch, uint64_t intervalSeconds);
// A tamper notification is new only the first time; the on-chain flag is latched forever after that.
bool isTamperRisingEdge(bool localTamper, bool tamperPending, bool tamperConfirmed);
// Same bounds as EnergyRegistry.setMeterReportInterval; 0 or anything outside them keeps the compiled default.
constexpr uint64_t minRemoteIntervalSeconds = 60;
constexpr uint64_t maxRemoteIntervalSeconds = 7 * 86400;
uint64_t effectiveIntervalSeconds(uint64_t remoteSeconds, uint64_t defaultSeconds);
}

enum class SendOutcome { Confirmed, Transient, Rejected };

// 2xx = confirmed on-chain (including "already recorded"); 4xx = definitive rejection of this payload;
// anything else (5xx, timeout, TLS or network failure, unreadable reply) = unknown, resend the same payload.
SendOutcome classifyOracleStatus(int httpStatus);

enum class ReportReason { None, Scheduled, Tamper };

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
    // Implementations write `confirmed` before `pending`, so a power loss in between can only cause a redundant report.
    virtual bool saveTamper(bool pending, bool confirmed) = 0;
};

class ReadingSender {
public:
    virtual ~ReadingSender() = default;
    // Reserves a new sequence, builds and signs a payload. It is kept until the outcome is not Transient.
    virtual bool prepare(uint64_t epoch, uint64_t energyWh, bool tamperDetected) = 0;
    // Sends the prepared payload (first attempt or retry) and returns the Oracle HTTP status or a negative error.
    virtual int send() = 0;
};

struct ReportSchedulerConfig {
    uint32_t checkpointIntervalMs;
    uint64_t reportIntervalSeconds;
    uint32_t transientRetryMs;
    uint32_t rejectedRetryMs;
};

class ReportScheduler {
public:
    ReportScheduler(ReportStateStorage &storage, const ReportSchedulerConfig &config);

    // Restores the persisted counter, schedule and tamper state.
    bool begin(uint32_t nowMs);
    // Measurement side: only positive active power increases the cumulative counter.
    void addEnergy(double powerW, double deltaTimeHours);
    // Communication side. epoch == 0 means wall-clock time is not available yet (no report is attempted).
    void service(uint32_t nowMs, uint64_t epoch, bool localTamper, ReadingSender &sender);

    // Persists the counter now (before a planned restart such as an OTA install); false if the NVS write failed.
    bool checkpointNow();
    // Report period set remotely by the distributor; takes effect on the next due check.
    void setReportIntervalSeconds(uint64_t seconds);
    uint64_t reportIntervalSeconds() const;
    double energyWh() const;
    uint64_t energyWhToReport() const;
    uint64_t persistedEnergyMilliWh() const;
    bool tamperToReport(bool localTamper) const;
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

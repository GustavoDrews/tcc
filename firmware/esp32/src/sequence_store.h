#pragma once

#include <stdint.h>

#include "report_scheduler.h"

// Pure rule shared with the native tests: strictly increasing, never wraps.
inline bool nextSequenceAfter(uint64_t current, uint64_t &next) {
    if (current == UINT64_MAX) return false;
    next = current + 1;
    return true;
}

// NVS namespace "energy": sequence, cumulative energy checkpoint, report schedule and tamper notification state.
class SequenceStore final : public ReportStateStorage {
public:
    bool begin();
    bool reserveNext(uint64_t &sequence);

    bool loadReportState(ReportState &state) override;
    bool saveEnergyMilliWh(uint64_t energyMilliWh) override;
    bool saveLastReportAt(uint64_t epoch) override;
    bool saveTamper(bool pending, bool confirmed) override;

private:
    bool ready = false;
};

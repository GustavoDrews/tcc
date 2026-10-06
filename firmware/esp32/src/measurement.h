#pragma once

#include <stdint.h>

struct Measurement {
    uint64_t timestamp;
    uint64_t voltageMv;
    uint64_t currentMa;
    uint64_t activePowerMw;
    uint64_t energyWh;
    uint16_t powerFactor;
    bool tamperDetected;
};

Measurement createSimulatedMeasurement(uint64_t timestamp);

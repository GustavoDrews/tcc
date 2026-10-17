#pragma once

#include "calibration.h"
#include <stdint.h>

struct RawMeasurement {
    uint64_t timestamp;
    double voltageOffsetAdc;
    double currentOffsetAdc;
    double voltageRmsAdc;
    double currentRmsAdc;
    double activePowerRaw;
    double apparentPowerRaw;
    double powerFactorProvisional;
    double energyWhRaw;
    bool tamperDetected;
};

struct Measurement {
    uint64_t timestamp;
    uint64_t voltageMv;
    uint64_t currentMa;
    uint64_t activePowerMw;
    uint64_t energyWh;
    uint16_t powerFactor;
    bool tamperDetected;
};

// Constant simulated load: 220 V x 1 A, power factor 1.0.
constexpr double simulatedActivePowerW = 220.0;

// energyWh comes from the cumulative counter fed with simulatedActivePowerW over real elapsed time.
Measurement createSimulatedMeasurement(uint64_t timestamp, uint64_t energyWh);
bool convertRawMeasurement(const RawMeasurement &raw,
                           const CalibrationConfig &calibration,
                           Measurement &measurement);

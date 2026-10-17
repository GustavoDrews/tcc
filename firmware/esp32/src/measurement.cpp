#include "measurement.h"

#include <cmath>

namespace {

uint64_t toUnsigned(double value) {
    if (value <= 0.0) return 0;
    return static_cast<uint64_t>(std::llround(value));
}

}

Measurement createSimulatedMeasurement(uint64_t timestamp, uint64_t energyWh) {
    return { timestamp, 220000, 1000, toUnsigned(simulatedActivePowerW * 1000.0), energyWh, 1000, false };
}

bool convertRawMeasurement(const RawMeasurement &raw,
                           const CalibrationConfig &calibration,
                           Measurement &measurement) {
    if (!calibration.calibrationValid) return false;

    measurement.timestamp = raw.timestamp;
    measurement.voltageMv = toUnsigned(raw.voltageRmsAdc * calibration.voltageFactor * 1000.0);
    measurement.currentMa = toUnsigned(raw.currentRmsAdc * calibration.currentFactor * 1000.0);
    measurement.activePowerMw = toUnsigned(
        raw.activePowerRaw * calibration.voltageFactor * calibration.currentFactor * 1000.0);
    measurement.energyWh = toUnsigned(
        raw.energyWhRaw * calibration.voltageFactor * calibration.currentFactor);
    double powerFactor = raw.powerFactorProvisional;
    if (powerFactor < 0.0) powerFactor = 0.0;
    if (powerFactor > 1.0) powerFactor = 1.0;
    measurement.powerFactor = static_cast<uint16_t>(std::llround(powerFactor * 1000.0));
    measurement.tamperDetected = raw.tamperDetected;
    return true;
}

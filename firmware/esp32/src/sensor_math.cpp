#include "sensor_math.h"

#include <cmath>

namespace SensorMath {

namespace {

double square(double value) {
    return value * value;
}

}

double mean(const int *samples, std::size_t count) {
    if (samples == nullptr || count == 0) return 0.0;

    double total = 0.0;
    for (std::size_t index = 0; index < count; ++index) {
        total += samples[index];
    }
    return total / static_cast<double>(count);
}

RmsResult calculateRms(const int *samples, std::size_t count, double calibrationFactor) {
    const double offset = mean(samples, count);
    if (samples == nullptr || count == 0) return { offset, 0.0, 0.0 };

    double sumSquares = 0.0;
    for (std::size_t index = 0; index < count; ++index) {
        sumSquares += square(static_cast<double>(samples[index]) - offset);
    }

    const double rmsRaw = std::sqrt(sumSquares / static_cast<double>(count));
    return { offset, rmsRaw, rmsRaw * calibrationFactor };
}

double activePower(const int *voltageSamples,
                   const int *currentSamples,
                   std::size_t count,
                   double voltageOffset,
                   double currentOffset,
                   double voltageCalibrationFactor,
                   double currentCalibrationFactor) {
    if (voltageSamples == nullptr || currentSamples == nullptr || count == 0) return 0.0;

    double sumProducts = 0.0;
    for (std::size_t index = 0; index < count; ++index) {
        const double voltage = static_cast<double>(voltageSamples[index]) - voltageOffset;
        const double current = static_cast<double>(currentSamples[index]) - currentOffset;
        sumProducts += voltage * current;
    }

    return (sumProducts / static_cast<double>(count))
        * voltageCalibrationFactor
        * currentCalibrationFactor;
}

double apparentPower(double voltageRms, double currentRms) {
    return voltageRms * currentRms;
}

double powerFactor(double activePowerW, double apparentPowerVa, double minimumApparentPowerVa) {
    if (std::abs(apparentPowerVa) <= minimumApparentPowerVa) return 0.0;
    return activePowerW / apparentPowerVa;
}

void EnergyAccumulator::add(double powerW, double deltaTimeHours) {
    if (deltaTimeHours > 0.0) accumulatedWh += powerW * deltaTimeHours;
}

void EnergyAccumulator::seed(double initialWh) {
    if (initialWh > 0.0) accumulatedWh = initialWh;
}

double EnergyAccumulator::energyWh() const {
    return accumulatedWh;
}

}

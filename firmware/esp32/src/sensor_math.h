#pragma once

#include <cstddef>

namespace SensorMath {

struct RmsResult {
    double offset;
    double rmsRaw;
    double rms;
};

double mean(const int *samples, std::size_t count);
RmsResult calculateRms(const int *samples, std::size_t count, double calibrationFactor);
double activePower(const int *voltageSamples,
                   const int *currentSamples,
                   std::size_t count,
                   double voltageOffset,
                   double currentOffset,
                   double voltageCalibrationFactor,
                   double currentCalibrationFactor);
double apparentPower(double voltageRms, double currentRms);
double powerFactor(double activePowerW, double apparentPowerVa, double minimumApparentPowerVa);

class EnergyAccumulator {
public:
    void add(double powerW, double deltaTimeHours);
    // Resumes a cumulative counter restored from a checkpoint.
    void seed(double initialWh);
    double energyWh() const;

private:
    double accumulatedWh = 0.0;
};

}

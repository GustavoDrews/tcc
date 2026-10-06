#pragma once

struct CalibrationConfig {
    double voltageFactor;
    double currentFactor;
    bool calibrationValid;
};

inline bool calibrationAllowsRealTransmission(const CalibrationConfig &calibration) {
    return calibration.calibrationValid;
}

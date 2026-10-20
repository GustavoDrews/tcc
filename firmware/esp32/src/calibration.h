#pragma once

/// Fatores de calibração dos sensores e o gate que libera o modo REAL.
/// Enquanto calibrationValid for false (estado atual: calibração pendente), nenhuma leitura REAL é assinada nem enviada.
struct CalibrationConfig {
    double voltageFactor;
    double currentFactor;
    bool calibrationValid;
};

/// Verdadeiro apenas quando a calibração física foi validada explicitamente.
inline bool calibrationAllowsRealTransmission(const CalibrationConfig &calibration) {
    return calibration.calibrationValid;
}

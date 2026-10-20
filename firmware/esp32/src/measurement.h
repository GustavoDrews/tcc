#pragma once

#include "calibration.h"
#include <stdint.h>

/// Valores brutos do ADC e grandezas provisórias, mantidos separados dos campos calibrados de Measurement.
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

/// Leitura em inteiros de mili-unidades (mV, mA, mW), energia em Wh e powerFactor × 1000, como no contrato.
struct Measurement {
    uint64_t timestamp;
    uint64_t voltageMv;
    uint64_t currentMa;
    uint64_t activePowerMw;
    uint64_t energyWh;
    uint16_t powerFactor;
    bool tamperDetected;
};

// Carga simulada constante: 220 V x 1 A, fator de potência 1,0.
constexpr double simulatedActivePowerW = 220.0;

// energyWh vem do contador cumulativo alimentado com simulatedActivePowerW ao longo do tempo real decorrido.
Measurement createSimulatedMeasurement(uint64_t timestamp, uint64_t energyWh);
/// Converte RawMeasurement aplicando os fatores de calibração; retorna false se a calibração não for válida.
bool convertRawMeasurement(const RawMeasurement &raw,
                           const CalibrationConfig &calibration,
                           Measurement &measurement);

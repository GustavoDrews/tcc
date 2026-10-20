#pragma once

#include <cstddef>

namespace SensorMath {

/// Resultado do RMS: offset DC, RMS em unidades de ADC e RMS calibrado.
struct RmsResult {
    double offset;
    double rmsRaw;
    double rms;
};

/// Média das amostras (offset DC do sinal).
double mean(const int *samples, std::size_t count);
/// RMS das amostras após remover o offset, multiplicado pelo fator de calibração.
RmsResult calculateRms(const int *samples, std::size_t count, double calibrationFactor);
/// Potência ativa média (W) a partir das amostras simultâneas de tensão e corrente.
double activePower(const int *voltageSamples,
                   const int *currentSamples,
                   std::size_t count,
                   double voltageOffset,
                   double currentOffset,
                   double voltageCalibrationFactor,
                   double currentCalibrationFactor);
/// Potência aparente (VA) = Vrms × Irms.
double apparentPower(double voltageRms, double currentRms);
/// Fator de potência P/S; 0 quando S está abaixo de minimumApparentPowerVa.
double powerFactor(double activePowerW, double apparentPowerVa, double minimumApparentPowerVa);

/// Acumula potência × tempo em Wh. Não filtra potência negativa: isso é feito em ReportScheduler::addEnergy.
class EnergyAccumulator {
public:
    void add(double powerW, double deltaTimeHours);
    // Retoma um contador cumulativo restaurado de um checkpoint.
    void seed(double initialWh);
    double energyWh() const;

private:
    double accumulatedWh = 0.0;
};

}

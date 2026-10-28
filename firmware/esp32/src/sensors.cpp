#include "sensors.h"

#include "config.h"
#include "sensor_math.h"

#include <Arduino.h>

namespace {
constexpr int adcMaximum = (1 << 12) - 1;

int voltageSamples[Config::sensorSampleCount];
int currentSamples[Config::sensorSampleCount];
SensorMath::EnergyAccumulator energy;
uint32_t lastEnergyUpdateMs = 0;
uint32_t nextReportAtMs = 0;

void collectSamples() {
    const uint32_t sampleIntervalUs = 1000000UL / Config::sensorSampleRateHz;
    uint32_t nextSampleAtUs = micros();

    for (uint32_t index = 0; index < Config::sensorSampleCount; ++index) {
        while (static_cast<int32_t>(micros() - nextSampleAtUs) < 0) {}
        voltageSamples[index] = analogRead(Config::voltageAdcPin);
        currentSamples[index] = analogRead(Config::currentAdcPin);
        nextSampleAtUs += sampleIntervalUs;
    }
}

void findRange(const int *samples, int &minimum, int &maximum) {
    minimum = adcMaximum;
    maximum = 0;
    for (uint32_t index = 0; index < Config::sensorSampleCount; ++index) {
        minimum = min(minimum, samples[index]);
        maximum = max(maximum, samples[index]);
    }
}

bool isClipping(int minimum, int maximum) {
    return minimum <= Config::adcClippingMargin
        || maximum >= adcMaximum - Config::adcClippingMargin;
}

void printReport(const RawMeasurement &measurement,
                 int voltageMinimum,
                 int voltageMaximum,
                 int currentMinimum,
                 int currentMaximum) {
    Serial.println();
    Serial.println("===== SENSOR TEST =====");
    Serial.printf("Voltage offset ADC: %.3f\n", measurement.voltageOffsetAdc);
    Serial.printf("Current offset ADC: %.3f\n", measurement.currentOffsetAdc);
    Serial.printf("Voltage RMS raw: %.3f ADC\n", measurement.voltageRmsAdc);
    Serial.printf("Current RMS raw: %.3f ADC\n", measurement.currentRmsAdc);
    Serial.printf("Voltage RMS: %.3f ADC [RAW/PROVISIONAL]\n", measurement.voltageRmsAdc);
    Serial.printf("Current RMS: %.3f ADC [RAW/PROVISIONAL]\n", measurement.currentRmsAdc);
    Serial.printf("Active Power: %.3f ADC^2 [RAW/PROVISIONAL]\n", measurement.activePowerRaw);
    Serial.printf("Apparent Power: %.3f ADC^2 [RAW/PROVISIONAL]\n", measurement.apparentPowerRaw);
    Serial.printf("Power Factor: %.3f [PROVISIONAL]\n", measurement.powerFactorProvisional);
    Serial.printf("Energy: %.6f ADC^2 h [RAW/PROVISIONAL]\n", measurement.energyWhRaw);
    // Valores com os fatores de config.h: conferência da calibração contra o multímetro.
    Serial.printf("Voltage: %.3f V [CALIBRATED]\n", measurement.voltageRmsAdc * Config::calibration.voltageFactor);
    Serial.printf("Current: %.4f A [CALIBRATED]\n", measurement.currentRmsAdc * Config::calibration.currentFactor);
    Serial.printf("Active Power: %.3f W [CALIBRATED]\n",
                  measurement.activePowerRaw * Config::calibration.voltageFactor * Config::calibration.currentFactor);
    Serial.printf("Voltage ADC min/max: %d / %d\n", voltageMinimum, voltageMaximum);
    Serial.printf("Current ADC min/max: %d / %d\n", currentMinimum, currentMaximum);
    if (isClipping(voltageMinimum, voltageMaximum)) {
        Serial.println("WARNING: VOLTAGE ADC CLIPPING");
        Serial.println("Adjust voltage sensor gain/conditioning.");
    }
    if (isClipping(currentMinimum, currentMaximum)) {
        Serial.println("WARNING: CURRENT ADC CLIPPING");
        Serial.println("Adjust current sensor gain/conditioning.");
    }
    if (measurement.apparentPowerRaw <= Config::minimumApparentPowerVa) {
        Serial.println("Power factor: unavailable (current/apparent power too low)");
    }
    Serial.println("========================");
}

}

void beginSensors() {
    analogReadResolution(12);
    analogSetPinAttenuation(Config::voltageAdcPin, ADC_11db);
    analogSetPinAttenuation(Config::currentAdcPin, ADC_11db);
    lastEnergyUpdateMs = millis();
    nextReportAtMs = millis();
}

bool captureRawMeasurement(uint64_t timestamp, RawMeasurement &measurement) {
    collectSamples();

    const SensorMath::RmsResult voltage = SensorMath::calculateRms(
        voltageSamples, Config::sensorSampleCount, 1.0);
    const SensorMath::RmsResult current = SensorMath::calculateRms(
        currentSamples, Config::sensorSampleCount, 1.0);
    const double activePowerRaw = SensorMath::activePower(
        voltageSamples,
        currentSamples,
        Config::sensorSampleCount,
        voltage.offset,
        current.offset,
        1.0,
        1.0);
    const double apparentPowerRaw = SensorMath::apparentPower(voltage.rmsRaw, current.rmsRaw);
    const double factor = SensorMath::powerFactor(
        activePowerRaw, apparentPowerRaw, Config::minimumApparentPowerVa);

    const uint32_t nowMs = millis();
    const double deltaTimeHours = static_cast<double>(nowMs - lastEnergyUpdateMs) / 3600000.0;
    energy.add(activePowerRaw, deltaTimeHours);
    lastEnergyUpdateMs = nowMs;

    measurement = {
        timestamp,
        voltage.offset,
        current.offset,
        voltage.rmsRaw,
        current.rmsRaw,
        activePowerRaw,
        apparentPowerRaw,
        factor,
        energy.energyWh(),
        false,
    };
    return true;
}

void beginSensorTest() {
    beginSensors();

    Serial.println("[SENSOR TEST] Enabled");
    Serial.printf("[SENSOR TEST] Voltage GPIO: %u, current GPIO: %u\n",
                  Config::voltageAdcPin, Config::currentAdcPin);
    Serial.printf("[SENSOR TEST] Sample rate: %lu Hz, samples: %lu, window: %.3f s\n",
                  static_cast<unsigned long>(Config::sensorSampleRateHz),
                  static_cast<unsigned long>(Config::sensorSampleCount),
                  static_cast<double>(Config::sensorSampleCount) / Config::sensorSampleRateHz);
    Serial.printf("[SENSOR TEST] RAW mode; calibration factors provisional: voltage=%.6f, current=%.6f\n",
                  Config::calibration.voltageFactor, Config::calibration.currentFactor);
}

void runSensorTest() {
    RawMeasurement measurement;
    captureRawMeasurement(0, measurement);

    const uint32_t nowMs = millis();

    if (static_cast<int32_t>(nowMs - nextReportAtMs) < 0) return;
    nextReportAtMs = nowMs + Config::sensorReportIntervalMs;

    int voltageMinimum;
    int voltageMaximum;
    int currentMinimum;
    int currentMaximum;
    findRange(voltageSamples, voltageMinimum, voltageMaximum);
    findRange(currentSamples, currentMinimum, currentMaximum);
    const SensorMath::RmsResult voltage = { 0.0, measurement.voltageRmsAdc, measurement.voltageRmsAdc };
    const SensorMath::RmsResult current = { 0.0, measurement.currentRmsAdc, measurement.currentRmsAdc };
    printReport(measurement, voltageMinimum, voltageMaximum,
                currentMinimum, currentMaximum);
}

#include <cmath>

#include <unity.h>

#include "sensor_math.h"
#include "measurement.h"
#include "../../src/sensor_math.cpp"
#include "../../src/measurement.cpp"

void test_rms_removes_offset_and_applies_calibration() {
    const int samples[] = { 7, 13, 7, 13 };

    const SensorMath::RmsResult result = SensorMath::calculateRms(samples, 4, 2.0);

    TEST_ASSERT_FLOAT_WITHIN(0.001f, 10.0f, static_cast<float>(result.offset));
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 3.0f, static_cast<float>(result.rmsRaw));
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 6.0f, static_cast<float>(result.rms));
}

void test_active_power_uses_synchronized_centered_samples_and_calibration() {
    const int voltageSamples[] = { 11, 9, 11, 9 };
    const int currentSamples[] = { 22, 18, 22, 18 };

    const double power = SensorMath::activePower(
        voltageSamples, currentSamples, 4, 10.0, 20.0, 2.0, 3.0);

    TEST_ASSERT_FLOAT_WITHIN(0.001f, 12.0f, static_cast<float>(power));
}

void test_apparent_power_and_power_factor() {
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 440.0f, static_cast<float>(SensorMath::apparentPower(220.0, 2.0)));
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 0.5f, static_cast<float>(SensorMath::powerFactor(220.0, 440.0, 0.001)));
}

void test_power_factor_is_zero_when_apparent_power_is_negligible() {
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 0.0f, static_cast<float>(SensorMath::powerFactor(10.0, 0.0001, 0.001)));
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 0.0f, static_cast<float>(SensorMath::powerFactor(10.0, 0.0, 0.001)));
}

void test_energy_accumulates_power_over_elapsed_hours() {
    SensorMath::EnergyAccumulator energy;

    energy.add(100.0, 0.5);
    energy.add(50.0, 1.0);
    energy.add(100.0, -1.0);

    TEST_ASSERT_FLOAT_WITHIN(0.001f, 100.0f, static_cast<float>(energy.energyWh()));
}

void test_energy_accumulator_resumes_from_a_checkpoint() {
    SensorMath::EnergyAccumulator energy;

    energy.seed(12.5);
    energy.add(100.0, 0.5);
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 62.5f, static_cast<float>(energy.energyWh()));

    SensorMath::EnergyAccumulator untouched;
    untouched.seed(-3.0);
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 0.0f, static_cast<float>(untouched.energyWh()));
}

void test_energy_accumulator_is_monotonic_for_non_negative_power() {
    SensorMath::EnergyAccumulator energy;
    double previous = 0.0;
    for (int step = 0; step < 1000; ++step) {
        energy.add(static_cast<double>(step % 7) * 10.0, 1.0 / 360.0);
        TEST_ASSERT_TRUE(energy.energyWh() >= previous);
        previous = energy.energyWh();
    }
}

void test_empty_rms_is_zero() {
    const SensorMath::RmsResult result = SensorMath::calculateRms(nullptr, 0, 2.0);

    TEST_ASSERT_FLOAT_WITHIN(0.001f, 0.0f, static_cast<float>(result.offset));
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 0.0f, static_cast<float>(result.rmsRaw));
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 0.0f, static_cast<float>(result.rms));
}

void test_raw_measurement_is_distinct_from_measurement() {
    RawMeasurement raw = {};
    Measurement measurement = {};
    TEST_ASSERT_FALSE(sizeof(raw) == sizeof(measurement));
}

void test_calibration_converts_voltage_current_power_and_energy() {
    const RawMeasurement raw = {
        42, 0.0, 0.0, 2048.0, 10.0, 2.0, 20.0, 0.5, 3.0, false
    };
    const CalibrationConfig calibration = { 110.0, 2.0, true };
    Measurement measurement = {};

    TEST_ASSERT_TRUE(convertRawMeasurement(raw, calibration, measurement));
    TEST_ASSERT_EQUAL_UINT64(225280000, measurement.voltageMv);
    TEST_ASSERT_EQUAL_UINT64(20000, measurement.currentMa);
    TEST_ASSERT_EQUAL_UINT64(440000, measurement.activePowerMw);
    TEST_ASSERT_EQUAL_UINT64(660, measurement.energyWh);
    TEST_ASSERT_EQUAL_UINT16(500, measurement.powerFactor);
}

void test_same_raw_input_and_calibration_are_deterministic() {
    const RawMeasurement raw = { 7, 0.0, 0.0, 2.0, 3.0, 4.0, 6.0, 0.75, 1.0, false };
    const CalibrationConfig calibration = { 100.0, 10.0, true };
    Measurement first = {};
    Measurement second = {};

    TEST_ASSERT_TRUE(convertRawMeasurement(raw, calibration, first));
    TEST_ASSERT_TRUE(convertRawMeasurement(raw, calibration, second));
    TEST_ASSERT_EQUAL_MEMORY(&first, &second, sizeof(first));
}

void test_tamper_state_is_propagated_to_measurement() {
    const RawMeasurement raw = { 7, 0.0, 0.0, 2.0, 3.0, 4.0, 6.0, 0.75, 1.0, true };
    const CalibrationConfig calibration = { 100.0, 10.0, true };
    Measurement measurement = {};

    TEST_ASSERT_TRUE(convertRawMeasurement(raw, calibration, measurement));
    TEST_ASSERT_TRUE(measurement.tamperDetected);
}

void test_invalid_calibration_blocks_real_transmission_and_conversion() {
    const RawMeasurement raw = { 7, 0.0, 0.0, 2.0, 3.0, 4.0, 6.0, 0.75, 1.0, false };
    const CalibrationConfig calibration = { 100.0, 10.0, false };
    Measurement measurement = {};

    TEST_ASSERT_FALSE(calibrationAllowsRealTransmission(calibration));
    TEST_ASSERT_FALSE(convertRawMeasurement(raw, calibration, measurement));
}

void test_valid_calibration_allows_real_transmission() {
    const CalibrationConfig calibration = { 100.0, 10.0, true };
    TEST_ASSERT_TRUE(calibrationAllowsRealTransmission(calibration));
}

int main() {
    UNITY_BEGIN();
    RUN_TEST(test_rms_removes_offset_and_applies_calibration);
    RUN_TEST(test_active_power_uses_synchronized_centered_samples_and_calibration);
    RUN_TEST(test_apparent_power_and_power_factor);
    RUN_TEST(test_power_factor_is_zero_when_apparent_power_is_negligible);
    RUN_TEST(test_energy_accumulates_power_over_elapsed_hours);
    RUN_TEST(test_energy_accumulator_resumes_from_a_checkpoint);
    RUN_TEST(test_energy_accumulator_is_monotonic_for_non_negative_power);
    RUN_TEST(test_empty_rms_is_zero);
    RUN_TEST(test_raw_measurement_is_distinct_from_measurement);
    RUN_TEST(test_calibration_converts_voltage_current_power_and_energy);
    RUN_TEST(test_same_raw_input_and_calibration_are_deterministic);
    RUN_TEST(test_tamper_state_is_propagated_to_measurement);
    RUN_TEST(test_invalid_calibration_blocks_real_transmission_and_conversion);
    RUN_TEST(test_valid_calibration_allows_real_transmission);
    return UNITY_END();
}

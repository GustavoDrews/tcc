#pragma once

#include "measurement.h"

/// Configura resolução (12 bits) e atenuação dos ADCs de tensão (GPIO35) e corrente (GPIO34).
void beginSensors();
/// Amostra os dois sensores e preenche os valores brutos; não aplica calibração.
bool captureRawMeasurement(uint64_t timestamp, RawMeasurement &measurement);
/// Modo SENSOR_TEST: diagnóstico pela serial, sem assinatura nem envio.
void beginSensorTest();
void runSensorTest();

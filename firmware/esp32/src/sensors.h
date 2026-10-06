#pragma once

#include "measurement.h"

void beginSensors();
bool captureRawMeasurement(uint64_t timestamp, RawMeasurement &measurement);
void beginSensorTest();
void runSensorTest();

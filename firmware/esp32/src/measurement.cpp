#include "measurement.h"

Measurement createSimulatedMeasurement(uint64_t timestamp) {
    return { timestamp, 220000, 1000, 220000000, 1, 1000, false };
}

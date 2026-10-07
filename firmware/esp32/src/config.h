#pragma once

#include <Arduino.h>
#include "calibration.h"

#if __has_include("secrets.h")
#include "secrets.h"
#endif

#if __has_include("tls_ca.h")
#include "tls_ca.h"
#else
#include "tls_ca.example.h"
#endif

#if __has_include("tls_ota_ca.h")
#include "tls_ota_ca.h"
#else
#include "tls_ota_ca.example.h"
#endif

#ifndef FIRMWARE_VERSION
#define FIRMWARE_VERSION "1.0.0"
#endif

#ifndef OTA_HOST
#define OTA_HOST "192.168.0.110"
#endif

#ifndef OTA_PORT
#define OTA_PORT 3443
#endif

#ifndef OTA_TLS_SERVER_NAME
#define OTA_TLS_SERVER_NAME "ota.local"
#endif

#ifndef WIFI_SSID
#define WIFI_SSID "CHANGE_ME"
#endif

#ifndef WIFI_PASSWORD
#define WIFI_PASSWORD "CHANGE_ME"
#endif

#ifndef ORACLE_HOST
#define ORACLE_HOST "192.168.1.100"
#endif

#ifndef ORACLE_PORT
#define ORACLE_PORT 3001
#endif

#ifndef ORACLE_ENROLLMENT_PORT
#define ORACLE_ENROLLMENT_PORT 3002
#endif

#ifndef ORACLE_TLS_SERVER_NAME
#define ORACLE_TLS_SERVER_NAME ORACLE_HOST
#endif

namespace Config {
enum class FirmwareMode {
	SENSOR_TEST,
	SIMULATION,
	REAL,
};

constexpr char deviceId[] = "ESP32-001";
constexpr uint64_t meterId = 1;
constexpr uint32_t measurementIntervalMs = 10000;
constexpr uint32_t httpTimeoutMs = 5000;
constexpr char firmwareVersion[] = FIRMWARE_VERSION;
constexpr uint16_t otaPort = OTA_PORT;
constexpr uint32_t otaTimeoutMs = 15000;
constexpr uint32_t otaCheckIntervalMs = 3600000;
constexpr uint16_t oraclePort = ORACLE_PORT;
constexpr uint16_t enrollmentPort = ORACLE_ENROLLMENT_PORT;
constexpr time_t minimumValidEpoch = 1700000000;
constexpr char oraclePath[] = "/readings";
constexpr char enrollmentPath[] = "/enrollment";

constexpr FirmwareMode firmwareMode = FirmwareMode::SIMULATION;
constexpr bool calibrationValid = false;
constexpr uint8_t voltageAdcPin = 35;
constexpr uint8_t currentAdcPin = 34;
constexpr uint32_t sensorSampleRateHz = 4000;
constexpr uint32_t sensorSampleCount = 4000;
constexpr double voltageCalibrationFactor = 1.0;
constexpr double currentCalibrationFactor = 1.0;
constexpr CalibrationConfig calibration = {
	voltageCalibrationFactor,
	currentCalibrationFactor,
	calibrationValid,
};
constexpr double minimumApparentPowerVa = 0.1;
constexpr uint16_t adcClippingMargin = 50;
constexpr uint32_t sensorReportIntervalMs = 250;
}

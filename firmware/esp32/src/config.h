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

// Nível anti-rollback deste build; precisa coincidir com o securityVersion registrado on-chain para ele.
#ifndef FIRMWARE_SECURITY_VERSION
#define FIRMWARE_SECURITY_VERSION 1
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

// ID do medidor on-chain; sobrescreva em secrets.h quando o ambiente cadastrar outro.
#ifndef METER_ID
#define METER_ID 1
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

// Período da leitura consolidada enviada ao Oracle (uma transação on-chain por medidor por período).
// Produção: 24 h. Para demonstração/testes, compile com, por exemplo, -D REPORT_INTERVAL_MS=30000.
#ifndef REPORT_INTERVAL_MS
#define REPORT_INTERVAL_MS 86400000UL
#endif

#ifndef ENERGY_CHECKPOINT_INTERVAL_MS
#define ENERGY_CHECKPOINT_INTERVAL_MS 300000UL
#endif

/// Configuração de compilação do dispositivo. Valores marcados com #ifndef acima podem ser sobrescritos em
/// src/secrets.h ou por -D no build; os demais são constantes do protótipo.
namespace Config {
/// Modos de operação: SENSOR_TEST só diagnostica (nunca assina/envia); SIMULATION exercita o protocolo completo
/// com carga simulada; REAL usa os sensores e só envia com calibrationValid == true.
enum class FirmwareMode {
	SENSOR_TEST,
	SIMULATION,
	REAL,
};

constexpr char deviceId[] = "ESP32-001";
constexpr uint64_t meterId = METER_ID;
// Aquisição local: a energia é acumulada a cada medição, independentemente do período de envio.
constexpr uint32_t measurementIntervalMs = 10000;
constexpr uint32_t reportIntervalMs = REPORT_INTERVAL_MS;
// Checkpoint do contador cumulativo na NVS; limita a energia perdida num reset inesperado.
constexpr uint32_t energyCheckpointIntervalMs = ENERGY_CHECKPOINT_INTERVAL_MS;
// Reenvio do mesmo payload após resultado desconhecido (timeout, 5xx, rede).
constexpr uint32_t reportRetryIntervalMs = measurementIntervalMs;
// Espera antes de montar um payload novo após uma rejeição 4xx definitiva.
constexpr uint32_t reportRejectedRetryIntervalMs = 300000;
static_assert(reportIntervalMs >= 1000, "REPORT_INTERVAL_MS must be at least one second");
static_assert(energyCheckpointIntervalMs >= 60000, "checkpoints more often than once a minute wear the NVS flash");
constexpr uint32_t httpTimeoutMs = 5000;
constexpr char firmwareVersion[] = FIRMWARE_VERSION;
constexpr uint16_t otaPort = OTA_PORT;
constexpr uint32_t otaTimeoutMs = 15000;
constexpr uint32_t firmwareSecurityVersion = FIRMWARE_SECURITY_VERSION;
// Consulta de configuração remota (firmware alvo e período de envio definidos on-chain pela distribuidora).
constexpr uint32_t configSyncIntervalMs = 300000;
// Uma imagem nova que não alcança o Oracle dentro deste tempo sofre rollback.
constexpr uint32_t firmwareVerifyTimeoutMs = 600000;
constexpr uint16_t oraclePort = ORACLE_PORT;
constexpr uint16_t enrollmentPort = ORACLE_ENROLLMENT_PORT;
constexpr time_t minimumValidEpoch = 1700000000;
constexpr char oraclePath[] = "/readings";
constexpr char deviceConfigPath[] = "/device-config";
constexpr char enrollmentPath[] = "/enrollment";

constexpr FirmwareMode firmwareMode = FirmwareMode::REAL;
constexpr bool calibrationValid = true;
constexpr uint8_t voltageAdcPin = 35;
constexpr uint8_t currentAdcPin = 34;
constexpr uint32_t sensorSampleRateHz = 4000;
constexpr uint32_t sensorSampleCount = 4000;
// Calibração de bancada (2026-10-27): V_ref = 222 V (multímetro ACV); I_ref = nominal da lâmpada incandescente
// de 40 W. Método e logs em README.md e calibracao/.
constexpr double voltageCalibrationFactor = 0.551036;
constexpr double currentCalibrationFactor = 0.00063108;
constexpr CalibrationConfig calibration = {
	voltageCalibrationFactor,
	currentCalibrationFactor,
	calibrationValid,
};
constexpr double minimumApparentPowerVa = 0.1;
constexpr uint16_t adcClippingMargin = 50;
constexpr uint32_t sensorReportIntervalMs = 250;
}

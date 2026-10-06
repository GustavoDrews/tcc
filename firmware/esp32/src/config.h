#pragma once

#include <Arduino.h>

#if __has_include("secrets.h")
#include "secrets.h"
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

namespace Config {
constexpr char deviceId[] = "ESP32-001";
constexpr uint64_t meterId = 1;
constexpr uint32_t measurementIntervalMs = 10000;
constexpr uint32_t httpTimeoutMs = 5000;
constexpr char oraclePath[] = "/readings";
}

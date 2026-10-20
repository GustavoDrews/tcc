#pragma once

#include <stdint.h>

// Opens the "ota" NVS namespace. When the running image is already valid, raises the anti-rollback floor and
// records as failed a previously attempted version that is not the one running (it was rolled back).
bool beginOtaState(uint32_t runningVersion);
// Last version that was rolled back or whose binary did not match the on-chain hash; 0 when none.
uint32_t failedFirmwareVersion();
// Lowest securityVersion this device still accepts for installation (persisted, never decreases).
uint32_t otaSecurityFloor();
// Report period (s) last received from the distributor; 0 = compiled default.
uint32_t storedReportIntervalSeconds();
bool storeReportIntervalSeconds(uint32_t seconds);

// True while a freshly installed image has not yet proven it reaches the Oracle (bootloader rollback still armed).
bool firmwarePendingVerification();
// Marks the running image valid, cancels the rollback and raises the anti-rollback floor.
void confirmRunningFirmware();
// Marks the running image invalid and reboots into the previous one.
void rollbackRunningFirmware();

// Downloads /firmware/<version>.bin, checks its SHA-256 against expectedSha256Hex (the on-chain firmwareHash),
// installs it and restarts. Returns false (keeping the current firmware) on any failure.
bool installFirmware(uint32_t version, const char *expectedSha256Hex);

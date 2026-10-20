#pragma once

#include <stdint.h>

// Parses "major.minor.patch"; rejects anything else.
bool parseVersion(const char *text, uint32_t out[3]);

// On-chain firmware version: major * 10000 + minor * 100 + patch ("1.1.0" -> 10100).
// Returns 0 (never a valid version) when the text is malformed, minor/patch exceed 99 or the result would be 0.
uint32_t encodeVersion(const char *text);

// Install only a different version whose securityVersion is not below the local anti-rollback floor.
// A lower version with the same securityVersion is allowed: that is the rollback the distributor commands.
// failedVersion was already installed once and rolled back: retrying it would loop install -> rollback forever.
bool shouldInstallFirmware(uint32_t running, uint32_t target, uint32_t targetSecurityVersion, uint32_t securityFloor,
                           uint32_t failedVersion);

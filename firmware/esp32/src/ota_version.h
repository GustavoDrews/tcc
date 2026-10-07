#pragma once

#include <stdint.h>

// Parses "major.minor.patch"; rejects anything else.
bool parseVersion(const char *text, uint32_t out[3]);

// True only when both parse and candidate is strictly newer than current.
bool isNewerVersion(const char *current, const char *candidate);

#pragma once

#include <Arduino.h>

bool connectWiFi();
int postReading(const String &payload);
int postEnrollment(const String &payload);

#pragma once

#include <Arduino.h>
#include "tls_identity.h"

bool connectWiFi();
int postReading(const String &payload, const TlsIdentity &tlsIdentity);
int postEnrollment(const String &payload);

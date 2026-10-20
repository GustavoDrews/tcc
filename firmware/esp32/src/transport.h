#pragma once

#include <Arduino.h>
#include "tls_identity.h"

bool connectWiFi();
int postReading(const String &payload, const TlsIdentity &tlsIdentity);
int postEnrollment(const String &payload);
// mTLS POST of the remote configuration poll; the response body (at most 1 KB) is returned in responseBody.
int postDeviceConfig(const String &payload, const TlsIdentity &tlsIdentity, String &responseBody);

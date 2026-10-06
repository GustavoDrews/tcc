#pragma once

#include <Arduino.h>
#include <Preferences.h>

class TlsIdentity {
public:
    bool begin();
    bool createCsr(const char *deviceId, String &csr) const;
    bool installCertificate(const char *deviceId, const String &certificatePem);
    bool installCertificateBase64(const char *deviceId, const String &certificateBase64);
    bool hasPrivateKey() const;
    bool hasCertificate() const;
    const String &privateKeyPem() const;
    const String &certificatePem() const;
    String certificateFingerprint() const;

private:
    bool generateAndStorePrivateKey();

    Preferences preferences;
    String privateKey;
    String certificate;
    bool ready = false;
};

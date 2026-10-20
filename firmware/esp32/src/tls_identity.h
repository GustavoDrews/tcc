#pragma once

#include <Arduino.h>
#include <Preferences.h>

/// Identidade TLS P-256 do mTLS, separada da Ed25519, persistida na NVS.
///
/// createCsr gera o CSR com CN=<deviceId> e URI SAN urn:tcc:device:<deviceId>. installCertificate só aceita um
/// certificado cuja chave pública corresponda à chave privada local e cujo CN seja o deviceId; não substitui um
/// certificado diferente já instalado.
class TlsIdentity {
public:
    bool begin();
    bool createCsr(const char *deviceId, String &csr) const;
    bool installCertificate(const char *deviceId, const String &certificatePem);
    /// Decodifica o comando serial c:<base64> (até 6000 caracteres) e chama installCertificate.
    bool installCertificateBase64(const char *deviceId, const String &certificateBase64);
    bool hasPrivateKey() const;
    bool hasCertificate() const;
    const String &privateKeyPem() const;
    const String &certificatePem() const;
    /// SHA-256 do certificado instalado, em hexadecimal.
    String certificateFingerprint() const;

private:
    bool generateAndStorePrivateKey();

    Preferences preferences;
    String privateKey;
    String certificate;
    bool ready = false;
};

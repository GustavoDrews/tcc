#pragma once

#include <Arduino.h>
#include <Preferences.h>

/// Identidade P-256 do mTLS, separada da Ed25519 e guardada na NVS. criarCsr gera o CSR com CN=<idDispositivo> e
/// URI SAN urn:tcc:dispositivo:<idDispositivo>. instalarCertificado só aceita certificado cuja chave pública bata com
/// a privada local e cujo CN seja o idDispositivo, e não troca um certificado diferente já instalado.
class IdentidadeTls {
public:
    bool iniciar();
    bool criarCsr(const char *idDispositivo, String &csr) const;
    bool instalarCertificado(const char *idDispositivo, const String &certificadoPem);
    /// Decodifica o comando serial c:<base64> (até 6000 caracteres) e chama instalarCertificado.
    bool instalarCertificadoBase64(const char *idDispositivo, const String &certificadoBase64);
    bool hasChavePrivada() const;
    bool hasCertificado() const;
    const String &chavePrivadaPem() const;
    const String &certificadoPem() const;
    /// SHA-256 do certificado instalado, em hex.
    String impressaoDigitalCertificado() const;

private:
    bool gerarEGravarChavePrivada();

    Preferences preferencias_;
    String chavePrivada_;
    String certificado_;
    bool pronta_ = false;
};

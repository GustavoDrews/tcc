#include "identidade_tls.h"

#include <mbedtls/ctr_drbg.h>
#include <mbedtls/base64.h>
#include <mbedtls/entropy.h>
#include <mbedtls/md.h>
#include <mbedtls/oid.h>
#include <mbedtls/pk.h>
#include <mbedtls/platform_util.h>
#include <mbedtls/sha256.h>
#include <mbedtls/x509_csr.h>
#include <mbedtls/x509_crt.h>
#include <cstdio>
#include <cstring>
#include <memory>
#include <new>

namespace {
constexpr char nomeNamespace[] = "identidadetls";
constexpr char chaveNvsPrivada[] = "privada";
constexpr char chaveNvsCertificado[] = "certificado";
constexpr size_t tamanhoBufferChavePrivada = 2048;
constexpr size_t tamanhoBufferCsr = 4096;
constexpr size_t tamanhoBufferUri = 64;
constexpr char prefixoUriDispositivo[] = "urn:tcc:dispositivo:";

bool isIdDispositivoValido(const char *idDispositivo) {
    if (idDispositivo == nullptr || idDispositivo[0] == '\0') return false;
    size_t tamanho = 0;
    for (const char *caractere = idDispositivo; *caractere != '\0'; ++caractere) {
        const bool permitido = (*caractere >= 'A' && *caractere <= 'Z')
            || (*caractere >= 'a' && *caractere <= 'z')
            || (*caractere >= '0' && *caractere <= '9')
            || *caractere == '.' || *caractere == '_' || *caractere == '-';
        if (!permitido || ++tamanho > 32) return false;
    }
    return true;
}

bool semearAleatorio(mbedtls_entropy_context &entropia, mbedtls_ctr_drbg_context &aleatorio) {
    static const unsigned char personalizacao[] = "tcc-esp32-identidade-tls";
    mbedtls_entropy_init(&entropia);
    mbedtls_ctr_drbg_init(&aleatorio);
    return mbedtls_ctr_drbg_seed(
        &aleatorio,
        mbedtls_entropy_func,
        &entropia,
        personalizacao,
        sizeof(personalizacao) - 1) == 0;
}

bool isNomeComumIgual(const mbedtls_x509_crt &certificado, const char *idDispositivo) {
    static const char oidNomeComum[] = MBEDTLS_OID_AT_CN;
    for (const mbedtls_x509_name *nome = &certificado.subject; nome != nullptr; nome = nome->next) {
        if (nome->oid.len == sizeof(oidNomeComum) - 1
            && memcmp(nome->oid.p, oidNomeComum, sizeof(oidNomeComum) - 1) == 0
            && nome->val.len == strlen(idDispositivo)
            && memcmp(nome->val.p, idDispositivo, nome->val.len) == 0) {
            return true;
        }
    }
    return false;
}
}

bool IdentidadeTls::iniciar() {
    if (!preferencias_.begin(nomeNamespace, false)) return false;
    if (preferencias_.isKey(chaveNvsPrivada)) {
        chavePrivada_ = preferencias_.getString(chaveNvsPrivada);
        if (chavePrivada_.isEmpty()) return false;
    } else if (!gerarEGravarChavePrivada()) {
        return false;
    }

    if (preferencias_.isKey(chaveNvsCertificado)) {
        certificado_ = preferencias_.getString(chaveNvsCertificado);
        if (certificado_.isEmpty()) return false;
    }
    pronta_ = true;
    return true;
}

bool IdentidadeTls::gerarEGravarChavePrivada() {
    mbedtls_entropy_context entropia;
    mbedtls_ctr_drbg_context aleatorio;
    if (!semearAleatorio(entropia, aleatorio)) {
        mbedtls_ctr_drbg_free(&aleatorio);
        mbedtls_entropy_free(&entropia);
        return false;
    }

    mbedtls_pk_context chave;
    mbedtls_pk_init(&chave);
    std::unique_ptr<unsigned char[]> pem(new (std::nothrow) unsigned char[tamanhoBufferChavePrivada]());
    if (!pem) {
        mbedtls_pk_free(&chave);
        mbedtls_ctr_drbg_free(&aleatorio);
        mbedtls_entropy_free(&entropia);
        return false;
    }
    const mbedtls_pk_info_t *infoChave = mbedtls_pk_info_from_type(MBEDTLS_PK_ECKEY);
    int resultado = infoChave == nullptr ? -1 : mbedtls_pk_setup(&chave, infoChave);
    if (resultado == 0) {
        resultado = mbedtls_ecp_gen_key(
            MBEDTLS_ECP_DP_SECP256R1,
            mbedtls_pk_ec(chave),
            mbedtls_ctr_drbg_random,
            &aleatorio);
    }
    if (resultado == 0) resultado = mbedtls_pk_write_key_pem(&chave, pem.get(), tamanhoBufferChavePrivada);

    bool gravado = false;
    if (resultado == 0) {
        chavePrivada_ = reinterpret_cast<const char *>(pem.get());
        gravado = preferencias_.putString(chaveNvsPrivada, chavePrivada_) > 0;
        if (!gravado) chavePrivada_ = "";
    }

    mbedtls_platform_zeroize(pem.get(), tamanhoBufferChavePrivada);
    mbedtls_pk_free(&chave);
    mbedtls_ctr_drbg_free(&aleatorio);
    mbedtls_entropy_free(&entropia);
    return gravado;
}

bool IdentidadeTls::criarCsr(const char *idDispositivo, String &csr) const {
    if (!pronta_ || !isIdDispositivoValido(idDispositivo)) return false;

    mbedtls_pk_context chave;
    mbedtls_pk_init(&chave);
    int resultado = mbedtls_pk_parse_key(
        &chave,
        reinterpret_cast<const unsigned char *>(chavePrivada_.c_str()),
        chavePrivada_.length() + 1,
        nullptr,
        0);
    if (resultado != 0) {
        mbedtls_pk_free(&chave);
        return false;
    }

    char sujeito[48] = {};
    char uri[tamanhoBufferUri] = {};
    const int tamanhoSujeito = snprintf(sujeito, sizeof(sujeito), "CN=%s", idDispositivo);
    const int tamanhoUri = snprintf(uri, sizeof(uri), "%s%s", prefixoUriDispositivo, idDispositivo);
    if (tamanhoSujeito <= 0 || static_cast<size_t>(tamanhoSujeito) >= sizeof(sujeito)
        || tamanhoUri <= 0 || static_cast<size_t>(tamanhoUri) >= sizeof(uri) || tamanhoUri > 120) {
        mbedtls_pk_free(&chave);
        return false;
    }

    unsigned char subjectAltName[128] = {};
    subjectAltName[0] = 0x30;
    subjectAltName[1] = static_cast<unsigned char>(tamanhoUri + 2);
    subjectAltName[2] = 0x86;
    subjectAltName[3] = static_cast<unsigned char>(tamanhoUri);
    memcpy(subjectAltName + 4, uri, tamanhoUri);
    static const unsigned char subjectAltNameOid[] = { 0x55, 0x1d, 0x11 };

    mbedtls_x509write_csr pedido;
    mbedtls_x509write_csr_init(&pedido);
    mbedtls_x509write_csr_set_md_alg(&pedido, MBEDTLS_MD_SHA256);
    mbedtls_x509write_csr_set_key(&pedido, &chave);
    resultado = mbedtls_x509write_csr_set_subject_name(&pedido, sujeito);
    if (resultado == 0) {
        resultado = mbedtls_x509write_csr_set_key_usage(&pedido, MBEDTLS_X509_KU_DIGITAL_SIGNATURE);
    }
    if (resultado == 0) {
        resultado = mbedtls_x509write_csr_set_extension(
            &pedido,
            reinterpret_cast<const char *>(subjectAltNameOid),
            sizeof(subjectAltNameOid),
            subjectAltName,
            static_cast<size_t>(tamanhoUri + 4));
    }

    mbedtls_entropy_context entropia;
    mbedtls_ctr_drbg_context aleatorio;
    bool aleatorioPronto = semearAleatorio(entropia, aleatorio);
    std::unique_ptr<unsigned char[]> pem(new (std::nothrow) unsigned char[tamanhoBufferCsr]());
    if (!pem) resultado = -1;
    if (resultado == 0 && aleatorioPronto) {
        resultado = mbedtls_x509write_csr_pem(
            &pedido,
            pem.get(),
            tamanhoBufferCsr,
            mbedtls_ctr_drbg_random,
            &aleatorio);
    } else if (!aleatorioPronto) {
        resultado = -1;
    }
    if (resultado == 0) csr = reinterpret_cast<const char *>(pem.get());

    if (pem) mbedtls_platform_zeroize(pem.get(), tamanhoBufferCsr);
    if (aleatorioPronto) mbedtls_ctr_drbg_free(&aleatorio);
    mbedtls_entropy_free(&entropia);
    mbedtls_x509write_csr_free(&pedido);
    mbedtls_pk_free(&chave);
    return resultado == 0 && !csr.isEmpty();
}

bool IdentidadeTls::instalarCertificado(const char *idDispositivo, const String &certificadoPemNovo) {
    if (!pronta_ || !isIdDispositivoValido(idDispositivo) || certificadoPemNovo.isEmpty()) return false;
    if (!certificado_.isEmpty() && certificado_ != certificadoPemNovo) return false;

    mbedtls_x509_crt certificadoLido;
    mbedtls_x509_crt_init(&certificadoLido);
    const int resultadoCertificado = mbedtls_x509_crt_parse(
        &certificadoLido,
        reinterpret_cast<const unsigned char *>(certificadoPemNovo.c_str()),
        certificadoPemNovo.length() + 1);
    mbedtls_pk_context contextoChavePrivada;
    mbedtls_pk_init(&contextoChavePrivada);
    const int resultadoChave = mbedtls_pk_parse_key(
        &contextoChavePrivada,
        reinterpret_cast<const unsigned char *>(chavePrivada_.c_str()),
        chavePrivada_.length() + 1,
        nullptr,
        0);
    const bool valido = resultadoCertificado == 0
        && resultadoChave == 0
        && mbedtls_pk_check_pair(&certificadoLido.pk, &contextoChavePrivada) == 0
        && isNomeComumIgual(certificadoLido, idDispositivo);

    bool gravado = false;
    if (valido) {
        if (certificado_ == certificadoPemNovo) {
            gravado = true;
        } else {
            gravado = preferencias_.putString(chaveNvsCertificado, certificadoPemNovo) > 0;
            if (gravado) certificado_ = certificadoPemNovo;
        }
    }

    mbedtls_pk_free(&contextoChavePrivada);
    mbedtls_x509_crt_free(&certificadoLido);
    return gravado;
}

bool IdentidadeTls::instalarCertificadoBase64(const char *idDispositivo, const String &certificadoBase64) {
    if (certificadoBase64.isEmpty() || certificadoBase64.length() > 6000) return false;
    std::unique_ptr<unsigned char[]> decodificado(new (std::nothrow) unsigned char[4096]());
    if (!decodificado) return false;
    size_t decodificadoLength = 0;
    const int resultado = mbedtls_base64_decode(
        decodificado.get(),
        4095,
        &decodificadoLength,
        reinterpret_cast<const unsigned char *>(certificadoBase64.c_str()),
        certificadoBase64.length());
    if (resultado != 0 || decodificadoLength == 0 || decodificadoLength >= 4096) {
        mbedtls_platform_zeroize(decodificado.get(), 4096);
        return false;
    }
    decodificado[decodificadoLength] = '\0';
    const String pem(reinterpret_cast<const char *>(decodificado.get()));
    const bool instalado = instalarCertificado(idDispositivo, pem);
    mbedtls_platform_zeroize(decodificado.get(), 4096);
    return instalado;
}

bool IdentidadeTls::hasChavePrivada() const { return pronta_ && !chavePrivada_.isEmpty(); }
bool IdentidadeTls::hasCertificado() const { return pronta_ && !certificado_.isEmpty(); }
const String &IdentidadeTls::chavePrivadaPem() const { return chavePrivada_; }
const String &IdentidadeTls::certificadoPem() const { return certificado_; }

String IdentidadeTls::impressaoDigitalCertificado() const {
    if (!hasCertificado()) return "";
    mbedtls_x509_crt certificadoLido;
    mbedtls_x509_crt_init(&certificadoLido);
    if (mbedtls_x509_crt_parse(
            &certificadoLido,
            reinterpret_cast<const unsigned char *>(certificado_.c_str()),
            certificado_.length() + 1) != 0) {
        mbedtls_x509_crt_free(&certificadoLido);
        return "";
    }

    unsigned char impressao[32] = {};
    mbedtls_sha256(certificadoLido.raw.p, certificadoLido.raw.len, impressao, 0);
    String valor;
    for (size_t indice = 0; indice < sizeof(impressao); ++indice) {
        if (indice > 0) valor += ':';
        char hex[3];
        snprintf(hex, sizeof(hex), "%02X", impressao[indice]);
        valor += hex;
    }
    mbedtls_platform_zeroize(impressao, sizeof(impressao));
    mbedtls_x509_crt_free(&certificadoLido);
    return valor;
}

#include "tls_identity.h"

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
constexpr char namespaceName[] = "tlsidentity";
constexpr char privateKeyKey[] = "private";
constexpr char certificateKey[] = "certificate";
constexpr size_t privateKeyBufferSize = 2048;
constexpr size_t csrBufferSize = 4096;
constexpr size_t uriBufferSize = 64;
constexpr char deviceUriPrefix[] = "urn:tcc:device:";

bool validDeviceId(const char *deviceId) {
    if (deviceId == nullptr || deviceId[0] == '\0') return false;
    size_t length = 0;
    for (const char *character = deviceId; *character != '\0'; ++character) {
        const bool allowed = (*character >= 'A' && *character <= 'Z')
            || (*character >= 'a' && *character <= 'z')
            || (*character >= '0' && *character <= '9')
            || *character == '.' || *character == '_' || *character == '-';
        if (!allowed || ++length > 32) return false;
    }
    return true;
}

bool seedRandom(mbedtls_entropy_context &entropy, mbedtls_ctr_drbg_context &random) {
    static const unsigned char personalization[] = "tcc-esp32-tls-identity";
    mbedtls_entropy_init(&entropy);
    mbedtls_ctr_drbg_init(&random);
    return mbedtls_ctr_drbg_seed(
        &random,
        mbedtls_entropy_func,
        &entropy,
        personalization,
        sizeof(personalization) - 1) == 0;
}

bool certificateCommonNameMatches(const mbedtls_x509_crt &certificate, const char *deviceId) {
    static const char commonNameOid[] = MBEDTLS_OID_AT_CN;
    for (const mbedtls_x509_name *name = &certificate.subject; name != nullptr; name = name->next) {
        if (name->oid.len == sizeof(commonNameOid) - 1
            && memcmp(name->oid.p, commonNameOid, sizeof(commonNameOid) - 1) == 0
            && name->val.len == strlen(deviceId)
            && memcmp(name->val.p, deviceId, name->val.len) == 0) {
            return true;
        }
    }
    return false;
}
}

bool TlsIdentity::begin() {
    if (!preferences.begin(namespaceName, false)) return false;
    if (preferences.isKey(privateKeyKey)) {
        privateKey = preferences.getString(privateKeyKey);
        if (privateKey.isEmpty()) return false;
    } else if (!generateAndStorePrivateKey()) {
        return false;
    }

    if (preferences.isKey(certificateKey)) {
        certificate = preferences.getString(certificateKey);
        if (certificate.isEmpty()) return false;
    }
    ready = true;
    return true;
}

bool TlsIdentity::generateAndStorePrivateKey() {
    mbedtls_entropy_context entropy;
    mbedtls_ctr_drbg_context random;
    if (!seedRandom(entropy, random)) {
        mbedtls_ctr_drbg_free(&random);
        mbedtls_entropy_free(&entropy);
        return false;
    }

    mbedtls_pk_context key;
    mbedtls_pk_init(&key);
    std::unique_ptr<unsigned char[]> pem(new (std::nothrow) unsigned char[privateKeyBufferSize]());
    if (!pem) {
        mbedtls_pk_free(&key);
        mbedtls_ctr_drbg_free(&random);
        mbedtls_entropy_free(&entropy);
        return false;
    }
    const mbedtls_pk_info_t *keyInfo = mbedtls_pk_info_from_type(MBEDTLS_PK_ECKEY);
    int result = keyInfo == nullptr ? -1 : mbedtls_pk_setup(&key, keyInfo);
    if (result == 0) {
        result = mbedtls_ecp_gen_key(
            MBEDTLS_ECP_DP_SECP256R1,
            mbedtls_pk_ec(key),
            mbedtls_ctr_drbg_random,
            &random);
    }
    if (result == 0) result = mbedtls_pk_write_key_pem(&key, pem.get(), privateKeyBufferSize);

    bool stored = false;
    if (result == 0) {
        privateKey = reinterpret_cast<const char *>(pem.get());
        stored = preferences.putString(privateKeyKey, privateKey) > 0;
        if (!stored) privateKey = "";
    }

    mbedtls_platform_zeroize(pem.get(), privateKeyBufferSize);
    mbedtls_pk_free(&key);
    mbedtls_ctr_drbg_free(&random);
    mbedtls_entropy_free(&entropy);
    return stored;
}

bool TlsIdentity::createCsr(const char *deviceId, String &csr) const {
    if (!ready || !validDeviceId(deviceId)) return false;

    mbedtls_pk_context key;
    mbedtls_pk_init(&key);
    int result = mbedtls_pk_parse_key(
        &key,
        reinterpret_cast<const unsigned char *>(privateKey.c_str()),
        privateKey.length() + 1,
        nullptr,
        0);
    if (result != 0) {
        mbedtls_pk_free(&key);
        return false;
    }

    char subject[48] = {};
    char uri[uriBufferSize] = {};
    const int subjectLength = snprintf(subject, sizeof(subject), "CN=%s", deviceId);
    const int uriLength = snprintf(uri, sizeof(uri), "%s%s", deviceUriPrefix, deviceId);
    if (subjectLength <= 0 || static_cast<size_t>(subjectLength) >= sizeof(subject)
        || uriLength <= 0 || static_cast<size_t>(uriLength) >= sizeof(uri) || uriLength > 120) {
        mbedtls_pk_free(&key);
        return false;
    }

    unsigned char subjectAltName[128] = {};
    subjectAltName[0] = 0x30;
    subjectAltName[1] = static_cast<unsigned char>(uriLength + 2);
    subjectAltName[2] = 0x86;
    subjectAltName[3] = static_cast<unsigned char>(uriLength);
    memcpy(subjectAltName + 4, uri, uriLength);
    static const unsigned char subjectAltNameOid[] = { 0x55, 0x1d, 0x11 };

    mbedtls_x509write_csr request;
    mbedtls_x509write_csr_init(&request);
    mbedtls_x509write_csr_set_md_alg(&request, MBEDTLS_MD_SHA256);
    mbedtls_x509write_csr_set_key(&request, &key);
    result = mbedtls_x509write_csr_set_subject_name(&request, subject);
    if (result == 0) {
        result = mbedtls_x509write_csr_set_key_usage(&request, MBEDTLS_X509_KU_DIGITAL_SIGNATURE);
    }
    if (result == 0) {
        result = mbedtls_x509write_csr_set_extension(
            &request,
            reinterpret_cast<const char *>(subjectAltNameOid),
            sizeof(subjectAltNameOid),
            subjectAltName,
            static_cast<size_t>(uriLength + 4));
    }

    mbedtls_entropy_context entropy;
    mbedtls_ctr_drbg_context random;
    bool randomReady = seedRandom(entropy, random);
    std::unique_ptr<unsigned char[]> pem(new (std::nothrow) unsigned char[csrBufferSize]());
    if (!pem) result = -1;
    if (result == 0 && randomReady) {
        result = mbedtls_x509write_csr_pem(
            &request,
            pem.get(),
            csrBufferSize,
            mbedtls_ctr_drbg_random,
            &random);
    } else if (!randomReady) {
        result = -1;
    }
    if (result == 0) csr = reinterpret_cast<const char *>(pem.get());

    if (pem) mbedtls_platform_zeroize(pem.get(), csrBufferSize);
    if (randomReady) mbedtls_ctr_drbg_free(&random);
    mbedtls_entropy_free(&entropy);
    mbedtls_x509write_csr_free(&request);
    mbedtls_pk_free(&key);
    return result == 0 && !csr.isEmpty();
}

bool TlsIdentity::installCertificate(const char *deviceId, const String &certificatePemValue) {
    if (!ready || !validDeviceId(deviceId) || certificatePemValue.isEmpty()) return false;
    if (!certificate.isEmpty() && certificate != certificatePemValue) return false;

    mbedtls_x509_crt parsedCertificate;
    mbedtls_x509_crt_init(&parsedCertificate);
    const int certificateResult = mbedtls_x509_crt_parse(
        &parsedCertificate,
        reinterpret_cast<const unsigned char *>(certificatePemValue.c_str()),
        certificatePemValue.length() + 1);
    mbedtls_pk_context privateKeyContext;
    mbedtls_pk_init(&privateKeyContext);
    const int keyResult = mbedtls_pk_parse_key(
        &privateKeyContext,
        reinterpret_cast<const unsigned char *>(privateKey.c_str()),
        privateKey.length() + 1,
        nullptr,
        0);
    const bool valid = certificateResult == 0
        && keyResult == 0
        && mbedtls_pk_check_pair(&parsedCertificate.pk, &privateKeyContext) == 0
        && certificateCommonNameMatches(parsedCertificate, deviceId);

    bool stored = false;
    if (valid) {
        if (certificate == certificatePemValue) {
            stored = true;
        } else {
            stored = preferences.putString(certificateKey, certificatePemValue) > 0;
            if (stored) certificate = certificatePemValue;
        }
    }

    mbedtls_pk_free(&privateKeyContext);
    mbedtls_x509_crt_free(&parsedCertificate);
    return stored;
}

bool TlsIdentity::installCertificateBase64(const char *deviceId, const String &certificateBase64) {
    if (certificateBase64.isEmpty() || certificateBase64.length() > 6000) return false;
    std::unique_ptr<unsigned char[]> decoded(new (std::nothrow) unsigned char[4096]());
    if (!decoded) return false;
    size_t decodedLength = 0;
    const int result = mbedtls_base64_decode(
        decoded.get(),
        4095,
        &decodedLength,
        reinterpret_cast<const unsigned char *>(certificateBase64.c_str()),
        certificateBase64.length());
    if (result != 0 || decodedLength == 0 || decodedLength >= 4096) {
        mbedtls_platform_zeroize(decoded.get(), 4096);
        return false;
    }
    decoded[decodedLength] = '\0';
    const String pem(reinterpret_cast<const char *>(decoded.get()));
    const bool installed = installCertificate(deviceId, pem);
    mbedtls_platform_zeroize(decoded.get(), 4096);
    return installed;
}

bool TlsIdentity::hasPrivateKey() const { return ready && !privateKey.isEmpty(); }
bool TlsIdentity::hasCertificate() const { return ready && !certificate.isEmpty(); }
const String &TlsIdentity::privateKeyPem() const { return privateKey; }
const String &TlsIdentity::certificatePem() const { return certificate; }

String TlsIdentity::certificateFingerprint() const {
    if (!hasCertificate()) return "";
    mbedtls_x509_crt parsedCertificate;
    mbedtls_x509_crt_init(&parsedCertificate);
    if (mbedtls_x509_crt_parse(
            &parsedCertificate,
            reinterpret_cast<const unsigned char *>(certificate.c_str()),
            certificate.length() + 1) != 0) {
        mbedtls_x509_crt_free(&parsedCertificate);
        return "";
    }

    unsigned char fingerprint[32] = {};
    mbedtls_sha256(parsedCertificate.raw.p, parsedCertificate.raw.len, fingerprint, 0);
    String value;
    for (size_t index = 0; index < sizeof(fingerprint); ++index) {
        if (index > 0) value += ':';
        char hex[3];
        snprintf(hex, sizeof(hex), "%02X", fingerprint[index]);
        value += hex;
    }
    mbedtls_platform_zeroize(fingerprint, sizeof(fingerprint));
    mbedtls_x509_crt_free(&parsedCertificate);
    return value;
}

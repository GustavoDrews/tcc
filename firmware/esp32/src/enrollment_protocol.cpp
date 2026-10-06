#include "enrollment_protocol.h"

#include <cstdio>

namespace {
std::string jsonEscape(const std::string &value) {
    std::string escaped;
    for (const unsigned char character : value) {
        if (character == '"' || character == '\\') {
            escaped += '\\';
            escaped += static_cast<char>(character);
        } else if (character < 0x20) {
            char escape[7];
            snprintf(escape, sizeof(escape), "\\u%04x", character);
            escaped += escape;
        } else {
            escaped += static_cast<char>(character);
        }
    }
    return escaped;
}
}

std::string bytesToHex(const uint8_t *bytes, size_t length) {
    static constexpr char digits[] = "0123456789abcdef";
    std::string result;
    result.reserve(length * 2);
    for (size_t index = 0; index < length; ++index) {
        result += digits[bytes[index] >> 4];
        result += digits[bytes[index] & 0x0f];
    }
    return result;
}

bool normalizeEnrollmentToken(const std::string &token, std::string &normalized) {
    if (token.size() != 64) return false;
    normalized.clear();
    normalized.reserve(token.size());
    for (const unsigned char character : token) {
        if (!((character >= '0' && character <= '9')
            || (character >= 'a' && character <= 'f')
            || (character >= 'A' && character <= 'F'))) return false;
        normalized += character >= 'A' && character <= 'F'
            ? static_cast<char>(character - 'A' + 'a')
            : static_cast<char>(character);
    }
    return true;
}

std::string canonicalEnrollment(uint64_t meterId, const std::string &deviceId, const std::string &publicKey, const std::string &token, const std::string &tlsCsrSha256) {
    std::string normalizedToken;
    normalizeEnrollmentToken(token, normalizedToken);
    std::string normalizedPublicKey = publicKey;
    for (char &character : normalizedPublicKey) {
        if (character >= 'A' && character <= 'F') character = static_cast<char>(character - 'A' + 'a');
    }
    char meterIdText[21];
    snprintf(meterIdText, sizeof(meterIdText), "%llu", static_cast<unsigned long long>(meterId));
    const char *version = tlsCsrSha256.empty() ? "tcc-enrollment-v1" : "tcc-enrollment-v2";
    return std::string(version) + "\nmeterId=" + std::string(meterIdText)
        + "\ndeviceId=" + deviceId
        + "\npublicKey=" + normalizedPublicKey
        + "\nenrollmentToken=" + normalizedToken
        + (tlsCsrSha256.empty() ? "" : "\ntlsCsrSha256=" + tlsCsrSha256);
}

std::string buildEnrollmentPayload(uint64_t meterId, const std::string &deviceId, const std::string &publicKey, const std::string &token, const std::string &proof, const std::string &tlsCsr) {
    std::string normalizedToken;
    normalizeEnrollmentToken(token, normalizedToken);
    char meterIdText[21];
    snprintf(meterIdText, sizeof(meterIdText), "%llu", static_cast<unsigned long long>(meterId));
    return "{\"deviceId\":\"" + jsonEscape(deviceId)
        + "\",\"meterId\":" + meterIdText
        + ",\"publicKey\":\"" + jsonEscape(publicKey)
        + "\",\"enrollmentToken\":\"" + normalizedToken
        + "\",\"proof\":\"" + jsonEscape(proof) + "\""
        + (tlsCsr.empty() ? "}" : ",\"tlsCsr\":\"" + jsonEscape(tlsCsr) + "\"}");
}

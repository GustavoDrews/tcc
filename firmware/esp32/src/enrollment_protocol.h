#pragma once

#include <stdint.h>
#include <string>

std::string bytesToHex(const uint8_t *bytes, size_t length);
bool normalizeEnrollmentToken(const std::string &token, std::string &normalized);
std::string canonicalEnrollment(uint64_t meterId, const std::string &deviceId, const std::string &publicKey, const std::string &token, const std::string &tlsCsrSha256 = "");
std::string buildEnrollmentPayload(uint64_t meterId, const std::string &deviceId, const std::string &publicKey, const std::string &token, const std::string &proof, const std::string &tlsCsr = "");

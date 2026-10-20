#pragma once

#include <stdint.h>
#include <string>

/// Codifica bytes em hexadecimal minúsculo, sem prefixo.
std::string bytesToHex(const uint8_t *bytes, size_t length);
/// Aceita exatamente 64 caracteres hexadecimais e devolve o token em minúsculas; false para qualquer outro formato.
bool normalizeEnrollmentToken(const std::string &token, std::string &normalized);
/// Texto canônico assinado como prova de posse: "tcc-enrollment-v2" quando tlsCsrSha256 é informado,
/// "tcc-enrollment-v1" sem CSR. Pareado com services/oracle/src/enrollment.ts.
std::string canonicalEnrollment(uint64_t meterId, const std::string &deviceId, const std::string &publicKey, const std::string &token, const std::string &tlsCsrSha256 = "");
/// Corpo JSON de POST /enrollment. Nunca inclui chave privada (verificado em test_enrollment).
std::string buildEnrollmentPayload(uint64_t meterId, const std::string &deviceId, const std::string &publicKey, const std::string &token, const std::string &proof, const std::string &tlsCsr = "");

#pragma once

#include <stdint.h>
#include <string>

/// Hex minúsculo, sem prefixo.
std::string bytesParaHex(const uint8_t *bytes, size_t tamanho);
/// Aceita exatamente 64 caracteres hex e devolve o token em minúsculas; false para qualquer outro formato.
bool normalizarTokenAtivacao(const std::string &token, std::string &normalizado);
/// Texto canônico assinado como prova de posse ("tcc-ativacao-v1"). Par de services/oracle/src/ativacao.ts.
std::string textoCanonicoAtivacao(uint64_t idMedidor, const std::string &idDispositivo, const std::string &chavePublica, const std::string &token, const std::string &csrTlsSha256);
/// Corpo JSON de POST /ativacao. Nunca leva a chave privada (test_ativacao confere).
std::string montarPayloadAtivacao(uint64_t idMedidor, const std::string &idDispositivo, const std::string &chavePublica, const std::string &token, const std::string &prova, const std::string &csrTls);

#pragma once

#include "medicao.h"
#include <Arduino.h>
#include <stdint.h>

/// Texto canônico da leitura, um campo por linha. Par de services/oracle/src/canonico.ts; especificação em
/// docs/protocol/esp32-oracle.md.
String textoCanonicoLeitura(uint64_t sequencia, const Medicao &medicao);
/// Assina com Ed25519 o SHA-256 do texto canônico.
bool assinarLeitura(uint64_t sequencia, const Medicao &medicao, const uint8_t *chavePrivada, const uint8_t *chavePublica, uint8_t *assinatura);
/// Corpo JSON de POST /leituras, com a assinatura em hex.
String montarPayload(uint64_t sequencia, const Medicao &medicao, const uint8_t *assinatura);

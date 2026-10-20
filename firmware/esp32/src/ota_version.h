#pragma once

#include <stdint.h>

// Interpreta "major.minor.patch"; rejeita qualquer outro formato.
bool parseVersion(const char *text, uint32_t out[3]);

// Versão de firmware on-chain: major * 10000 + minor * 100 + patch ("1.1.0" -> 10100).
// Retorna 0 (nunca uma versão válida) quando o texto é malformado, minor/patch passam de 99 ou o resultado seria 0.
uint32_t encodeVersion(const char *text);

// Instala só uma versão diferente cujo securityVersion não esteja abaixo do piso anti-rollback local.
// Uma versão menor com o mesmo securityVersion é permitida: é o rollback comandado pela distribuidora.
// failedVersion já foi instalada uma vez e sofreu rollback: tentar de novo entraria em laço instalar -> rollback.
bool shouldInstallFirmware(uint32_t running, uint32_t target, uint32_t targetSecurityVersion, uint32_t securityFloor,
                           uint32_t failedVersion);

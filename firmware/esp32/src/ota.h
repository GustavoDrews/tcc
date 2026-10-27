#pragma once

#include <stdint.h>

// Abre o namespace NVS "ota". Quando a imagem em execução já é válida, eleva o piso anti-rollback e
// registra como falha uma versão tentada antes que não é a que está rodando (ela sofreu rollback).
bool beginOtaState(uint32_t runningVersion);
// Última versão que sofreu rollback ou cujo binário não coincidiu com o hash on-chain; 0 se nenhuma.
uint32_t failedFirmwareVersion();
// Menor securityVersion que este dispositivo ainda aceita instalar (persistido, nunca diminui).
uint32_t otaSecurityFloor();
// Período de envio (s) recebido por último da distribuidora; 0 = padrão compilado.
uint32_t storedReportIntervalSeconds();
bool storeReportIntervalSeconds(uint32_t seconds);

// Verdadeiro enquanto uma imagem recém-instalada ainda não provou que alcança o Oracle (rollback do bootloader armado).
bool firmwarePendingVerification();
// Marca a imagem em execução como válida, cancela o rollback e eleva o piso anti-rollback.
void confirmRunningFirmware();
// Marca a imagem em execução como inválida e reinicia na anterior.
void rollbackRunningFirmware();

// Falso enquanto a versão estiver em espera após falha de download ou de gravação (ver otaRetryDelaySeconds).
bool firmwareRetryDue(uint32_t version);
// SHA-256 (64 hex minúsculos) da imagem em execução, lido da flash: os mesmos bytes do .bin publicado, então
// coincide com o firmwareHash on-chain da build publicada. Calculado uma vez e guardado; vazio se a leitura falhar.
// É automedição autodeclarada: sem Secure Boot ativo, não prova ao Oracle que a imagem não foi adulterada.
const char *runningImageSha256Hex();
// Baixa /firmware/<versão>.bin, confere o SHA-256 com expectedSha256Hex (o firmwareHash on-chain),
// instala e reinicia. Retorna false (mantendo o firmware atual) em qualquer falha; falhas de rede ou de gravação
// adiam a próxima tentativa da mesma versão.
bool installFirmware(uint32_t version, const char *expectedSha256Hex);

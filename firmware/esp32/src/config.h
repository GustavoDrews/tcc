#pragma once

#include <Arduino.h>
#include "calibracao.h"

#if __has_include("segredos.h")
#include "segredos.h"
#endif

#if __has_include("ca_tls.h")
#include "ca_tls.h"
#else
#include "ca_tls.example.h"
#endif

// Só informativa: sai no boot e vai no cadastro do medidor; o contrato não usa.
#ifndef VERSAO_FIRMWARE
#define VERSAO_FIRMWARE "2.0.0"
#endif

// Medidor on-chain; sobrescreva em segredos.h quando o cadastro der outro id.
#ifndef ID_MEDIDOR
#define ID_MEDIDOR 1
#endif

#ifndef WIFI_SSID
#define WIFI_SSID "TROQUE_AQUI"
#endif

#ifndef WIFI_SENHA
#define WIFI_SENHA "TROQUE_AQUI"
#endif

#ifndef ORACLE_HOST
#define ORACLE_HOST "192.168.1.100"
#endif

#ifndef ORACLE_PORTA
#define ORACLE_PORTA 3001
#endif

#ifndef ORACLE_PORTA_ATIVACAO
#define ORACLE_PORTA_ATIVACAO 3002
#endif

#ifndef ORACLE_NOME_SERVIDOR_TLS
#define ORACLE_NOME_SERVIDOR_TLS ORACLE_HOST
#endif

// Uma transação on-chain por medidor por período. Produção: 24 h; para demonstrar, -D INTERVALO_ENVIO_MS=30000.
#ifndef INTERVALO_ENVIO_MS
#define INTERVALO_ENVIO_MS 86400000UL
#endif

#ifndef INTERVALO_GRAVACAO_ENERGIA_MS
#define INTERVALO_GRAVACAO_ENERGIA_MS 300000UL
#endif

// Os #ifndef acima podem vir de src/segredos.h ou de -D no build; o resto é constante do protótipo.
namespace Config {
// TESTE_SENSOR só diagnostica (nunca assina nem envia); SIMULACAO exercita o protocolo inteiro com carga simulada;
// REAL usa os sensores e só envia com calibracaoValida.
enum class ModoFirmware {
	TESTE_SENSOR,
	SIMULACAO,
	REAL,
};

constexpr char idDispositivo[] = "ESP32-001";
constexpr uint64_t idMedidor = ID_MEDIDOR;
// A energia acumula a cada medição, seja qual for o período de envio.
constexpr uint32_t intervaloMedicaoMs = 5000;
constexpr uint32_t intervaloEnvioMs = INTERVALO_ENVIO_MS;
// Grava o contador na NVS de tempos em tempos; limita o que se perde num reset inesperado.
constexpr uint32_t intervaloGravacaoEnergiaMs = INTERVALO_GRAVACAO_ENERGIA_MS;
// Reenvio do mesmo payload quando o resultado é desconhecido (timeout, 5xx, rede).
constexpr uint32_t intervaloReenvioMs = 10000;
// Espera antes de montar um payload novo depois de uma recusa 4xx.
constexpr uint32_t intervaloReenvioRecusadoMs = 300000;
static_assert(intervaloEnvioMs >= 1000, "INTERVALO_ENVIO_MS precisa ser de pelo menos um segundo");
static_assert(intervaloGravacaoEnergiaMs >= 60000, "gravar mais de uma vez por minuto desgasta a flash da NVS");
constexpr uint32_t prazoHttpMs = 5000;
constexpr char versaoFirmware[] = VERSAO_FIRMWARE;
// Consulta a trava de violação on-chain (a distribuidora pode ter regularizado o medidor).
constexpr uint32_t intervaloSincronizacaoConfigMs = 300000;
constexpr uint16_t portaOracle = ORACLE_PORTA;
constexpr uint16_t portaAtivacao = ORACLE_PORTA_ATIVACAO;
constexpr time_t epochMinimoValido = 1700000000;
constexpr char caminhoLeituras[] = "/leituras";
constexpr char caminhoConfigDispositivo[] = "/config-dispositivo";
constexpr char caminhoAtivacao[] = "/ativacao";

constexpr ModoFirmware modoFirmware = ModoFirmware::REAL;
constexpr bool calibracaoValida = true;
constexpr uint8_t pinoAdcTensao = 35;
constexpr uint8_t pinoAdcCorrente = 34;
constexpr uint32_t taxaAmostragemHz = 4000;
constexpr uint32_t quantidadeAmostras = 4000;
// Calibração de bancada (2026-10-27): V_ref = 222 V (multímetro ACV), I_ref = nominal da lâmpada incandescente de
// 40 W. Método e logs em README.md e calibracao/.
constexpr double fatorCalibracaoTensao = 0.551036;
constexpr double fatorCalibracaoCorrente = 0.00063108;
constexpr ConfigCalibracao calibracao = {
	fatorCalibracaoTensao,
	fatorCalibracaoCorrente,
	calibracaoValida,
};
constexpr double potenciaAparenteMinimaVa = 0.1;
constexpr uint16_t margemSaturacaoAdc = 50;
constexpr uint32_t intervaloRelatorioSensorMs = 250;
}

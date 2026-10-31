#pragma once

#include <Arduino.h>
#include "identidade_tls.h"

/// WIFI_SSID/WIFI_SENHA de segredos.h; espera até 20 s.
bool conectarWiFi();
/// POST /leituras por mTLS (CA do Oracle fixada). Devolve o código HTTP ou um erro negativo: -1000 falha de TLS ou
/// conexão, -1002 relógio sem NTP, -1003 resposta inválida, -1004 sem certificado de cliente.
int postarLeitura(const String &payload, const IdentidadeTls &identidadeTls);
/// POST /ativacao por HTTPS autenticado só pelo servidor (sem certificado de cliente). Mesmos códigos negativos.
int postarAtivacao(const String &payload);
// POST mTLS da consulta de configuração; o corpo da resposta (até 1 KB) volta em corpoResposta.
int postarConfigDispositivo(const String &payload, const IdentidadeTls &identidadeTls, String &corpoResposta);

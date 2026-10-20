#pragma once

#include <Arduino.h>
#include "tls_identity.h"

/// Conecta ao Wi-Fi (WIFI_SSID/WIFI_PASSWORD de secrets.h), esperando até 20 s; retorna false se não conectar.
bool connectWiFi();
/// POST /readings via mTLS (CA do Oracle fixada). Retorna o status HTTP ou um erro negativo:
/// -1000 falha de TLS/conexão, -1002 relógio sem NTP, -1003 resposta inválida, -1004 sem certificado de cliente.
int postReading(const String &payload, const TlsIdentity &tlsIdentity);
/// POST /enrollment via HTTPS autenticado só pelo servidor (sem certificado de cliente). Mesmos códigos negativos.
int postEnrollment(const String &payload);
// POST mTLS da consulta de configuração remota; o corpo da resposta (até 1 KB) volta em responseBody.
int postDeviceConfig(const String &payload, const TlsIdentity &tlsIdentity, String &responseBody);

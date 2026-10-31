#include "transporte.h"

#include "config.h"
#include <WiFiClientSecure.h>
#include <WiFi.h>
#include <time.h>

bool conectarWiFi() {
    if (WiFi.status() == WL_CONNECTED) return true;
    Serial.printf("[WIFI] Conectando a %s\n", WIFI_SSID);
    WiFi.begin(WIFI_SSID, WIFI_SENHA);
    const uint32_t inicio = millis();
    while (WiFi.status() != WL_CONNECTED && millis() - inicio < 20000) {
        delay(250);
        Serial.print(".");
    }
    Serial.println();
    if (WiFi.status() != WL_CONNECTED) {
        Serial.println("[WIFI] Falha na conexão");
        return false;
    }
    Serial.printf("[WIFI] IP: %s\n", WiFi.localIP().toString().c_str());
    return true;
}

namespace {
constexpr int32_t maxBytesResposta = 1024;

void lerCorpoResposta(WiFiClientSecure &cliente, String &corpo) {
    int32_t tamanhoConteudo = -1;
    while (cliente.connected() || cliente.available()) {
        String cabecalho = cliente.readStringUntil('\n');
        cabecalho.trim();
        if (cabecalho.isEmpty()) break;
        if (cabecalho.length() > 15 && cabecalho.substring(0, 15).equalsIgnoreCase("content-length:")) {
            tamanhoConteudo = cabecalho.substring(15).toInt();
        }
    }
    if (tamanhoConteudo <= 0 || tamanhoConteudo > maxBytesResposta) return;
    corpo.reserve(tamanhoConteudo);
    const uint32_t inicio = millis();
    while (corpo.length() < static_cast<size_t>(tamanhoConteudo) && millis() - inicio < Config::prazoHttpMs) {
        if (cliente.available()) corpo += static_cast<char>(cliente.read());
        else if (!cliente.connected()) break;
        else delay(1);
    }
}

int postarPayload(const char *caminho, uint16_t porta, const String &payload, const IdentidadeTls *identidadeTls,
                  String *corpoResposta = nullptr) {
    if (time(nullptr) < Config::epochMinimoValido) {
        Serial.println("[NTP] Relógio não sincronizado; envio TLS ignorado");
        return -1002;
    }
    if (identidadeTls != nullptr && (!identidadeTls->hasChavePrivada() || !identidadeTls->hasCertificado())) {
        Serial.println("[TLS] Falta o certificado de cliente");
        return -1004;
    }

    WiFiClientSecure cliente;
    cliente.setCACert(CERT_CA_ORACLE);
    cliente.setTimeout(Config::prazoHttpMs / 1000);
    // O setTimeout do WiFiClientSecure só vale para conexão e socket (o _timeout dele esconde o do Stream). Sem isto,
    // o readStringUntil desiste no 1 s padrão do Stream enquanto o Oracle ainda espera o recibo.
    static_cast<Stream &>(cliente).setTimeout(Config::prazoHttpMs);
    if (identidadeTls != nullptr) {
        cliente.setCertificate(identidadeTls->certificadoPem().c_str());
        cliente.setPrivateKey(identidadeTls->chavePrivadaPem().c_str());
        Serial.printf("[TLS] Identidade do cliente: %s\n", Config::idDispositivo);
        Serial.println("[TLS] Autenticação mútua ativada");
    }
    Serial.printf("[TLS] Conectando ao Oracle %s:%u\n", ORACLE_HOST, porta);
    IPAddress enderecoOracle;
    const bool isEnderecoIp = enderecoOracle.fromString(ORACLE_HOST);
    const bool conectado = isEnderecoIp
        ? cliente.connect(enderecoOracle, porta, ORACLE_NOME_SERVIDOR_TLS, CERT_CA_ORACLE,
                          identidadeTls == nullptr ? nullptr : identidadeTls->certificadoPem().c_str(),
                          identidadeTls == nullptr ? nullptr : identidadeTls->chavePrivadaPem().c_str())
        : cliente.connect(ORACLE_HOST, porta);
    if (!conectado) {
        char erroTls[96] = {};
        cliente.lastError(erroTls, sizeof(erroTls));
        if (identidadeTls != nullptr) Serial.printf("[TLS] Falha no handshake mTLS: %s\n", erroTls);
        else Serial.printf("[TLS] Falha no handshake TLS ou na verificação do certificado do servidor: %s\n", erroTls);
        cliente.stop();
        return -1000;
    }
    Serial.println("[TLS] Certificado do servidor conferido");
    if (identidadeTls != nullptr) Serial.println("[TLS] Certificado de cliente aceito");

    Serial.printf("[HTTP] POST %s por HTTPS\n", caminho);
    cliente.print("POST ");
    cliente.print(caminho);
    cliente.print(" HTTP/1.1\r\nHost: ");
    cliente.print(ORACLE_NOME_SERVIDOR_TLS);
    cliente.print(":");
    cliente.print(porta);
    cliente.print("\r\nContent-Type: application/json\r\nContent-Length: ");
    cliente.print(payload.length());
    cliente.print("\r\nConnection: close\r\n\r\n");
    cliente.print(payload);

    const String linhaStatus = cliente.readStringUntil('\n');
    const int separador = linhaStatus.indexOf(' ');
    const int codigo = separador >= 0
        ? linhaStatus.substring(separador + 1).toInt()
        : -1003;
    if (codigo <= 0) {
        Serial.println("[HTTP] Resposta inválida do Oracle");
    } else {
        Serial.printf("[ORACLE] Resposta HTTPS: %d\n", codigo);
        if (corpoResposta != nullptr) lerCorpoResposta(cliente, *corpoResposta);
    }
    cliente.stop();
    return codigo;
}
}

int postarLeitura(const String &payload, const IdentidadeTls &identidadeTls) {
    return postarPayload(Config::caminhoLeituras, Config::portaOracle, payload, &identidadeTls);
}

int postarAtivacao(const String &payload) {
    return postarPayload(Config::caminhoAtivacao, Config::portaAtivacao, payload, nullptr);
}

int postarConfigDispositivo(const String &payload, const IdentidadeTls &identidadeTls, String &corpoResposta) {
    corpoResposta = "";
    return postarPayload(Config::caminhoConfigDispositivo, Config::portaOracle, payload, &identidadeTls, &corpoResposta);
}

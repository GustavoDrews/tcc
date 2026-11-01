#include "protocolo.h"

#include "config.h"
#include "cripto.h"
#include <ArduinoJson.h>
#include <mbedtls/sha256.h>

String textoCanonicoLeitura(uint64_t sequencia, const Medicao &medicao) {
    String texto;
    texto.reserve(256);
    texto += "versao=2\n";
    texto += "idMedidor=" + String(Config::idMedidor) + "\n";
    texto += "idDispositivo=" + String(Config::idDispositivo) + "\n";
    texto += "sequencia=" + String(sequencia) + "\n";
    texto += "timestamp=" + String(medicao.timestamp) + "\n";
    texto += "tensaoMv=" + String(medicao.tensaoMv) + "\n";
    texto += "correnteMa=" + String(medicao.correnteMa) + "\n";
    texto += "potenciaAtivaMw=" + String(medicao.potenciaAtivaMw) + "\n";
    texto += "energiaWh=" + String(medicao.energiaWh) + "\n";
    texto += "fatorPotencia=" + String(medicao.fatorPotencia) + "\n";
    texto += "violacaoDetectada=" + String(medicao.violacaoDetectada ? "true" : "false");
    return texto;
}

bool assinarLeitura(uint64_t sequencia, const Medicao &medicao, const uint8_t *chavePrivada, const uint8_t *chavePublica, uint8_t *assinatura) {
    const String canonico = textoCanonicoLeitura(sequencia, medicao);
    uint8_t hash[32];
    mbedtls_sha256(reinterpret_cast<const uint8_t *>(canonico.c_str()), canonico.length(), hash, 0);
    return assinarHash(hash, sizeof(hash), chavePrivada, chavePublica, assinatura);
}

String montarPayload(uint64_t sequencia, const Medicao &medicao, const uint8_t *assinatura) {
    JsonDocument documento;
    documento["idMedidor"] = Config::idMedidor;
    documento["idDispositivo"] = Config::idDispositivo;
    documento["sequencia"] = sequencia;
    documento["timestamp"] = medicao.timestamp;
    documento["tensaoMv"] = medicao.tensaoMv;
    documento["correnteMa"] = medicao.correnteMa;
    documento["potenciaAtivaMw"] = medicao.potenciaAtivaMw;
    documento["energiaWh"] = medicao.energiaWh;
    documento["fatorPotencia"] = medicao.fatorPotencia;
    documento["violacaoDetectada"] = medicao.violacaoDetectada;

    String assinaturaHex = "0x";
    for (size_t indice = 0; indice < 64; ++indice) {
        char textoByte[3];
        snprintf(textoByte, sizeof(textoByte), "%02x", assinatura[indice]);
        assinaturaHex += textoByte;
    }
    documento["assinatura"] = assinaturaHex;

    String payload;
    serializeJson(documento, payload);
    return payload;
}

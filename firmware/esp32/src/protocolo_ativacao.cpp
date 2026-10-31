#include "protocolo_ativacao.h"

#include <cstdio>

namespace {
std::string escaparJson(const std::string &valor) {
    std::string escapado;
    for (const unsigned char caractere : valor) {
        if (caractere == '"' || caractere == '\\') {
            escapado += '\\';
            escapado += static_cast<char>(caractere);
        } else if (caractere < 0x20) {
            char escape[7];
            snprintf(escape, sizeof(escape), "\\u%04x", caractere);
            escapado += escape;
        } else {
            escapado += static_cast<char>(caractere);
        }
    }
    return escapado;
}

std::string textoIdMedidor(uint64_t idMedidor) {
    char texto[21];
    snprintf(texto, sizeof(texto), "%llu", static_cast<unsigned long long>(idMedidor));
    return texto;
}
}

std::string bytesParaHex(const uint8_t *bytes, size_t tamanho) {
    static constexpr char digitos[] = "0123456789abcdef";
    std::string resultado;
    resultado.reserve(tamanho * 2);
    for (size_t indice = 0; indice < tamanho; ++indice) {
        resultado += digitos[bytes[indice] >> 4];
        resultado += digitos[bytes[indice] & 0x0f];
    }
    return resultado;
}

bool normalizarTokenAtivacao(const std::string &token, std::string &normalizado) {
    if (token.size() != 64) return false;
    normalizado.clear();
    normalizado.reserve(token.size());
    for (const unsigned char caractere : token) {
        if (!((caractere >= '0' && caractere <= '9')
            || (caractere >= 'a' && caractere <= 'f')
            || (caractere >= 'A' && caractere <= 'F'))) return false;
        normalizado += caractere >= 'A' && caractere <= 'F'
            ? static_cast<char>(caractere - 'A' + 'a')
            : static_cast<char>(caractere);
    }
    return true;
}

std::string textoCanonicoAtivacao(uint64_t idMedidor, const std::string &idDispositivo, const std::string &chavePublica, const std::string &token, const std::string &csrTlsSha256) {
    std::string tokenNormalizado;
    normalizarTokenAtivacao(token, tokenNormalizado);
    std::string chaveNormalizada = chavePublica;
    for (char &caractere : chaveNormalizada) {
        if (caractere >= 'A' && caractere <= 'F') caractere = static_cast<char>(caractere - 'A' + 'a');
    }
    return "tcc-ativacao-v1\nidMedidor=" + textoIdMedidor(idMedidor)
        + "\nidDispositivo=" + idDispositivo
        + "\nchavePublica=" + chaveNormalizada
        + "\ntokenAtivacao=" + tokenNormalizado
        + "\ncsrTlsSha256=" + csrTlsSha256;
}

std::string montarPayloadAtivacao(uint64_t idMedidor, const std::string &idDispositivo, const std::string &chavePublica, const std::string &token, const std::string &prova, const std::string &csrTls) {
    std::string tokenNormalizado;
    normalizarTokenAtivacao(token, tokenNormalizado);
    return "{\"idDispositivo\":\"" + escaparJson(idDispositivo)
        + "\",\"idMedidor\":" + textoIdMedidor(idMedidor)
        + ",\"chavePublica\":\"" + escaparJson(chavePublica)
        + "\",\"tokenAtivacao\":\"" + tokenNormalizado
        + "\",\"prova\":\"" + escaparJson(prova)
        + "\",\"csrTls\":\"" + escaparJson(csrTls) + "\"}";
}

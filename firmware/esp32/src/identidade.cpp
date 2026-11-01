#include "identidade.h"

#include "config.h"
#include <Ed25519.h>
#include <Preferences.h>

namespace {
Preferences preferencias;
constexpr char nomeNamespace[] = "identidade";
constexpr char chaveNvsPrivada[] = "privada";
constexpr char chaveNvsPublica[] = "publica";
constexpr char chaveNvsProvisionado[] = "provisionado";
}

bool Identidade::iniciar() {
    if (!preferencias.begin(nomeNamespace, false)) return false;
    if (!provisionamento_.iniciar(*this)) return false;
    pronta_ = carregar();
    if (!pronta_ && provisionamento_.isProvisionado()) return false;
    if (!pronta_) pronta_ = gerarEGravar();
    return pronta_;
}

bool Identidade::carregar() {
    if (preferencias.getBytesLength(chaveNvsPrivada) != sizeof(bytesChavePrivada_)) return false;
    if (preferencias.getBytesLength(chaveNvsPublica) != sizeof(bytesChavePublica_)) return false;
    preferencias.getBytes(chaveNvsPrivada, bytesChavePrivada_, sizeof(bytesChavePrivada_));
    preferencias.getBytes(chaveNvsPublica, bytesChavePublica_, sizeof(bytesChavePublica_));
    return true;
}

bool Identidade::gerarEGravar() {
    Ed25519::generatePrivateKey(bytesChavePrivada_);
    Ed25519::derivePublicKey(bytesChavePublica_, bytesChavePrivada_);
    return preferencias.putBytes(chaveNvsPrivada, bytesChavePrivada_, sizeof(bytesChavePrivada_)) == sizeof(bytesChavePrivada_)
        && preferencias.putBytes(chaveNvsPublica, bytesChavePublica_, sizeof(bytesChavePublica_)) == sizeof(bytesChavePublica_);
}

const uint8_t *Identidade::chavePrivada() const { return pronta_ ? bytesChavePrivada_ : nullptr; }
const uint8_t *Identidade::chavePublica() const { return pronta_ ? bytesChavePublica_ : nullptr; }
bool Identidade::isProvisionado() const { return provisionamento_.isProvisionado(); }
bool Identidade::isTlsProvisionado() const { return provisionamento_.isTlsProvisionado(); }
bool Identidade::marcarProvisionado() { return pronta_ && provisionamento_.marcarProvisionado(); }
bool Identidade::marcarTlsProvisionado() { return pronta_ && provisionamento_.marcarTlsProvisionado(); }

bool Identidade::ler(uint8_t &valor, bool &encontrado) {
    encontrado = preferencias.isKey(chaveNvsProvisionado);
    valor = encontrado ? preferencias.getUChar(chaveNvsProvisionado, 0) : 0;
    return true;
}

bool Identidade::gravar(uint8_t valor) {
    return preferencias.putUChar(chaveNvsProvisionado, valor) == sizeof(valor);
}

void Identidade::imprimirIdentidadePublica() const {
    Serial.printf("[IDENTIDADE] ID do dispositivo: %s\n", Config::idDispositivo);
    Serial.printf("[IDENTIDADE] ID do medidor: %llu\n", Config::idMedidor);
    Serial.print("[IDENTIDADE] Chave pública: 0x");
    for (uint8_t byte : bytesChavePublica_) Serial.printf("%02x", byte);
    Serial.println();
}

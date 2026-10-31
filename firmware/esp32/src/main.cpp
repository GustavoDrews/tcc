#include <Arduino.h>
#include <time.h>
#include <WiFi.h>

#include "agendador_envio.h"
#include "armazenamento_sequencia.h"
#include "config.h"
#include "cripto.h"
#include "identidade.h"
#include "identidade_tls.h"
#include "medicao.h"
#include "protocolo.h"
#include "protocolo_ativacao.h"
#include "sensores.h"
#include "simulador_violacao.h"
#include "transporte.h"
#include <ArduinoJson.h>
#include <mbedtls/sha256.h>
#include <string>

namespace {
Identidade identidade;
IdentidadeTls identidadeTls;
ArmazenamentoSequencia armazenamentoSequencia;
SimuladorViolacao simuladorViolacao;
FonteViolacao &fonteViolacao = simuladorViolacao;
AgendadorEnvio agendadorEnvio(armazenamentoSequencia, {
    Config::intervaloGravacaoEnergiaMs,
    Config::intervaloEnvioMs / 1000,
    Config::intervaloReenvioMs,
    Config::intervaloReenvioRecusadoMs,
});
uint32_t proximaMedicaoEm = 0;
uint32_t ultimaMedicaoEm = 0;
uint32_t proximaTentativaAtivacaoEm = 0;
uint32_t proximaSincronizacaoConfigEm = 0;
bool sincronizacaoConfigPedida = false;
String linhaSerial;
String tokenAtivacaoPendente;
Medicao ultimaMedicao = {};
bool hasMedicao = false;

void imprimirEstadoViolacao() {
    Serial.printf("[VIOLACAO] Estado: %s\n", fonteViolacao.ler() ? "DETECTADA" : "NORMAL");
}

// O payload fica guardado para os reenvios até o resultado ser conhecido.
class EnviadorLeituraOracle final : public EnviadorLeitura {
public:
    bool preparar(uint64_t epoch, uint64_t energiaWh, bool violacaoDetectada) override {
        if (!hasMedicao) return false;
        uint64_t sequencia;
        if (!armazenamentoSequencia.reservarProxima(sequencia)) {
            Serial.println("[SEQUENCIA] Não foi possível reservar a próxima sequência");
            return false;
        }
        Medicao medicao = ultimaMedicao;
        medicao.timestamp = epoch;
        medicao.energiaWh = energiaWh;
        medicao.violacaoDetectada = violacaoDetectada;
        uint8_t assinatura[64] = {};
        if (!assinarLeitura(sequencia, medicao, identidade.chavePrivada(), identidade.chavePublica(), assinatura)) {
            Serial.println("[CRIPTO] Falha na assinatura");
            return false;
        }
        payload_ = montarPayload(sequencia, medicao, assinatura);
        Serial.printf("[ENVIO] sequencia=%llu energiaWh=%llu violacaoDetectada=%s\n",
                      sequencia, energiaWh, violacaoDetectada ? "true" : "false");
        return true;
    }

    int enviar() override {
        if (!conectarWiFi()) return -1001;
        const int codigo = postarLeitura(payload_, identidadeTls);
        Serial.printf("[ORACLE] Resposta: %d\n", codigo);
        return codigo;
    }

private:
    String payload_;
};

EnviadorLeituraOracle enviadorLeitura;

// POST /config-dispositivo por mTLS, corpo vazio. Solta a trava local de violação quando a distribuidora regularizou o
// medidor on-chain. True quando o Oracle respondeu 200.
bool sincronizarConfigDispositivo() {
    if (!conectarWiFi()) return false;
    String corpo;
    const int codigo = postarConfigDispositivo("{}", identidadeTls, corpo);
    if (codigo != 200) {
        Serial.printf("[CONFIG] Falha na sincronização: %d\n", codigo);
        return false;
    }

    JsonDocument config;
    if (deserializeJson(config, corpo) != DeserializationError::Ok) {
        Serial.println("[CONFIG] Resposta de configuração inválida");
        return true;
    }
    // Campo ausente mantém a trava local.
    if (!(config["violacaoDetectada"] | true) && agendadorEnvio.limparViolacaoConfirmada()) {
        Serial.println("[VIOLACAO] Regularizada on-chain pela distribuidora; voltando a enviar o estado do sensor local");
    }
    return true;
}

bool isMedicaoPermitida() {
    return Config::modoFirmware == Config::ModoFirmware::SIMULACAO
        || calibracaoPermiteEnvioReal(Config::calibracao);
}

// Roda a cada intervaloMedicaoMs, com ou sem rede, ativação ou período de envio.
void medirSeVencido() {
    const uint32_t agoraMs = millis();
    if (static_cast<int32_t>(agoraMs - proximaMedicaoEm) < 0) return;
    proximaMedicaoEm = agoraMs + Config::intervaloMedicaoMs;
    const double horasDecorridas = static_cast<double>(agoraMs - ultimaMedicaoEm) / 3600000.0;
    ultimaMedicaoEm = agoraMs;

    Medicao medicao;
    if (Config::modoFirmware == Config::ModoFirmware::SIMULACAO) {
        medicao = criarMedicaoSimulada(0, 0);
    } else {
        MedicaoBruta bruta;
        if (!capturarMedicaoBruta(0, bruta) || !converterMedicaoBruta(bruta, Config::calibracao, medicao)) {
            Serial.println("[MEDICAO] Calibração não validada");
            return;
        }
    }
    agendadorEnvio.adicionarEnergia(static_cast<double>(medicao.potenciaAtivaMw) / 1000.0, horasDecorridas);
    ultimaMedicao = medicao;
    hasMedicao = true;
}

uint64_t epochValido() {
    const time_t agora = time(nullptr);
    return agora < Config::epochMinimoValido ? 0 : static_cast<uint64_t>(agora);
}

void processarComandosSerial() {
    while (Serial.available() > 0) {
        const char comando = static_cast<char>(Serial.read());
        if (comando == '\r') continue;
        if (comando == '\n') {
            if (linhaSerial.startsWith("e:")) {
                if (identidade.isTlsProvisionado()) {
                    Serial.println("[ATIVACAO] A identidade TLS já está provisionada");
                } else {
                    std::string normalizado;
                    const std::string token = linhaSerial.substring(2).c_str();
                    if (normalizarTokenAtivacao(token, normalizado)) {
                        tokenAtivacaoPendente = normalizado.c_str();
                        Serial.println("[ATIVACAO] Token aceito, só na memória volátil");
                    } else {
                        Serial.println("[ATIVACAO] Token inválido; esperava 64 caracteres hex");
                    }
                }
            } else if (linhaSerial.startsWith("c:")) {
                if (!identidade.isProvisionado()) {
                    Serial.println("[TLS] Conclua a ativação Ed25519 antes de importar o certificado");
                } else if (!identidadeTls.instalarCertificadoBase64(Config::idDispositivo, linhaSerial.substring(2))) {
                    Serial.println("[TLS] Certificado de cliente recusado");
                } else if (!identidade.marcarTlsProvisionado()) {
                    Serial.println("[TLS] Certificado gravado, mas falhou a gravação do estado TLS");
                } else {
                    Serial.printf("[TLS] Identidade do cliente: %s\n", Config::idDispositivo);
                    Serial.printf("[TLS] Impressão digital do certificado: %s\n", identidadeTls.impressaoDigitalCertificado().c_str());
                    Serial.println("[TLS] TLS_PROVISIONADO");
                }
            }
            linhaSerial = "";
            continue;
        }
        if (linhaSerial.length() == 0 && comando == 'o') {
            sincronizacaoConfigPedida = true;
            continue;
        }
        if (linhaSerial.length() == 0 && (comando == 't' || comando == 'r')) {
            if (fonteViolacao.processarComando(comando)) imprimirEstadoViolacao();
            continue;
        }
        if (linhaSerial.length() < 6000) {
            linhaSerial += comando;
        } else {
            linhaSerial = "";
        }
    }
}

void tentarAtivacao() {
    if (identidade.isTlsProvisionado() || tokenAtivacaoPendente.isEmpty()) return;
    if (static_cast<int32_t>(millis() - proximaTentativaAtivacaoEm) < 0) return;
    proximaTentativaAtivacaoEm = millis() + Config::intervaloMedicaoMs;
    if (time(nullptr) < Config::epochMinimoValido) {
        Serial.println("[NTP] Sem hora certa; aguardando antes do TLS da ativação");
        return;
    }

    const std::string chavePublica = "0x" + bytesParaHex(identidade.chavePublica(), 32);
    String csrTls;
    if (!identidadeTls.criarCsr(Config::idDispositivo, csrTls)) {
        Serial.println("[TLS] Falha ao gerar o CSR");
        return;
    }
    const std::string token = tokenAtivacaoPendente.c_str();
    uint8_t hashCsrTls[32];
    mbedtls_sha256(reinterpret_cast<const uint8_t *>(csrTls.c_str()), csrTls.length(), hashCsrTls, 0);
    const std::string canonico = textoCanonicoAtivacao(
        Config::idMedidor,
        Config::idDispositivo,
        chavePublica,
        token,
        bytesParaHex(hashCsrTls, sizeof(hashCsrTls)));
    uint8_t hash[32];
    mbedtls_sha256(reinterpret_cast<const uint8_t *>(canonico.data()), canonico.size(), hash, 0);
    uint8_t prova[64] = {};
    if (!assinarHash(hash, sizeof(hash), identidade.chavePrivada(), identidade.chavePublica(), prova)) {
        Serial.println("[ATIVACAO] Falha ao assinar a prova");
        return;
    }

    const std::string provaHex = "0x" + bytesParaHex(prova, sizeof(prova));
    const std::string payload = montarPayloadAtivacao(Config::idMedidor, Config::idDispositivo, chavePublica, token, provaHex, csrTls.c_str());
    const int codigo = postarAtivacao(String(payload.c_str()));
    if (codigo == 201) {
        tokenAtivacaoPendente = "";
        if (!identidade.marcarProvisionado()) {
            Serial.println("[ATIVACAO] A chain aceitou a identidade, mas falhou a gravação do estado na NVS");
            return;
        }
        Serial.println("[ATIVACAO] Estado do dispositivo: PROVISIONADO");
        Serial.println("[TLS] CSR aceito; aguardando o certificado de cliente emitido pelo administrador");
    }
}
}

void setup() {
    Serial.begin(115200);
    delay(500);
    Serial.println("[BOOT] Iniciando o ESP32");
    Serial.printf("[BOOT] Versão do firmware: %s\n", Config::versaoFirmware);
    imprimirEstadoViolacao();

    if (!identidade.iniciar()) {
        Serial.println("[IDENTIDADE] Falha ao iniciar");
        return;
    }
    if (!identidadeTls.iniciar()) {
        Serial.println("[TLS] Falha ao iniciar a identidade TLS");
        return;
    }
    Serial.printf("[TLS] Chave privada do cliente carregada; estado: %s\n",
                  identidade.isTlsProvisionado() && identidadeTls.hasCertificado() ? "TLS_PROVISIONADO" : "TLS_NAO_PROVISIONADO");
    if (identidadeTls.hasCertificado()) {
        Serial.println("[TLS] Certificado de cliente carregado");
        Serial.printf("[TLS] Impressão digital do certificado: %s\n", identidadeTls.impressaoDigitalCertificado().c_str());
    } else {
        Serial.println("[TLS] Falta o certificado de cliente");
    }
    identidade.imprimirIdentidadePublica();
    Serial.printf("[IDENTIDADE] Estado do provisionamento: %s\n", identidade.isProvisionado() ? "PROVISIONADO" : "NAO_PROVISIONADO");

    if (!armazenamentoSequencia.iniciar()) {
        Serial.println("[SEQUENCIA] Falha ao iniciar a NVS");
        return;
    }
    Serial.println("[SEQUENCIA] Armazenamento persistente pronto");
    if (!agendadorEnvio.iniciar(millis())) {
        Serial.println("[ENERGIA] Não foi possível restaurar o estado de envio gravado");
        return;
    }
    const EstadoEnvio &restaurado = agendadorEnvio.estado();
    Serial.printf("[ENERGIA] Contador restaurado: %.3f Wh\n", agendadorEnvio.energiaWh());
    Serial.printf("[ENVIO] Intervalo: %llu s, epoch do último envio: %llu\n",
                  agendadorEnvio.intervaloEnvioSegundos(), restaurado.ultimoEnvioEmEpoch);
    Serial.printf("[VIOLACAO] Aviso pendente: %s, confirmada on-chain: %s\n",
                  restaurado.violacaoPendente ? "sim" : "não", restaurado.violacaoConfirmada ? "sim" : "não");

    // TESTE_SENSOR fica só no diagnóstico; nunca pode chegar à ativação nem ao envio de leituras.
    if (Config::modoFirmware == Config::ModoFirmware::TESTE_SENSOR) {
        iniciarTesteSensor();
    } else if (Config::modoFirmware == Config::ModoFirmware::REAL) {
        iniciarSensores();
        if (!Config::calibracao.calibracaoValida) {
            Serial.println("[MEDICAO] Calibração não validada");
            Serial.println("[MEDICAO] Envio de medição real desativado");
        }
    }

    if (Config::modoFirmware == Config::ModoFirmware::TESTE_SENSOR) return;

    configTime(0, 0, "pool.ntp.org", "time.nist.gov");
    if (Config::modoFirmware == Config::ModoFirmware::SIMULACAO
        || !identidade.isTlsProvisionado()
        || Config::calibracao.calibracaoValida) {
        conectarWiFi();
    }
    proximaMedicaoEm = millis();
    ultimaMedicaoEm = millis();
    proximaTentativaAtivacaoEm = millis();
    // Logo depois do boot, com tempo para o NTP acertar o relógio.
    proximaSincronizacaoConfigEm = millis() + 30000;
}

void loop() {
    processarComandosSerial();

    if (Config::modoFirmware == Config::ModoFirmware::TESTE_SENSOR) {
        executarTesteSensor();
        return;
    }

    if (isMedicaoPermitida()) medirSeVencido();

    if (!identidade.isTlsProvisionado() || !identidadeTls.hasCertificado()) {
        // epoch 0: grava avisos de violação e o contador de energia, mas nunca envia antes do provisionamento.
        if (isMedicaoPermitida()) agendadorEnvio.atender(millis(), 0, fonteViolacao.ler(), enviadorLeitura);
        if (WiFi.status() != WL_CONNECTED) {
            conectarWiFi();
            delay(1000);
            return;
        }
        tentarAtivacao();
        delay(10);
        return;
    }

    // Antes da trava de calibração, para soltar a violação regularizada on-chain mesmo sem enviar leituras.
    if (sincronizacaoConfigPedida || static_cast<int32_t>(millis() - proximaSincronizacaoConfigEm) >= 0) {
        sincronizacaoConfigPedida = false;
        sincronizarConfigDispositivo();
        proximaSincronizacaoConfigEm = millis() + Config::intervaloSincronizacaoConfigMs;
    }

    // Sem calibração física validada, leitura REAL não sai.
    if (!isMedicaoPermitida()) {
        delay(1000);
        return;
    }

    // Só envia com o período vencido, um aviso de violação pendente ou um reenvio programado.
    agendadorEnvio.atender(millis(), epochValido(), fonteViolacao.ler(), enviadorLeitura);
    delay(10);
}

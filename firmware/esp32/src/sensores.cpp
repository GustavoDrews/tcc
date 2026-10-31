#include "sensores.h"

#include "calculo_sensores.h"
#include "config.h"

#include <Arduino.h>

namespace {
constexpr int maximoAdc = (1 << 12) - 1;

int amostrasTensao[Config::quantidadeAmostras];
int amostrasCorrente[Config::quantidadeAmostras];
CalculoSensores::AcumuladorEnergia energia;
uint32_t ultimaAtualizacaoEnergiaMs = 0;
uint32_t proximoRelatorioMs = 0;

void coletarAmostras() {
    const uint32_t intervaloAmostraUs = 1000000UL / Config::taxaAmostragemHz;
    uint32_t proximaAmostraUs = micros();

    for (uint32_t indice = 0; indice < Config::quantidadeAmostras; ++indice) {
        while (static_cast<int32_t>(micros() - proximaAmostraUs) < 0) {}
        amostrasTensao[indice] = analogRead(Config::pinoAdcTensao);
        amostrasCorrente[indice] = analogRead(Config::pinoAdcCorrente);
        proximaAmostraUs += intervaloAmostraUs;
    }
}

void encontrarFaixa(const int *amostras, int &minimo, int &maximo) {
    minimo = maximoAdc;
    maximo = 0;
    for (uint32_t indice = 0; indice < Config::quantidadeAmostras; ++indice) {
        minimo = min(minimo, amostras[indice]);
        maximo = max(maximo, amostras[indice]);
    }
}

bool isSaturado(int minimo, int maximo) {
    return minimo <= Config::margemSaturacaoAdc
        || maximo >= maximoAdc - Config::margemSaturacaoAdc;
}

// scripts/calibrar.py lê "Tensão RMS bruta", "Corrente RMS bruta" e "Potência ativa: ... ADC^2"; não mude esses rótulos.
void imprimirRelatorio(const MedicaoBruta &medicao,
                       int minimoTensao,
                       int maximoTensao,
                       int minimoCorrente,
                       int maximoCorrente) {
    Serial.println();
    Serial.println("===== TESTE DO SENSOR =====");
    Serial.printf("Offset da tensão ADC: %.3f\n", medicao.offsetTensaoAdc);
    Serial.printf("Offset da corrente ADC: %.3f\n", medicao.offsetCorrenteAdc);
    Serial.printf("Tensão RMS bruta: %.3f ADC\n", medicao.tensaoRmsAdc);
    Serial.printf("Corrente RMS bruta: %.3f ADC\n", medicao.correnteRmsAdc);
    Serial.printf("Potência ativa: %.3f ADC^2 [BRUTA/PROVISÓRIA]\n", medicao.potenciaAtivaBruta);
    Serial.printf("Potência aparente: %.3f ADC^2 [BRUTA/PROVISÓRIA]\n", medicao.potenciaAparenteBruta);
    Serial.printf("Fator de potência: %.3f [PROVISÓRIO]\n", medicao.fatorPotenciaProvisorio);
    Serial.printf("Energia: %.6f ADC^2 h [BRUTA/PROVISÓRIA]\n", medicao.energiaWhBruta);
    // Com os fatores de config.h, para conferir a calibração contra o multímetro.
    Serial.printf("Tensão: %.3f V [CALIBRADA]\n", medicao.tensaoRmsAdc * Config::calibracao.fatorTensao);
    Serial.printf("Corrente: %.4f A [CALIBRADA]\n", medicao.correnteRmsAdc * Config::calibracao.fatorCorrente);
    Serial.printf("Potência ativa: %.3f W [CALIBRADA]\n",
                  medicao.potenciaAtivaBruta * Config::calibracao.fatorTensao * Config::calibracao.fatorCorrente);
    Serial.printf("Tensão ADC mín/máx: %d / %d\n", minimoTensao, maximoTensao);
    Serial.printf("Corrente ADC mín/máx: %d / %d\n", minimoCorrente, maximoCorrente);
    if (isSaturado(minimoTensao, maximoTensao)) {
        Serial.println("AVISO: ADC DE TENSÃO SATURANDO");
        Serial.println("Ajuste o ganho ou o condicionamento do sensor de tensão.");
    }
    if (isSaturado(minimoCorrente, maximoCorrente)) {
        Serial.println("AVISO: ADC DE CORRENTE SATURANDO");
        Serial.println("Ajuste o ganho ou o condicionamento do sensor de corrente.");
    }
    if (medicao.potenciaAparenteBruta <= Config::potenciaAparenteMinimaVa) {
        Serial.println("Fator de potência: indisponível (corrente ou potência aparente baixa demais)");
    }
    Serial.println("===========================");
}

}

void iniciarSensores() {
    analogReadResolution(12);
    analogSetPinAttenuation(Config::pinoAdcTensao, ADC_11db);
    analogSetPinAttenuation(Config::pinoAdcCorrente, ADC_11db);
    ultimaAtualizacaoEnergiaMs = millis();
    proximoRelatorioMs = millis();
}

bool capturarMedicaoBruta(uint64_t timestamp, MedicaoBruta &medicao) {
    coletarAmostras();

    const CalculoSensores::ResultadoRms tensao = CalculoSensores::calcularRms(
        amostrasTensao, Config::quantidadeAmostras, 1.0);
    const CalculoSensores::ResultadoRms corrente = CalculoSensores::calcularRms(
        amostrasCorrente, Config::quantidadeAmostras, 1.0);
    const double potenciaAtivaBruta = CalculoSensores::potenciaAtiva(
        amostrasTensao,
        amostrasCorrente,
        Config::quantidadeAmostras,
        tensao.offset,
        corrente.offset,
        1.0,
        1.0);
    const double potenciaAparenteBruta = CalculoSensores::potenciaAparente(tensao.rmsBruto, corrente.rmsBruto);
    const double fator = CalculoSensores::fatorPotencia(
        potenciaAtivaBruta, potenciaAparenteBruta, Config::potenciaAparenteMinimaVa);

    const uint32_t agoraMs = millis();
    const double horasDecorridas = static_cast<double>(agoraMs - ultimaAtualizacaoEnergiaMs) / 3600000.0;
    energia.adicionar(potenciaAtivaBruta, horasDecorridas);
    ultimaAtualizacaoEnergiaMs = agoraMs;

    medicao = {
        timestamp,
        tensao.offset,
        corrente.offset,
        tensao.rmsBruto,
        corrente.rmsBruto,
        potenciaAtivaBruta,
        potenciaAparenteBruta,
        fator,
        energia.energiaWh(),
        false,
    };
    return true;
}

void iniciarTesteSensor() {
    iniciarSensores();

    Serial.println("[TESTE SENSOR] Ativado");
    Serial.printf("[TESTE SENSOR] GPIO da tensão: %u, GPIO da corrente: %u\n",
                  Config::pinoAdcTensao, Config::pinoAdcCorrente);
    Serial.printf("[TESTE SENSOR] Taxa: %lu Hz, amostras: %lu, janela: %.3f s\n",
                  static_cast<unsigned long>(Config::taxaAmostragemHz),
                  static_cast<unsigned long>(Config::quantidadeAmostras),
                  static_cast<double>(Config::quantidadeAmostras) / Config::taxaAmostragemHz);
    Serial.printf("[TESTE SENSOR] Modo bruto; fatores de calibração provisórios: tensão=%.6f, corrente=%.6f\n",
                  Config::calibracao.fatorTensao, Config::calibracao.fatorCorrente);
}

void executarTesteSensor() {
    MedicaoBruta medicao;
    capturarMedicaoBruta(0, medicao);

    const uint32_t agoraMs = millis();

    if (static_cast<int32_t>(agoraMs - proximoRelatorioMs) < 0) return;
    proximoRelatorioMs = agoraMs + Config::intervaloRelatorioSensorMs;

    int minimoTensao;
    int maximoTensao;
    int minimoCorrente;
    int maximoCorrente;
    encontrarFaixa(amostrasTensao, minimoTensao, maximoTensao);
    encontrarFaixa(amostrasCorrente, minimoCorrente, maximoCorrente);
    imprimirRelatorio(medicao, minimoTensao, maximoTensao, minimoCorrente, maximoCorrente);
}

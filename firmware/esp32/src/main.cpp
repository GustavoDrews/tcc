#include <Arduino.h>
#include <math.h>

// ============================================================
// PINOS
// ============================================================

const int PIN_TENSAO   = 35;  // ZMPT101B
const int PIN_CORRENTE = 34;  // ZMCT103C

// ============================================================
// CONFIGURAÇÃO
// ============================================================

const int AMOSTRAS = 2000;

// Número de medições que serão realizadas.
// Depois disso o programa para.
const int NUM_MEDICOES = 10;

// Intervalo entre amostras
// 100 us ≈ 10 kHz
const int INTERVALO_US = 100;

// ============================================================
// FATORES DE CALIBRAÇÃO
// ============================================================
//
// POR ENQUANTO = 1.0
//
// Depois vamos calibrar esses valores para transformar
// o RMS do ADC em Volts e Ampères reais.
//

float FATOR_TENSAO = 1.0;
float FATOR_CORRENTE = 1.0;

// ============================================================
// ARRAYS DE AMOSTRAS
// ============================================================

uint16_t amostrasTensao[AMOSTRAS];
uint16_t amostrasCorrente[AMOSTRAS];

// ============================================================
// ESTRUTURA DE RESULTADOS
// ============================================================

struct Resultado {

  float offset;

  float rmsADC;

  int minimo;

  int maximo;
};

// ============================================================
// FUNÇÃO DE MEDIÇÃO
// ============================================================

Resultado calcularRMS(uint16_t *amostras) {

  long soma = 0;

  int minimo = 4095;
  int maximo = 0;

  // ----------------------------------------------------------
  // OFFSET
  // ----------------------------------------------------------

  for (int i = 0; i < AMOSTRAS; i++) {

    soma += amostras[i];

    if (amostras[i] < minimo)
      minimo = amostras[i];

    if (amostras[i] > maximo)
      maximo = amostras[i];
  }

  float offset = (float)soma / AMOSTRAS;

  // ----------------------------------------------------------
  // RMS
  // ----------------------------------------------------------

  double somaQuadrados = 0;

  for (int i = 0; i < AMOSTRAS; i++) {

    float valor = amostras[i] - offset;

    somaQuadrados += valor * valor;
  }

  float rmsADC =
    sqrt(somaQuadrados / AMOSTRAS);

  Resultado resultado;

  resultado.offset = offset;
  resultado.rmsADC = rmsADC;
  resultado.minimo = minimo;
  resultado.maximo = maximo;

  return resultado;
}

// ============================================================
// SETUP
// ============================================================

void setup() {

  Serial.begin(115200);

  analogReadResolution(12);

  analogSetPinAttenuation(PIN_TENSAO, ADC_11db);
  analogSetPinAttenuation(PIN_CORRENTE, ADC_11db);

  delay(1000);

  Serial.println();
  Serial.println("==============================================");
  Serial.println("       MEDIDOR DE ENERGIA - ESP32");
  Serial.println("==============================================");
  Serial.println();

  Serial.print("Serão realizadas ");
  Serial.print(NUM_MEDICOES);
  Serial.println(" medições.");

  Serial.println();
  delay(1000);
}

// ============================================================
// LOOP
// ============================================================

void loop() {

  // ----------------------------------------------------------
  // VERIFICA SE JÁ TERMINOU
  // ----------------------------------------------------------

  static int numeroMedicao = 0;

  if (numeroMedicao >= NUM_MEDICOES) {

    Serial.println();
    Serial.println("==============================================");
    Serial.println("         TESTE FINALIZADO");
    Serial.println("==============================================");
    Serial.println("A ESP32 entrou em espera.");
    Serial.println("Para executar novamente, pressione RESET.");
    Serial.println();

    // Para o programa aqui
    while (true) {
      delay(1000);
    }
  }

  numeroMedicao++;

  // ----------------------------------------------------------
  // COLETA AS DUAS GRANDEZAS
  // ----------------------------------------------------------

  Serial.println();
  Serial.println("----------------------------------------------");

  Serial.print("MEDICAO ");
  Serial.print(numeroMedicao);
  Serial.print("/");
  Serial.println(NUM_MEDICOES);

  Serial.println("Coletando amostras...");

  long somaTensao = 0;
  long somaCorrente = 0;

  int minTensao = 4095;
  int maxTensao = 0;

  int minCorrente = 4095;
  int maxCorrente = 0;

  // ----------------------------------------------------------
  // AQUISIÇÃO
  // ----------------------------------------------------------

  for (int i = 0; i < AMOSTRAS; i++) {

    int leituraTensao =
      analogRead(PIN_TENSAO);

    int leituraCorrente =
      analogRead(PIN_CORRENTE);

    amostrasTensao[i] = leituraTensao;
    amostrasCorrente[i] = leituraCorrente;

    somaTensao += leituraTensao;
    somaCorrente += leituraCorrente;

    if (leituraTensao < minTensao)
      minTensao = leituraTensao;

    if (leituraTensao > maxTensao)
      maxTensao = leituraTensao;

    if (leituraCorrente < minCorrente)
      minCorrente = leituraCorrente;

    if (leituraCorrente > maxCorrente)
      maxCorrente = leituraCorrente;

    delayMicroseconds(INTERVALO_US);
  }

  // ==========================================================
  // CALCULA OFFSET DA TENSÃO
  // ==========================================================

  float offsetTensao =
    (float)somaTensao / AMOSTRAS;

  // ==========================================================
  // CALCULA OFFSET DA CORRENTE
  // ==========================================================

  float offsetCorrente =
    (float)somaCorrente / AMOSTRAS;

  // ==========================================================
  // RMS
  // ==========================================================

  double somaQuadradosTensao = 0;
  double somaQuadradosCorrente = 0;

  // Potência ativa
  double somaPotencia = 0;

  for (int i = 0; i < AMOSTRAS; i++) {

    // ------------------------------------------
    // Sinais AC centralizados no zero
    // ------------------------------------------

    float sinalTensao =
      amostrasTensao[i] - offsetTensao;

    float sinalCorrente =
      amostrasCorrente[i] - offsetCorrente;

    // ------------------------------------------
    // RMS
    // ------------------------------------------

    somaQuadradosTensao +=
      sinalTensao * sinalTensao;

    somaQuadradosCorrente +=
      sinalCorrente * sinalCorrente;

    // ------------------------------------------
    // Potência instantânea
    // ------------------------------------------

    float tensaoInstantanea =
      sinalTensao * FATOR_TENSAO;

    float correnteInstantanea =
      sinalCorrente * FATOR_CORRENTE;

    somaPotencia +=
      tensaoInstantanea * correnteInstantanea;
  }

  // ==========================================================
  // RMS ADC
  // ==========================================================

  float rmsTensaoADC =
    sqrt(somaQuadradosTensao / AMOSTRAS);

  float rmsCorrenteADC =
    sqrt(somaQuadradosCorrente / AMOSTRAS);

  // ==========================================================
  // VALORES REAIS
  // ==========================================================

  float tensaoRMS =
    rmsTensaoADC * FATOR_TENSAO;

  float correnteRMS =
    rmsCorrenteADC * FATOR_CORRENTE;

  // ==========================================================
  // POTÊNCIA APARENTE
  // ==========================================================

  float potenciaAparente =
    tensaoRMS * correnteRMS;

  // ==========================================================
  // POTÊNCIA ATIVA
  // ==========================================================

  float potenciaAtiva =
    somaPotencia / AMOSTRAS;

  // ==========================================================
  // FATOR DE POTÊNCIA
  // ==========================================================

  float fatorPotencia = 0;

  if (potenciaAparente > 0.001) {

    fatorPotencia =
      potenciaAtiva / potenciaAparente;
  }

  // ==========================================================
  // RESULTADOS
  // ==========================================================

  Serial.println();

  Serial.println("========== TENSAO ==========");

  Serial.print("Offset ADC: ");
  Serial.println(offsetTensao, 2);

  Serial.print("RMS ADC: ");
  Serial.println(rmsTensaoADC, 2);

  Serial.print("Minimo ADC: ");
  Serial.println(minTensao);

  Serial.print("Maximo ADC: ");
  Serial.println(maxTensao);

  Serial.print("Tensao RMS: ");
  Serial.print(tensaoRMS, 2);
  Serial.println(" V");


  Serial.println();

  Serial.println("========= CORRENTE =========");

  Serial.print("Offset ADC: ");
  Serial.println(offsetCorrente, 2);

  Serial.print("RMS ADC: ");
  Serial.println(rmsCorrenteADC, 2);

  Serial.print("Minimo ADC: ");
  Serial.println(minCorrente);

  Serial.print("Maximo ADC: ");
  Serial.println(maxCorrente);

  Serial.print("Corrente RMS: ");
  Serial.print(correnteRMS, 3);
  Serial.println(" A");


  Serial.println();

  Serial.println("========= POTENCIA =========");

  Serial.print("Potencia aparente: ");
  Serial.print(potenciaAparente, 2);
  Serial.println(" VA");

  Serial.print("Potencia ativa: ");
  Serial.print(potenciaAtiva, 2);
  Serial.println(" W");

  Serial.print("Fator de potencia: ");
  Serial.println(fatorPotencia, 4);


  Serial.println();

  Serial.println("==============================================");

  delay(1000);
}
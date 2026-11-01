#pragma once

#include "calibracao.h"
#include <stdint.h>

/// Valores brutos do ADC e grandezas provisórias, separados dos campos calibrados de Medicao.
struct MedicaoBruta {
    uint64_t timestamp;
    double offsetTensaoAdc;
    double offsetCorrenteAdc;
    double tensaoRmsAdc;
    double correnteRmsAdc;
    double potenciaAtivaBruta;
    double potenciaAparenteBruta;
    double fatorPotenciaProvisorio;
    double energiaWhBruta;
    bool violacaoDetectada;
};

/// Inteiros como no contrato: mV, mA, mW, energia em Wh e fatorPotencia × 1000.
struct Medicao {
    uint64_t timestamp;
    uint64_t tensaoMv;
    uint64_t correnteMa;
    uint64_t potenciaAtivaMw;
    uint64_t energiaWh;
    uint16_t fatorPotencia;
    bool violacaoDetectada;
};

// Carga simulada constante: 220 V x 1 A, fator de potência 1,0.
constexpr double potenciaAtivaSimuladaW = 220.0;

// energiaWh vem do contador alimentado com potenciaAtivaSimuladaW ao longo do tempo real.
Medicao criarMedicaoSimulada(uint64_t timestamp, uint64_t energiaWh);
/// Aplica os fatores de calibração; false se a calibração não for válida.
bool converterMedicaoBruta(const MedicaoBruta &bruta, const ConfigCalibracao &calibracao, Medicao &medicao);

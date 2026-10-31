#pragma once

#include <cstddef>

namespace CalculoSensores {

/// Offset DC, RMS em unidades de ADC e RMS calibrado.
struct ResultadoRms {
    double offset;
    double rmsBruto;
    double rms;
};

/// Média das amostras, ou seja, o offset DC do sinal.
double media(const int *amostras, std::size_t quantidade);
/// RMS depois de tirar o offset, vezes o fator de calibração.
ResultadoRms calcularRms(const int *amostras, std::size_t quantidade, double fatorCalibracao);
/// Potência ativa média (W) das amostras simultâneas de tensão e corrente.
double potenciaAtiva(const int *amostrasTensao,
                     const int *amostrasCorrente,
                     std::size_t quantidade,
                     double offsetTensao,
                     double offsetCorrente,
                     double fatorCalibracaoTensao,
                     double fatorCalibracaoCorrente);
/// Vrms × Irms, em VA.
double potenciaAparente(double tensaoRms, double correnteRms);
/// P/S; 0 quando S fica abaixo de potenciaAparenteMinimaVa.
double fatorPotencia(double potenciaAtivaW, double potenciaAparenteVa, double potenciaAparenteMinimaVa);

/// Soma potência × tempo em Wh. Potência negativa não é filtrada aqui, e sim em AgendadorEnvio::adicionarEnergia.
class AcumuladorEnergia {
public:
    void adicionar(double potenciaW, double horasDecorridas);
    // Continua de um contador restaurado da NVS.
    void retomar(double whInicial);
    double energiaWh() const;

private:
    double acumuladoWh = 0.0;
};

}

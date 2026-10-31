#include "calculo_sensores.h"

#include <cmath>

namespace CalculoSensores {

namespace {

double quadrado(double valor) {
    return valor * valor;
}

}

double media(const int *amostras, std::size_t quantidade) {
    if (amostras == nullptr || quantidade == 0) return 0.0;

    double total = 0.0;
    for (std::size_t indice = 0; indice < quantidade; ++indice) {
        total += amostras[indice];
    }
    return total / static_cast<double>(quantidade);
}

ResultadoRms calcularRms(const int *amostras, std::size_t quantidade, double fatorCalibracao) {
    const double offset = media(amostras, quantidade);
    if (amostras == nullptr || quantidade == 0) return { offset, 0.0, 0.0 };

    double somaQuadrados = 0.0;
    for (std::size_t indice = 0; indice < quantidade; ++indice) {
        somaQuadrados += quadrado(static_cast<double>(amostras[indice]) - offset);
    }

    const double rmsBruto = std::sqrt(somaQuadrados / static_cast<double>(quantidade));
    return { offset, rmsBruto, rmsBruto * fatorCalibracao };
}

double potenciaAtiva(const int *amostrasTensao,
                     const int *amostrasCorrente,
                     std::size_t quantidade,
                     double offsetTensao,
                     double offsetCorrente,
                     double fatorCalibracaoTensao,
                     double fatorCalibracaoCorrente) {
    if (amostrasTensao == nullptr || amostrasCorrente == nullptr || quantidade == 0) return 0.0;

    double somaProdutos = 0.0;
    for (std::size_t indice = 0; indice < quantidade; ++indice) {
        const double tensao = static_cast<double>(amostrasTensao[indice]) - offsetTensao;
        const double corrente = static_cast<double>(amostrasCorrente[indice]) - offsetCorrente;
        somaProdutos += tensao * corrente;
    }

    return (somaProdutos / static_cast<double>(quantidade))
        * fatorCalibracaoTensao
        * fatorCalibracaoCorrente;
}

double potenciaAparente(double tensaoRms, double correnteRms) {
    return tensaoRms * correnteRms;
}

double fatorPotencia(double potenciaAtivaW, double potenciaAparenteVa, double potenciaAparenteMinimaVa) {
    if (std::abs(potenciaAparenteVa) <= potenciaAparenteMinimaVa) return 0.0;
    return potenciaAtivaW / potenciaAparenteVa;
}

void AcumuladorEnergia::adicionar(double potenciaW, double horasDecorridas) {
    if (horasDecorridas > 0.0) acumuladoWh += potenciaW * horasDecorridas;
}

void AcumuladorEnergia::retomar(double whInicial) {
    if (whInicial > 0.0) acumuladoWh = whInicial;
}

double AcumuladorEnergia::energiaWh() const {
    return acumuladoWh;
}

}

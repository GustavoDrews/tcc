#include "medicao.h"

#include <cmath>

namespace {

uint64_t paraSemSinal(double valor) {
    if (valor <= 0.0) return 0;
    return static_cast<uint64_t>(std::llround(valor));
}

}

Medicao criarMedicaoSimulada(uint64_t timestamp, uint64_t energiaWh) {
    return { timestamp, 220000, 1000, paraSemSinal(potenciaAtivaSimuladaW * 1000.0), energiaWh, 1000, false };
}

bool converterMedicaoBruta(const MedicaoBruta &bruta, const ConfigCalibracao &calibracao, Medicao &medicao) {
    if (!calibracao.calibracaoValida) return false;

    medicao.timestamp = bruta.timestamp;
    medicao.tensaoMv = paraSemSinal(bruta.tensaoRmsAdc * calibracao.fatorTensao * 1000.0);
    medicao.correnteMa = paraSemSinal(bruta.correnteRmsAdc * calibracao.fatorCorrente * 1000.0);
    medicao.potenciaAtivaMw = paraSemSinal(
        bruta.potenciaAtivaBruta * calibracao.fatorTensao * calibracao.fatorCorrente * 1000.0);
    medicao.energiaWh = paraSemSinal(
        bruta.energiaWhBruta * calibracao.fatorTensao * calibracao.fatorCorrente);
    double fatorPotencia = bruta.fatorPotenciaProvisorio;
    if (fatorPotencia < 0.0) fatorPotencia = 0.0;
    if (fatorPotencia > 1.0) fatorPotencia = 1.0;
    medicao.fatorPotencia = static_cast<uint16_t>(std::llround(fatorPotencia * 1000.0));
    medicao.violacaoDetectada = bruta.violacaoDetectada;
    return true;
}

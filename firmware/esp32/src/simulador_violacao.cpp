#include "simulador_violacao.h"

bool SimuladorViolacao::ler() const {
    return detectada_;
}

bool SimuladorViolacao::processarComando(char comando) {
    if (comando == 't') {
        alternar();
        return true;
    }
    return comando == 'r';
}

void SimuladorViolacao::alternar() {
    detectada_ = !detectada_;
}

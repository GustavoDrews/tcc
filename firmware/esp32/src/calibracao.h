#pragma once

/// Fatores de calibração dos sensores e a trava que libera o modo REAL: sem calibracaoValida, nenhuma leitura REAL
/// é assinada nem enviada.
struct ConfigCalibracao {
    double fatorTensao;
    double fatorCorrente;
    bool calibracaoValida;
};

inline bool calibracaoPermiteEnvioReal(const ConfigCalibracao &calibracao) {
    return calibracao.calibracaoValida;
}

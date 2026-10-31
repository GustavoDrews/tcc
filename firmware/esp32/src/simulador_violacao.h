#pragma once

#include "violacao.h"

/// Acionado pela serial: 't' alterna o estado local; 'r' é aceito mas não reinicia nada (a violação fica travada no
/// agendador e on-chain).
class SimuladorViolacao final : public FonteViolacao {
public:
    bool ler() const override;
    bool processarComando(char comando) override;
    void alternar();

private:
    bool detectada_ = false;
};

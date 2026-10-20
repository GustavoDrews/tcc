#pragma once

#include "tamper.h"

/// Simulador acionado pela serial: 't' alterna o estado local; 'r' é aceito, mas não reinicia nada
/// (o tamper fica travado no scheduler e on-chain).
class TamperSimulator final : public TamperSource {
public:
    bool read() const override;
    bool processCommand(char command) override;
    void toggle();

private:
    bool detected_ = false;
};

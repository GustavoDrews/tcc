#pragma once

/// Fonte de detecção de violação. Hoje só existe o simulador; não há sensor físico de tamper.
class TamperSource {
public:
    virtual ~TamperSource() = default;
    virtual bool read() const = 0;
    virtual bool processCommand(char command) = 0;
};

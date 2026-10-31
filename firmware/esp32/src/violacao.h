#pragma once

/// De onde vem a detecção de violação. Hoje só existe o simulador; não há sensor físico.
class FonteViolacao {
public:
    virtual ~FonteViolacao() = default;
    virtual bool ler() const = 0;
    virtual bool processarComando(char comando) = 0;
};

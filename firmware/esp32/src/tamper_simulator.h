#pragma once

#include "tamper.h"

class TamperSimulator final : public TamperSource {
public:
    bool read() const override;
    bool processCommand(char command) override;
    void toggle();

private:
    bool detected_ = false;
};

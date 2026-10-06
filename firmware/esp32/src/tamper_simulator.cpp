#include "tamper_simulator.h"

bool TamperSimulator::read() const {
    return detected_;
}

bool TamperSimulator::processCommand(char command) {
    if (command == 't') {
        toggle();
        return true;
    }
    return command == 'r';
}

void TamperSimulator::toggle() {
    detected_ = !detected_;
}

#pragma once

#include <stdint.h>

class SequenceStore {
public:
    bool begin();
    bool reserveNext(uint64_t &sequence);

private:
    bool ready = false;
};

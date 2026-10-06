#include "sequence_store.h"

#include <Preferences.h>

namespace {
Preferences preferences;
constexpr char namespaceName[] = "energy";
constexpr char sequenceKey[] = "sequence";
}

bool SequenceStore::begin() {
    ready = preferences.begin(namespaceName, false);
    return ready;
}

bool SequenceStore::reserveNext(uint64_t &sequence) {
    if (!ready) return false;
    const uint64_t current = preferences.getULong64(sequenceKey, 0);
    if (current == UINT64_MAX) return false;
    sequence = current + 1;
    return preferences.putULong64(sequenceKey, sequence) == sizeof(sequence);
}

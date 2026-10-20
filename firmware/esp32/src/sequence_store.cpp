#include "sequence_store.h"

#include <Preferences.h>

namespace {
Preferences preferences;
constexpr char namespaceName[] = "energy";
constexpr char sequenceKey[] = "sequence";
constexpr char energyKey[] = "energyMilliWh";
constexpr char lastReportKey[] = "lastReportAt";
constexpr char tamperPendingKey[] = "tamperPending";
constexpr char tamperConfirmedKey[] = "tamperConfirm";

bool putBool(const char *key, bool value) {
    return preferences.putBool(key, value) == sizeof(uint8_t);
}
}

bool SequenceStore::begin() {
    ready = preferences.begin(namespaceName, false);
    return ready;
}

bool SequenceStore::reserveNext(uint64_t &sequence) {
    if (!ready) return false;
    uint64_t next;
    if (!nextSequenceAfter(preferences.getULong64(sequenceKey, 0), next)) return false;
    // Reservada antes do uso: um reinício após o envio nunca reutiliza esta sequence.
    if (preferences.putULong64(sequenceKey, next) != sizeof(next)) return false;
    sequence = next;
    return true;
}

bool SequenceStore::loadReportState(ReportState &state) {
    if (!ready) return false;
    state.energyMilliWh = preferences.getULong64(energyKey, 0);
    state.lastReportAtEpoch = preferences.getULong64(lastReportKey, 0);
    state.tamperPending = preferences.getBool(tamperPendingKey, false);
    state.tamperConfirmed = preferences.getBool(tamperConfirmedKey, false);
    return true;
}

bool SequenceStore::saveEnergyMilliWh(uint64_t energyMilliWh) {
    return ready && preferences.putULong64(energyKey, energyMilliWh) == sizeof(energyMilliWh);
}

bool SequenceStore::saveLastReportAt(uint64_t epoch) {
    return ready && preferences.putULong64(lastReportKey, epoch) == sizeof(epoch);
}

bool SequenceStore::saveTamper(bool pending, bool confirmed) {
    if (!ready) return false;
    // `confirmed` primeiro: perder energia entre as duas gravações só pode deixar uma notificação pendente redundante.
    return putBool(tamperConfirmedKey, confirmed) && putBool(tamperPendingKey, pending);
}

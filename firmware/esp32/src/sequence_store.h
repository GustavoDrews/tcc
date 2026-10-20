#pragma once

#include <stdint.h>

#include "report_scheduler.h"

// Regra pura compartilhada com os testes nativos: estritamente crescente, nunca dá a volta.
inline bool nextSequenceAfter(uint64_t current, uint64_t &next) {
    if (current == UINT64_MAX) return false;
    next = current + 1;
    return true;
}

// Namespace NVS "energy": sequence, checkpoint da energia cumulativa, agendamento de envio e estado da notificação de tamper.
class SequenceStore final : public ReportStateStorage {
public:
    /// Abre o namespace NVS "energy".
    bool begin();
    /// Persiste e devolve a próxima sequence antes do uso; false se a NVS falhar ou a sequence se esgotar.
    bool reserveNext(uint64_t &sequence);

    bool loadReportState(ReportState &state) override;
    bool saveEnergyMilliWh(uint64_t energyMilliWh) override;
    bool saveLastReportAt(uint64_t epoch) override;
    bool saveTamper(bool pending, bool confirmed) override;

private:
    bool ready = false;
};

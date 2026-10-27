#include <stdint.h>

#include <memory>
#include <vector>

#include <unity.h>

#include "measurement.h"
#include "report_scheduler.h"
#include "sequence_store.h"
#include "../../src/measurement.cpp"
#include "../../src/report_scheduler.cpp"
#include "../../src/sensor_math.cpp"

namespace {

constexpr uint64_t baseEpoch = 1700000000;
constexpr uint32_t stepMs = 10000;
constexpr uint64_t stepsPerDay = 86400000 / stepMs;
constexpr double stepHours = static_cast<double>(stepMs) / 3600000.0;
const ReportSchedulerConfig dailyConfig = { 300000, 86400, 10000, 300000 };

struct FakeStorage final : ReportStateStorage {
    ReportState state = {};
    int energyWrites = 0;
    int lastReportWrites = 0;
    int tamperWrites = 0;

    bool loadReportState(ReportState &loaded) override {
        loaded = state;
        return true;
    }
    bool saveEnergyMilliWh(uint64_t energyMilliWh) override {
        state.energyMilliWh = energyMilliWh;
        ++energyWrites;
        return true;
    }
    bool saveLastReportAt(uint64_t epoch) override {
        state.lastReportAtEpoch = epoch;
        ++lastReportWrites;
        return true;
    }
    bool saveTamper(bool pending, bool confirmed) override {
        state.tamperPending = pending;
        state.tamperConfirmed = confirmed;
        ++tamperWrites;
        return true;
    }
};

struct Payload {
    uint64_t sequence;
    uint64_t epoch;
    uint64_t energyWh;
    bool tamper;
};

// Substitui reserva de sequence + assinatura Ed25519 + POST mTLS. 2xx modela uma leitura aceita on-chain.
struct FakeSender final : ReadingSender {
    uint64_t sequence = 0;  // sobrevive a reinícios, como a sequence na NVS
    uint64_t epoch = 0;
    uint64_t outageFrom = 0;
    uint64_t outageUntil = 0;
    std::vector<int> scripted;
    std::vector<Payload> prepared;
    std::vector<uint64_t> attempts;
    std::vector<Payload> accepted;

    bool prepare(uint64_t readingEpoch, uint64_t energyWh, bool tamper) override {
        uint64_t next;
        if (!nextSequenceAfter(sequence, next)) return false;
        sequence = next;
        prepared.push_back({ next, readingEpoch, energyWh, tamper });
        return true;
    }

    int send() override {
        attempts.push_back(prepared.back().sequence);
        int status = 201;
        if (!scripted.empty()) {
            status = scripted.front();
            scripted.erase(scripted.begin());
        } else if (epoch >= outageFrom && epoch < outageUntil) {
            status = 504;
        }
        if (status >= 200 && status < 300) accepted.push_back(prepared.back());
        return status;
    }

    uint64_t attemptsFor(uint64_t payloadSequence) const {
        uint64_t count = 0;
        for (const uint64_t attempt : attempts) count += attempt == payloadSequence ? 1 : 0;
        return count;
    }
};

struct Bench {
    FakeStorage storage;
    FakeSender sender;
    ReportSchedulerConfig config;
    std::unique_ptr<ReportScheduler> scheduler;
    uint64_t measurements = 0;

    explicit Bench(const ReportSchedulerConfig &schedulerConfig = dailyConfig) : config(schedulerConfig) {
        reboot(0);
    }

    // A RAM se perde; só o que está no FakeStorage (a NVS) sobrevive.
    void reboot(uint32_t nowMs) {
        scheduler.reset(new ReportScheduler(storage, config));
        TEST_ASSERT_TRUE(scheduler->begin(nowMs));
    }

    // Um ciclo de medição seguido da etapa de comunicação, como faz o main.cpp.
    void tick(uint64_t step, bool localTamper, bool clockValid = true) {
        ++measurements;
        scheduler->addEnergy(simulatedActivePowerW, stepHours);
        sender.epoch = baseEpoch + step * (stepMs / 1000);
        scheduler->service(static_cast<uint32_t>(step * stepMs), clockValid ? sender.epoch : 0, localTamper, sender);
    }
};

uint64_t countAccepted(const FakeSender &sender, bool tamper) {
    uint64_t count = 0;
    for (const Payload &payload : sender.accepted) count += payload.tamper == tamper ? 1 : 0;
    return count;
}

}

void test_elapsed_ms_is_wrap_safe() {
    TEST_ASSERT_TRUE(ReportTiming::elapsedMs(5, UINT32_MAX - 4, 10));
    TEST_ASSERT_FALSE(ReportTiming::elapsedMs(104, 95, 10));
    TEST_ASSERT_TRUE(ReportTiming::elapsedMs(105, 95, 10));
}

void test_period_due_uses_wall_clock_and_rejects_clock_moving_back() {
    TEST_ASSERT_TRUE(ReportTiming::periodDue(baseEpoch, 0, 86400));
    TEST_ASSERT_FALSE(ReportTiming::periodDue(baseEpoch + 86399, baseEpoch, 86400));
    TEST_ASSERT_TRUE(ReportTiming::periodDue(baseEpoch + 86400, baseEpoch, 86400));
    TEST_ASSERT_FALSE(ReportTiming::periodDue(baseEpoch - 1, baseEpoch, 86400));
}

void test_tamper_edge_is_new_only_once() {
    TEST_ASSERT_TRUE(ReportTiming::isTamperRisingEdge(true, false, false));
    TEST_ASSERT_FALSE(ReportTiming::isTamperRisingEdge(false, false, false));
    TEST_ASSERT_FALSE(ReportTiming::isTamperRisingEdge(true, true, false));
    TEST_ASSERT_FALSE(ReportTiming::isTamperRisingEdge(true, false, true));
}

void test_oracle_status_classification() {
    TEST_ASSERT_TRUE(classifyOracleStatus(201) == SendOutcome::Confirmed);
    TEST_ASSERT_TRUE(classifyOracleStatus(200) == SendOutcome::Confirmed);
    TEST_ASSERT_TRUE(classifyOracleStatus(409) == SendOutcome::Rejected);
    TEST_ASSERT_TRUE(classifyOracleStatus(422) == SendOutcome::Rejected);
    TEST_ASSERT_TRUE(classifyOracleStatus(502) == SendOutcome::Transient);
    TEST_ASSERT_TRUE(classifyOracleStatus(504) == SendOutcome::Transient);
    TEST_ASSERT_TRUE(classifyOracleStatus(-1000) == SendOutcome::Transient);
    TEST_ASSERT_TRUE(classifyOracleStatus(-1003) == SendOutcome::Transient);
}

void test_sequence_is_strictly_increasing_and_never_wraps() {
    uint64_t next = 0;
    TEST_ASSERT_TRUE(nextSequenceAfter(0, next));
    TEST_ASSERT_EQUAL_UINT64(1, next);
    TEST_ASSERT_TRUE(nextSequenceAfter(41, next));
    TEST_ASSERT_EQUAL_UINT64(42, next);
    TEST_ASSERT_FALSE(nextSequenceAfter(UINT64_MAX, next));
}

void test_simulated_measurement_power_matches_voltage_and_current() {
    const Measurement measurement = createSimulatedMeasurement(10, 77);
    TEST_ASSERT_EQUAL_UINT64(220000, measurement.activePowerMw);
    TEST_ASSERT_EQUAL_UINT64(measurement.voltageMv * measurement.currentMa / 1000, measurement.activePowerMw);
    TEST_ASSERT_EQUAL_UINT64(77, measurement.energyWh);
    TEST_ASSERT_EQUAL_UINT16(1000, measurement.powerFactor);
}

void test_simulation_produces_growing_cumulative_energy() {
    Bench bench;
    bench.storage.state.lastReportAtEpoch = baseEpoch;  // nenhum envio neste teste
    bench.reboot(0);
    uint64_t previous = 0;
    for (uint64_t step = 1; step <= 360; ++step) {
        bench.tick(step, false);
        TEST_ASSERT_TRUE(bench.scheduler->energyWhToReport() >= previous);
        previous = bench.scheduler->energyWhToReport();
    }
    // 1 hora a 220 W.
    TEST_ASSERT_UINT64_WITHIN(1, 220, previous);

    const double before = bench.scheduler->energyWh();
    bench.scheduler->addEnergy(-50.0, 1.0);
    bench.scheduler->addEnergy(100.0, -1.0);
    TEST_ASSERT_TRUE(before == bench.scheduler->energyWh());
}

void test_no_report_before_the_period_and_exactly_one_when_due() {
    Bench bench;
    bench.storage.state.lastReportAtEpoch = baseEpoch;
    bench.reboot(0);
    for (uint64_t step = 1; step < stepsPerDay; ++step) bench.tick(step, false);
    TEST_ASSERT_EQUAL_UINT64(0, bench.sender.attempts.size());

    bench.tick(stepsPerDay, false);
    TEST_ASSERT_EQUAL_UINT64(1, bench.sender.accepted.size());
    TEST_ASSERT_EQUAL_UINT64(baseEpoch + 86400, bench.storage.state.lastReportAtEpoch);
}

void test_report_interval_is_configurable_for_demos() {
    Bench bench({ 300000, 30, 10000, 300000 });
    for (uint64_t step = 0; step < 60; ++step) bench.tick(step, false);  // 10 minutos
    TEST_ASSERT_EQUAL_UINT64(20, bench.sender.accepted.size());
    TEST_ASSERT_EQUAL_UINT64(60, bench.measurements);
}

void test_remote_interval_change_applies_without_reboot() {
    Bench bench;
    bench.storage.state.lastReportAtEpoch = baseEpoch;
    bench.reboot(0);
    // stepMs é 10 s: 30 passos = 5 minutos, bem abaixo do padrão diário.
    for (uint64_t step = 1; step <= 30; ++step) bench.tick(step, false);
    TEST_ASSERT_EQUAL_UINT64(0, bench.sender.accepted.size());

    bench.scheduler->setReportIntervalSeconds(ReportTiming::effectiveIntervalSeconds(300, 86400));
    bench.tick(31, false);
    TEST_ASSERT_EQUAL_UINT64(1, bench.sender.accepted.size());
}

void test_checkpoint_before_a_planned_restart_keeps_the_energy() {
    Bench bench;
    // Alguns minutos de consumo, abaixo do intervalo de checkpoint periódico.
    for (uint64_t step = 1; step <= 10; ++step) bench.tick(step, false);
    const double before = bench.scheduler->energyWh();
    TEST_ASSERT_TRUE(before > 0.0);
    // Sem o checkpoint explícito, um reinício agora perderia o acumulado desde a última persistência.
    TEST_ASSERT_TRUE(bench.storage.state.energyMilliWh < static_cast<uint64_t>(before * 1000.0));
    TEST_ASSERT_TRUE(bench.scheduler->checkpointNow());
    bench.reboot(0);
    TEST_ASSERT_EQUAL_UINT64(static_cast<uint64_t>(before * 1000.0), bench.scheduler->persistedEnergyMilliWh());
}

void test_remote_interval_outside_the_contract_bounds_keeps_the_default() {
    TEST_ASSERT_EQUAL_UINT64(86400, ReportTiming::effectiveIntervalSeconds(0, 86400));
    TEST_ASSERT_EQUAL_UINT64(86400, ReportTiming::effectiveIntervalSeconds(59, 86400));
    TEST_ASSERT_EQUAL_UINT64(86400, ReportTiming::effectiveIntervalSeconds(7 * 86400 + 1, 86400));
    TEST_ASSERT_EQUAL_UINT64(60, ReportTiming::effectiveIntervalSeconds(60, 86400));
    TEST_ASSERT_EQUAL_UINT64(7 * 86400, ReportTiming::effectiveIntervalSeconds(7 * 86400, 86400));
}

void test_thirty_days_count_measurements_reports_and_tamper_separately() {
    Bench bench;
    const uint64_t days = 30;
    const uint64_t tamperOn = stepsPerDay * 15 / 2;   // dia 7,5
    const uint64_t tamperOff = stepsPerDay * 8;       // reset do simulador
    const uint64_t tamperAgain = stepsPerDay * 20;    // segunda transição local
    bench.sender.outageFrom = baseEpoch + tamperOn * 10;
    bench.sender.outageUntil = bench.sender.outageFrom + 30;  // Oracle indisponível por 3 tentativas

    for (uint64_t step = 0; step < days * stepsPerDay; ++step) {
        const bool localTamper = (step >= tamperOn && step < tamperOff) || step >= tamperAgain;
        bench.tick(step, localTamper);
    }

    uint64_t scheduled = 0;
    for (const Payload &payload : bench.sender.accepted) scheduled += (payload.epoch - baseEpoch) % 86400 == 0 ? 1 : 0;
    const uint64_t immediate = bench.sender.accepted.size() - scheduled;
    TEST_ASSERT_EQUAL_UINT64(259200, bench.measurements);
    TEST_ASSERT_EQUAL_UINT64(30, scheduled);
    // Duas transições locais de tamper, um envio imediato: a segunda é absorvida pelo latch.
    TEST_ASSERT_EQUAL_UINT64(1, immediate);
    TEST_ASSERT_EQUAL_UINT64(31, bench.sender.accepted.size());
    TEST_ASSERT_EQUAL_UINT64(31, bench.sender.prepared.size());
    TEST_ASSERT_EQUAL_UINT64(34, bench.sender.attempts.size());

    // A notificação de tamper é uma leitura extra, reenviada com a mesma sequence durante a indisponibilidade.
    const Payload &tamperReport = bench.sender.prepared[8];
    TEST_ASSERT_TRUE(tamperReport.tamper);
    TEST_ASSERT_EQUAL_UINT64(baseEpoch + tamperOn * 10, tamperReport.epoch);
    TEST_ASSERT_EQUAL_UINT64(4, bench.sender.attemptsFor(tamperReport.sequence));
    // Toda leitura aceita após a notificação carrega o flag travado, mesmo com o simulador indicando normal.
    TEST_ASSERT_EQUAL_UINT64(23, countAccepted(bench.sender, true));
    for (size_t index = 0; index < bench.sender.accepted.size(); ++index) {
        const Payload &payload = bench.sender.accepted[index];
        TEST_ASSERT_EQUAL(payload.epoch >= tamperReport.epoch, payload.tamper);
    }
    TEST_ASSERT_TRUE(bench.storage.state.tamperConfirmed);
    TEST_ASSERT_FALSE(bench.storage.state.tamperPending);
    TEST_ASSERT_EQUAL_INT(2, bench.storage.tamperWrites);

    // Sequences estritamente crescentes, contador não decrescente e deltas que somam exatamente (sem perda nem contagem dupla).
    uint64_t consumed = 0;
    for (size_t index = 1; index < bench.sender.accepted.size(); ++index) {
        const Payload &previous = bench.sender.accepted[index - 1];
        const Payload &current = bench.sender.accepted[index];
        TEST_ASSERT_TRUE(current.sequence > previous.sequence);
        TEST_ASSERT_TRUE(current.epoch > previous.epoch);
        TEST_ASSERT_TRUE(current.energyWh >= previous.energyWh);
        consumed += current.energyWh - previous.energyWh;
    }
    const Payload &first = bench.sender.accepted.front();
    const Payload &last = bench.sender.accepted.back();
    TEST_ASSERT_EQUAL_UINT64(last.energyWh - first.energyWh, consumed);
    const double expectedLastWh = simulatedActivePowerW * static_cast<double>((last.epoch - baseEpoch) + 10) / 3600.0;
    TEST_ASSERT_UINT64_WITHIN(1, static_cast<uint64_t>(expectedLastWh), last.energyWh);

    // NVS: um checkpoint a cada 5 minutos (aqui os envios coincidem com os checkpoints), nunca um por medição.
    TEST_ASSERT_EQUAL_INT(8640, bench.storage.energyWrites);
    TEST_ASSERT_EQUAL_INT(30, bench.storage.lastReportWrites);
}

void test_checkpoint_cadence_fits_the_flash_erase_budget() {
    Bench bench;
    bench.storage.state.lastReportAtEpoch = baseEpoch;
    bench.reboot(0);
    for (uint64_t step = 1; step <= stepsPerDay; ++step) bench.tick(step, false);
    TEST_ASSERT_EQUAL_INT(288, bench.storage.energyWrites);

    // Estimativa da Espressif para a NVS: cerca de um apagamento de página a cada 126 gravações; a flash NOR suporta ~100 mil apagamentos (10 mil, conservador).
    const uint64_t writesInTenYears = static_cast<uint64_t>(bench.storage.energyWrites) * 365 * 10;
    const uint64_t erasesInTenYears = writesInTenYears / 126;
    TEST_ASSERT_TRUE(erasesInTenYears < 10000);
}

void test_reboot_before_checkpoint_never_regresses_below_a_reported_value() {
    Bench bench;
    bench.storage.state.lastReportAtEpoch = baseEpoch + 150 - 86400;  // o envio cai entre dois checkpoints
    bench.reboot(0);
    for (uint64_t step = 1; step <= 29; ++step) bench.tick(step, false);  // até 290 s, antes do checkpoint de 300 s
    TEST_ASSERT_EQUAL_UINT64(1, bench.sender.accepted.size());
    const uint64_t reported = bench.sender.accepted.back().energyWh;
    const double beforeReboot = bench.scheduler->energyWh();

    bench.reboot(29 * stepMs);
    const double restored = bench.scheduler->energyWh();
    TEST_ASSERT_TRUE(static_cast<uint64_t>(restored) >= reported);
    TEST_ASSERT_TRUE(restored <= beforeReboot);
    // A perda é limitada a um intervalo de checkpoint na potência simulada.
    TEST_ASSERT_TRUE(beforeReboot - restored <= simulatedActivePowerW * 300.0 / 3600.0);

    bench.storage.state.lastReportAtEpoch = 0;
    bench.reboot(29 * stepMs);
    bench.tick(30, false);
    TEST_ASSERT_TRUE(bench.sender.accepted.back().energyWh >= reported);
    TEST_ASSERT_TRUE(bench.sender.accepted.back().sequence > bench.sender.accepted.front().sequence);
}

void test_tamper_pending_survives_reboots_and_ambiguous_replies() {
    Bench bench;
    bench.storage.state.lastReportAtEpoch = baseEpoch;
    bench.reboot(0);

    // Detectado enquanto o relógio ainda não é válido: persistido antes de qualquer tentativa de rede.
    bench.tick(1, true, false);
    TEST_ASSERT_TRUE(bench.storage.state.tamperPending);
    TEST_ASSERT_EQUAL_UINT64(0, bench.sender.attempts.size());

    // Reinício: o simulador (RAM) volta ao normal, a notificação pendente não.
    bench.reboot(1 * stepMs);
    bench.sender.scripted = { 504, -1003 };
    bench.tick(2, false);
    TEST_ASSERT_TRUE(bench.scheduler->hasPendingPayload());
    const uint64_t firstSequence = bench.sender.prepared.back().sequence;
    TEST_ASSERT_TRUE(bench.sender.prepared.back().tamper);
    bench.tick(3, false);
    TEST_ASSERT_EQUAL_UINT64(2, bench.sender.attemptsFor(firstSequence));
    TEST_ASSERT_TRUE(bench.storage.state.tamperPending);

    // Uma rejeição definitiva descarta o payload, mas nunca a notificação.
    bench.sender.scripted = { 409 };
    bench.tick(4, false);
    TEST_ASSERT_FALSE(bench.scheduler->hasPendingPayload());
    TEST_ASSERT_TRUE(bench.storage.state.tamperPending);
    TEST_ASSERT_FALSE(bench.storage.state.tamperConfirmed);
    for (uint64_t step = 5; step < 34; ++step) bench.tick(step, false);  // espera após rejeição: 300 s
    TEST_ASSERT_EQUAL_UINT64(3, bench.sender.attempts.size());

    bench.reboot(34 * stepMs);
    bench.tick(34, false);
    TEST_ASSERT_EQUAL_UINT64(2, bench.sender.prepared.size());
    TEST_ASSERT_TRUE(bench.sender.prepared.back().sequence > firstSequence);
    TEST_ASSERT_TRUE(bench.sender.prepared.back().tamper);
    TEST_ASSERT_TRUE(bench.storage.state.tamperConfirmed);
    TEST_ASSERT_FALSE(bench.storage.state.tamperPending);

    // Travado: os envios programados seguintes continuam reportando tamper, mesmo com o simulador local indicando normal.
    for (uint64_t step = 35; step <= stepsPerDay + 1; ++step) bench.tick(step, step % 2 == 0);
    TEST_ASSERT_EQUAL_UINT64(2, bench.sender.accepted.size());
    TEST_ASSERT_EQUAL_UINT64(3, bench.sender.prepared.size());
    TEST_ASSERT_TRUE(bench.sender.accepted.back().tamper);
    TEST_ASSERT_EQUAL_UINT64(baseEpoch + 86400, bench.sender.accepted.back().epoch);
}

void test_cleared_tamper_reports_normal_again_and_new_detection_latches() {
    Bench bench;
    bench.tick(0, true);  // primeiro envio já leva o tamper e confirma
    TEST_ASSERT_TRUE(bench.storage.state.tamperConfirmed);
    TEST_ASSERT_TRUE(bench.sender.accepted.back().tamper);

    // Distribuidora regularizou on-chain e o sensor voltou ao normal: o próximo período sai sem tamper.
    TEST_ASSERT_TRUE(bench.scheduler->clearConfirmedTamper());
    TEST_ASSERT_FALSE(bench.storage.state.tamperConfirmed);
    TEST_ASSERT_FALSE(bench.scheduler->clearConfirmedTamper());
    for (uint64_t step = 1; step <= stepsPerDay; ++step) bench.tick(step, false);
    TEST_ASSERT_EQUAL_UINT64(2, bench.sender.accepted.size());
    TEST_ASSERT_FALSE(bench.sender.accepted.back().tamper);

    // Nova violação: notificação imediata, travada de novo.
    bench.tick(stepsPerDay + 1, true);
    TEST_ASSERT_EQUAL_UINT64(3, bench.sender.accepted.size());
    TEST_ASSERT_TRUE(bench.sender.accepted.back().tamper);
    TEST_ASSERT_TRUE(bench.storage.state.tamperConfirmed);
}

void test_clear_keeps_undelivered_tamper_notification() {
    Bench bench;
    bench.tick(0, true, false);  // sem relógio: fica só pendente
    TEST_ASSERT_TRUE(bench.storage.state.tamperPending);
    TEST_ASSERT_FALSE(bench.scheduler->clearConfirmedTamper());
    TEST_ASSERT_TRUE(bench.storage.state.tamperPending);
}

void test_transient_failure_resends_the_same_payload_and_rejection_backs_off() {
    Bench bench;
    bench.sender.scripted = { 502, 422 };
    bench.tick(0, false);
    bench.tick(1, false);
    TEST_ASSERT_EQUAL_UINT64(1, bench.sender.prepared.size());
    TEST_ASSERT_EQUAL_UINT64(2, bench.sender.attemptsFor(bench.sender.prepared.front().sequence));
    TEST_ASSERT_EQUAL_UINT64(0, bench.storage.state.lastReportAtEpoch);

    for (uint64_t step = 2; step < 31; ++step) bench.tick(step, false);
    TEST_ASSERT_EQUAL_UINT64(2, bench.sender.attempts.size());
    bench.tick(31, false);
    TEST_ASSERT_EQUAL_UINT64(2, bench.sender.prepared.size());
    TEST_ASSERT_EQUAL_UINT64(1, bench.sender.accepted.size());
    TEST_ASSERT_EQUAL_UINT64(baseEpoch + 310, bench.storage.state.lastReportAtEpoch);
}

int main() {
    UNITY_BEGIN();
    RUN_TEST(test_elapsed_ms_is_wrap_safe);
    RUN_TEST(test_period_due_uses_wall_clock_and_rejects_clock_moving_back);
    RUN_TEST(test_tamper_edge_is_new_only_once);
    RUN_TEST(test_oracle_status_classification);
    RUN_TEST(test_sequence_is_strictly_increasing_and_never_wraps);
    RUN_TEST(test_simulated_measurement_power_matches_voltage_and_current);
    RUN_TEST(test_simulation_produces_growing_cumulative_energy);
    RUN_TEST(test_no_report_before_the_period_and_exactly_one_when_due);
    RUN_TEST(test_report_interval_is_configurable_for_demos);
    RUN_TEST(test_remote_interval_change_applies_without_reboot);
    RUN_TEST(test_remote_interval_outside_the_contract_bounds_keeps_the_default);
    RUN_TEST(test_checkpoint_before_a_planned_restart_keeps_the_energy);
    RUN_TEST(test_thirty_days_count_measurements_reports_and_tamper_separately);
    RUN_TEST(test_checkpoint_cadence_fits_the_flash_erase_budget);
    RUN_TEST(test_reboot_before_checkpoint_never_regresses_below_a_reported_value);
    RUN_TEST(test_tamper_pending_survives_reboots_and_ambiguous_replies);
    RUN_TEST(test_cleared_tamper_reports_normal_again_and_new_detection_latches);
    RUN_TEST(test_clear_keeps_undelivered_tamper_notification);
    RUN_TEST(test_transient_failure_resends_the_same_payload_and_rejection_backs_off);
    return UNITY_END();
}

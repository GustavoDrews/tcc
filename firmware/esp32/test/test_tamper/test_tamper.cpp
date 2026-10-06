#include <unity.h>

#include "tamper_simulator.h"
#include "../../src/tamper_simulator.cpp"

void test_initial_state_is_normal() {
    TamperSimulator simulator;
    TEST_ASSERT_FALSE(simulator.read());
}

void test_toggle_detects_tamper() {
    TamperSimulator simulator;

    simulator.toggle();

    TEST_ASSERT_TRUE(simulator.read());
}

void test_toggle_returns_to_normal_in_simulator() {
    TamperSimulator simulator;
    simulator.toggle();

    simulator.toggle();

    TEST_ASSERT_FALSE(simulator.read());
}

void test_serial_commands_toggle_and_report_state() {
    TamperSimulator simulator;

    TEST_ASSERT_TRUE(simulator.processCommand('t'));
    TEST_ASSERT_TRUE(simulator.read());
    TEST_ASSERT_TRUE(simulator.processCommand('r'));
    TEST_ASSERT_TRUE(simulator.processCommand('t'));
    TEST_ASSERT_FALSE(simulator.read());
    TEST_ASSERT_FALSE(simulator.processCommand('x'));
}

int main() {
    UNITY_BEGIN();
    RUN_TEST(test_initial_state_is_normal);
    RUN_TEST(test_toggle_detects_tamper);
    RUN_TEST(test_toggle_returns_to_normal_in_simulator);
    RUN_TEST(test_serial_commands_toggle_and_report_state);
    return UNITY_END();
}

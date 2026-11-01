#include <unity.h>

#include "simulador_violacao.h"
#include "../../src/simulador_violacao.cpp"

void test_estado_inicial_e_normal() {
    SimuladorViolacao simulador;
    TEST_ASSERT_FALSE(simulador.ler());
}

void test_alternar_detecta_violacao() {
    SimuladorViolacao simulador;

    simulador.alternar();

    TEST_ASSERT_TRUE(simulador.ler());
}

void test_alternar_volta_ao_normal_no_simulador() {
    SimuladorViolacao simulador;
    simulador.alternar();

    simulador.alternar();

    TEST_ASSERT_FALSE(simulador.ler());
}

void test_comandos_seriais_alternam_e_informam_estado() {
    SimuladorViolacao simulador;

    TEST_ASSERT_TRUE(simulador.processarComando('t'));
    TEST_ASSERT_TRUE(simulador.ler());
    TEST_ASSERT_TRUE(simulador.processarComando('r'));
    TEST_ASSERT_TRUE(simulador.processarComando('t'));
    TEST_ASSERT_FALSE(simulador.ler());
    TEST_ASSERT_FALSE(simulador.processarComando('x'));
}

int main() {
    UNITY_BEGIN();
    RUN_TEST(test_estado_inicial_e_normal);
    RUN_TEST(test_alternar_detecta_violacao);
    RUN_TEST(test_alternar_volta_ao_normal_no_simulador);
    RUN_TEST(test_comandos_seriais_alternam_e_informam_estado);
    return UNITY_END();
}

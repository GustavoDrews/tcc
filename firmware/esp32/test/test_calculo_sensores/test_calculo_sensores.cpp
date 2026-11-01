#include <cmath>

#include <unity.h>

#include "calculo_sensores.h"
#include "medicao.h"
#include "../../src/calculo_sensores.cpp"
#include "../../src/medicao.cpp"

void test_rms_tira_offset_e_aplica_calibracao() {
    const int amostras[] = { 7, 13, 7, 13 };

    const CalculoSensores::ResultadoRms resultado = CalculoSensores::calcularRms(amostras, 4, 2.0);

    TEST_ASSERT_FLOAT_WITHIN(0.001f, 10.0f, static_cast<float>(resultado.offset));
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 3.0f, static_cast<float>(resultado.rmsBruto));
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 6.0f, static_cast<float>(resultado.rms));
}

void test_potencia_ativa_usa_amostras_sincronizadas_centradas_e_calibracao() {
    const int amostrasTensao[] = { 11, 9, 11, 9 };
    const int amostrasCorrente[] = { 22, 18, 22, 18 };

    const double potencia = CalculoSensores::potenciaAtiva(
        amostrasTensao, amostrasCorrente, 4, 10.0, 20.0, 2.0, 3.0);

    TEST_ASSERT_FLOAT_WITHIN(0.001f, 12.0f, static_cast<float>(potencia));
}

void test_potencia_aparente_e_fator_potencia() {
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 440.0f, static_cast<float>(CalculoSensores::potenciaAparente(220.0, 2.0)));
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 0.5f, static_cast<float>(CalculoSensores::fatorPotencia(220.0, 440.0, 0.001)));
}

void test_fator_potencia_zero_com_potencia_aparente_desprezivel() {
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 0.0f, static_cast<float>(CalculoSensores::fatorPotencia(10.0, 0.0001, 0.001)));
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 0.0f, static_cast<float>(CalculoSensores::fatorPotencia(10.0, 0.0, 0.001)));
}

void test_energia_acumula_potencia_pelas_horas_decorridas() {
    CalculoSensores::AcumuladorEnergia energia;

    energia.adicionar(100.0, 0.5);
    energia.adicionar(50.0, 1.0);
    energia.adicionar(100.0, -1.0);

    TEST_ASSERT_FLOAT_WITHIN(0.001f, 100.0f, static_cast<float>(energia.energiaWh()));
}

void test_acumulador_retoma_do_valor_gravado() {
    CalculoSensores::AcumuladorEnergia energia;

    energia.retomar(12.5);
    energia.adicionar(100.0, 0.5);
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 62.5f, static_cast<float>(energia.energiaWh()));

    CalculoSensores::AcumuladorEnergia intocado;
    intocado.retomar(-3.0);
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 0.0f, static_cast<float>(intocado.energiaWh()));
}

void test_acumulador_e_monotonico_com_potencia_nao_negativa() {
    CalculoSensores::AcumuladorEnergia energia;
    double anterior = 0.0;
    for (int passo = 0; passo < 1000; ++passo) {
        energia.adicionar(static_cast<double>(passo % 7) * 10.0, 1.0 / 360.0);
        TEST_ASSERT_TRUE(energia.energiaWh() >= anterior);
        anterior = energia.energiaWh();
    }
}

void test_rms_vazio_e_zero() {
    const CalculoSensores::ResultadoRms resultado = CalculoSensores::calcularRms(nullptr, 0, 2.0);

    TEST_ASSERT_FLOAT_WITHIN(0.001f, 0.0f, static_cast<float>(resultado.offset));
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 0.0f, static_cast<float>(resultado.rmsBruto));
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 0.0f, static_cast<float>(resultado.rms));
}

void test_medicao_bruta_e_distinta_da_medicao() {
    MedicaoBruta bruta = {};
    Medicao medicao = {};
    TEST_ASSERT_FALSE(sizeof(bruta) == sizeof(medicao));
}

void test_calibracao_converte_tensao_corrente_potencia_e_energia() {
    const MedicaoBruta bruta = {
        42, 0.0, 0.0, 2048.0, 10.0, 2.0, 20.0, 0.5, 3.0, false
    };
    const ConfigCalibracao calibracao = { 110.0, 2.0, true };
    Medicao medicao = {};

    TEST_ASSERT_TRUE(converterMedicaoBruta(bruta, calibracao, medicao));
    TEST_ASSERT_EQUAL_UINT64(225280000, medicao.tensaoMv);
    TEST_ASSERT_EQUAL_UINT64(20000, medicao.correnteMa);
    TEST_ASSERT_EQUAL_UINT64(440000, medicao.potenciaAtivaMw);
    TEST_ASSERT_EQUAL_UINT64(660, medicao.energiaWh);
    TEST_ASSERT_EQUAL_UINT16(500, medicao.fatorPotencia);
}

void test_mesma_entrada_bruta_e_calibracao_sao_deterministicas() {
    const MedicaoBruta bruta = { 7, 0.0, 0.0, 2.0, 3.0, 4.0, 6.0, 0.75, 1.0, false };
    const ConfigCalibracao calibracao = { 100.0, 10.0, true };
    Medicao primeiro = {};
    Medicao segundo = {};

    TEST_ASSERT_TRUE(converterMedicaoBruta(bruta, calibracao, primeiro));
    TEST_ASSERT_TRUE(converterMedicaoBruta(bruta, calibracao, segundo));
    TEST_ASSERT_EQUAL_MEMORY(&primeiro, &segundo, sizeof(primeiro));
}

void test_violacao_passa_para_a_medicao() {
    const MedicaoBruta bruta = { 7, 0.0, 0.0, 2.0, 3.0, 4.0, 6.0, 0.75, 1.0, true };
    const ConfigCalibracao calibracao = { 100.0, 10.0, true };
    Medicao medicao = {};

    TEST_ASSERT_TRUE(converterMedicaoBruta(bruta, calibracao, medicao));
    TEST_ASSERT_TRUE(medicao.violacaoDetectada);
}

void test_calibracao_invalida_bloqueia_envio_real_e_conversao() {
    const MedicaoBruta bruta = { 7, 0.0, 0.0, 2.0, 3.0, 4.0, 6.0, 0.75, 1.0, false };
    const ConfigCalibracao calibracao = { 100.0, 10.0, false };
    Medicao medicao = {};

    TEST_ASSERT_FALSE(calibracaoPermiteEnvioReal(calibracao));
    TEST_ASSERT_FALSE(converterMedicaoBruta(bruta, calibracao, medicao));
}

void test_calibracao_valida_permite_envio_real() {
    const ConfigCalibracao calibracao = { 100.0, 10.0, true };
    TEST_ASSERT_TRUE(calibracaoPermiteEnvioReal(calibracao));
}

int main() {
    UNITY_BEGIN();
    RUN_TEST(test_rms_tira_offset_e_aplica_calibracao);
    RUN_TEST(test_potencia_ativa_usa_amostras_sincronizadas_centradas_e_calibracao);
    RUN_TEST(test_potencia_aparente_e_fator_potencia);
    RUN_TEST(test_fator_potencia_zero_com_potencia_aparente_desprezivel);
    RUN_TEST(test_energia_acumula_potencia_pelas_horas_decorridas);
    RUN_TEST(test_acumulador_retoma_do_valor_gravado);
    RUN_TEST(test_acumulador_e_monotonico_com_potencia_nao_negativa);
    RUN_TEST(test_rms_vazio_e_zero);
    RUN_TEST(test_medicao_bruta_e_distinta_da_medicao);
    RUN_TEST(test_calibracao_converte_tensao_corrente_potencia_e_energia);
    RUN_TEST(test_mesma_entrada_bruta_e_calibracao_sao_deterministicas);
    RUN_TEST(test_violacao_passa_para_a_medicao);
    RUN_TEST(test_calibracao_invalida_bloqueia_envio_real_e_conversao);
    RUN_TEST(test_calibracao_valida_permite_envio_real);
    return UNITY_END();
}

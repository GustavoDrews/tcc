#include <unity.h>

#include "../../src/protocolo_ativacao.h"
#include "../../src/protocolo_ativacao.cpp"
#include "../../src/estado_provisionamento.h"
#include "../../src/estado_provisionamento.cpp"

class ArmazenamentoProvisionamentoFalso : public ArmazenamentoEstadoProvisionamento {
public:
    bool ler(uint8_t &valor, bool &encontrado) override {
        valor = codigo;
        encontrado = hasEstado;
        return leituraFunciona;
    }

    bool gravar(uint8_t valor) override {
        if (!gravacaoFunciona) return false;
        codigo = valor;
        hasEstado = true;
        return true;
    }

    uint8_t codigo = 0;
    bool hasEstado = false;
    bool leituraFunciona = true;
    bool gravacaoFunciona = true;
    uint8_t chavePublica[32] = { 0x01, 0x02, 0x03 };
};

void test_estado_inicial_nao_provisionado() {
    ArmazenamentoProvisionamentoFalso armazenamento;
    EstadoProvisionamento estado;

    TEST_ASSERT_TRUE(estado.iniciar(armazenamento));
    TEST_ASSERT_TRUE(estado.isPronto());
    TEST_ASSERT_FALSE(estado.isProvisionado());
}

void test_provisionamento_sobrevive_ao_reinicio_sem_trocar_chave() {
    ArmazenamentoProvisionamentoFalso armazenamento;
    EstadoProvisionamento antesDeReiniciar;
    TEST_ASSERT_TRUE(antesDeReiniciar.iniciar(armazenamento));
    TEST_ASSERT_TRUE(antesDeReiniciar.marcarProvisionado());
    const uint8_t chaveEsperada[] = { 0x01, 0x02, 0x03 };

    EstadoProvisionamento depoisDeReiniciar;
    TEST_ASSERT_TRUE(depoisDeReiniciar.iniciar(armazenamento));
    TEST_ASSERT_TRUE(depoisDeReiniciar.isProvisionado());
    TEST_ASSERT_EQUAL_UINT8_ARRAY(chaveEsperada, armazenamento.chavePublica, sizeof(chaveEsperada));
}

void test_provisionamento_tls_sobrevive_ao_reinicio() {
    ArmazenamentoProvisionamentoFalso armazenamento;
    EstadoProvisionamento antesDeReiniciar;
    TEST_ASSERT_TRUE(antesDeReiniciar.iniciar(armazenamento));
    TEST_ASSERT_TRUE(antesDeReiniciar.marcarProvisionado());
    TEST_ASSERT_TRUE(antesDeReiniciar.marcarTlsProvisionado());

    EstadoProvisionamento depoisDeReiniciar;
    TEST_ASSERT_TRUE(depoisDeReiniciar.iniciar(armazenamento));
    TEST_ASSERT_TRUE(depoisDeReiniciar.isProvisionado());
    TEST_ASSERT_TRUE(depoisDeReiniciar.isTlsProvisionado());
}

void test_tls_nao_pula_provisionamento_ed25519() {
    ArmazenamentoProvisionamentoFalso armazenamento;
    EstadoProvisionamento estado;
    TEST_ASSERT_TRUE(estado.iniciar(armazenamento));
    TEST_ASSERT_FALSE(estado.marcarTlsProvisionado());
    TEST_ASSERT_FALSE(estado.isTlsProvisionado());
}

void test_falha_ao_gravar_nao_marca_provisionado() {
    ArmazenamentoProvisionamentoFalso armazenamento;
    armazenamento.gravacaoFunciona = false;
    EstadoProvisionamento estado;
    TEST_ASSERT_TRUE(estado.iniciar(armazenamento));
    TEST_ASSERT_FALSE(estado.marcarProvisionado());
    TEST_ASSERT_FALSE(estado.isProvisionado());
}

void test_payload_ativacao_so_tem_identidade_publica() {
    const std::string token(64, 'a');
    const std::string chavePublica = "0x" + std::string(64, '1');
    const std::string prova = "0x" + std::string(128, '2');
    const std::string csr = "-----BEGIN CERTIFICATE REQUEST-----\npublic csr bytes\n-----END CERTIFICATE REQUEST-----";
    const std::string payload = montarPayloadAtivacao(1, "ESP32-001", chavePublica, token, prova, csr);

    TEST_ASSERT_TRUE(payload.find("\"idDispositivo\":\"ESP32-001\"") != std::string::npos);
    TEST_ASSERT_TRUE(payload.find("\"idMedidor\":1") != std::string::npos);
    TEST_ASSERT_TRUE(payload.find("\"chavePublica\":\"" + chavePublica + "\"") != std::string::npos);
    TEST_ASSERT_TRUE(payload.find("\"tokenAtivacao\":\"" + token + "\"") != std::string::npos);
    TEST_ASSERT_TRUE(payload.find("\"prova\":\"" + prova + "\"") != std::string::npos);
    TEST_ASSERT_TRUE(payload.find("\"csrTls\":\"-----BEGIN CERTIFICATE REQUEST-----\\u000apublic csr bytes") != std::string::npos);
    TEST_ASSERT_TRUE(payload.find("chavePrivada") == std::string::npos);
    TEST_ASSERT_TRUE(payload.find("privateKey") == std::string::npos);
}

void test_texto_canonico_ativacao_e_normalizacao_token() {
    std::string normalizado;
    TEST_ASSERT_TRUE(normalizarTokenAtivacao(std::string(64, 'A'), normalizado));
    TEST_ASSERT_EQUAL_STRING(std::string(64, 'a').c_str(), normalizado.c_str());
    TEST_ASSERT_FALSE(normalizarTokenAtivacao("curto", normalizado));

    const std::string canonico = textoCanonicoAtivacao(1, "ESP32-001", "0xABCDEF", std::string(64, 'A'), "deadbeef");
    TEST_ASSERT_EQUAL_STRING(
        "tcc-ativacao-v1\nidMedidor=1\nidDispositivo=ESP32-001\nchavePublica=0xabcdef\ntokenAtivacao=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\ncsrTlsSha256=deadbeef",
        canonico.c_str());
}

int main() {
    UNITY_BEGIN();
    RUN_TEST(test_estado_inicial_nao_provisionado);
    RUN_TEST(test_provisionamento_sobrevive_ao_reinicio_sem_trocar_chave);
    RUN_TEST(test_provisionamento_tls_sobrevive_ao_reinicio);
    RUN_TEST(test_tls_nao_pula_provisionamento_ed25519);
    RUN_TEST(test_falha_ao_gravar_nao_marca_provisionado);
    RUN_TEST(test_payload_ativacao_so_tem_identidade_publica);
    RUN_TEST(test_texto_canonico_ativacao_e_normalizacao_token);
    return UNITY_END();
}

#include <stdint.h>

#include <memory>
#include <vector>

#include <unity.h>

#include "medicao.h"
#include "agendador_envio.h"
#include "armazenamento_sequencia.h"
#include "../../src/medicao.cpp"
#include "../../src/agendador_envio.cpp"
#include "../../src/calculo_sensores.cpp"

namespace {

constexpr uint64_t epochBase = 1700000000;
constexpr uint32_t passoMs = 10000;
constexpr uint64_t passosPorDia = 86400000 / passoMs;
constexpr double horasPorPasso = static_cast<double>(passoMs) / 3600000.0;
const ConfigAgendadorEnvio configDiaria = { 300000, 86400, 10000, 300000 };

struct ArmazenamentoFalso final : ArmazenamentoEstadoEnvio {
    EstadoEnvio estado = {};
    int gravacoesEnergia = 0;
    int gravacoesUltimoEnvio = 0;
    int gravacoesViolacao = 0;

    bool carregarEstadoEnvio(EstadoEnvio &carregado) override {
        carregado = estado;
        return true;
    }
    bool gravarEnergiaMilliWh(uint64_t energiaMilliWh) override {
        estado.energiaMilliWh = energiaMilliWh;
        ++gravacoesEnergia;
        return true;
    }
    bool gravarUltimoEnvioEm(uint64_t epoch) override {
        estado.ultimoEnvioEmEpoch = epoch;
        ++gravacoesUltimoEnvio;
        return true;
    }
    bool gravarViolacao(bool pendente, bool confirmada) override {
        estado.violacaoPendente = pendente;
        estado.violacaoConfirmada = confirmada;
        ++gravacoesViolacao;
        return true;
    }
};

struct Payload {
    uint64_t sequencia;
    uint64_t epoch;
    uint64_t energiaWh;
    bool violacao;
};

// Faz o papel da reserva de sequência, da assinatura Ed25519 e do POST mTLS. 2xx = leitura aceita on-chain.
struct EnviadorFalso final : EnviadorLeitura {
    uint64_t sequencia = 0;  // sobrevive a reinícios, como a sequência na NVS
    uint64_t epoch = 0;
    uint64_t quedaDesde = 0;
    uint64_t quedaAte = 0;
    std::vector<int> roteiro;
    std::vector<Payload> preparados;
    std::vector<uint64_t> tentativas;
    std::vector<Payload> aceitos;

    bool preparar(uint64_t epochLeitura, uint64_t energiaWh, bool violacao) override {
        uint64_t proxima;
        if (!proximaSequenciaApos(sequencia, proxima)) return false;
        sequencia = proxima;
        preparados.push_back({ proxima, epochLeitura, energiaWh, violacao });
        return true;
    }

    int enviar() override {
        tentativas.push_back(preparados.back().sequencia);
        int codigo = 201;
        if (!roteiro.empty()) {
            codigo = roteiro.front();
            roteiro.erase(roteiro.begin());
        } else if (epoch >= quedaDesde && epoch < quedaAte) {
            codigo = 504;
        }
        if (codigo >= 200 && codigo < 300) aceitos.push_back(preparados.back());
        return codigo;
    }

    uint64_t tentativasDe(uint64_t sequenciaPayload) const {
        uint64_t quantidade = 0;
        for (const uint64_t tentativa : tentativas) quantidade += tentativa == sequenciaPayload ? 1 : 0;
        return quantidade;
    }
};

struct Bancada {
    ArmazenamentoFalso armazenamento;
    EnviadorFalso enviador;
    ConfigAgendadorEnvio config;
    std::unique_ptr<AgendadorEnvio> agendador;
    uint64_t medicoes = 0;

    explicit Bancada(const ConfigAgendadorEnvio &configAgendador = configDiaria) : config(configAgendador) {
        reiniciar(0);
    }

    // A RAM se perde; só o que está no ArmazenamentoFalso (a NVS) sobrevive.
    void reiniciar(uint32_t agoraMs) {
        agendador.reset(new AgendadorEnvio(armazenamento, config));
        TEST_ASSERT_TRUE(agendador->iniciar(agoraMs));
    }

    // Um ciclo de medição seguido da etapa de comunicação, como faz o main.cpp.
    void ciclo(uint64_t passo, bool violacaoLocal, bool relogioValido = true) {
        ++medicoes;
        agendador->adicionarEnergia(potenciaAtivaSimuladaW, horasPorPasso);
        enviador.epoch = epochBase + passo * (passoMs / 1000);
        agendador->atender(static_cast<uint32_t>(passo * passoMs), relogioValido ? enviador.epoch : 0, violacaoLocal, enviador);
    }
};

uint64_t contarAceitos(const EnviadorFalso &enviador, bool violacao) {
    uint64_t quantidade = 0;
    for (const Payload &payload : enviador.aceitos) quantidade += payload.violacao == violacao ? 1 : 0;
    return quantidade;
}

}

void test_passou_ms_seguro_contra_estouro() {
    TEST_ASSERT_TRUE(TempoEnvio::passouMs(5, UINT32_MAX - 4, 10));
    TEST_ASSERT_FALSE(TempoEnvio::passouMs(104, 95, 10));
    TEST_ASSERT_TRUE(TempoEnvio::passouMs(105, 95, 10));
}

void test_periodo_vencido_usa_relogio_e_ignora_relogio_voltando() {
    TEST_ASSERT_TRUE(TempoEnvio::periodoVencido(epochBase, 0, 86400));
    TEST_ASSERT_FALSE(TempoEnvio::periodoVencido(epochBase + 86399, epochBase, 86400));
    TEST_ASSERT_TRUE(TempoEnvio::periodoVencido(epochBase + 86400, epochBase, 86400));
    TEST_ASSERT_FALSE(TempoEnvio::periodoVencido(epochBase - 1, epochBase, 86400));
}

void test_borda_da_violacao_so_e_nova_uma_vez() {
    TEST_ASSERT_TRUE(TempoEnvio::isBordaSubidaViolacao(true, false, false));
    TEST_ASSERT_FALSE(TempoEnvio::isBordaSubidaViolacao(false, false, false));
    TEST_ASSERT_FALSE(TempoEnvio::isBordaSubidaViolacao(true, true, false));
    TEST_ASSERT_FALSE(TempoEnvio::isBordaSubidaViolacao(true, false, true));
}

void test_classificacao_do_codigo_do_oracle() {
    TEST_ASSERT_TRUE(classificarCodigoOracle(201) == ResultadoEnvio::Confirmado);
    TEST_ASSERT_TRUE(classificarCodigoOracle(200) == ResultadoEnvio::Confirmado);
    TEST_ASSERT_TRUE(classificarCodigoOracle(409) == ResultadoEnvio::Recusado);
    TEST_ASSERT_TRUE(classificarCodigoOracle(422) == ResultadoEnvio::Recusado);
    TEST_ASSERT_TRUE(classificarCodigoOracle(502) == ResultadoEnvio::Transitorio);
    TEST_ASSERT_TRUE(classificarCodigoOracle(504) == ResultadoEnvio::Transitorio);
    TEST_ASSERT_TRUE(classificarCodigoOracle(-1000) == ResultadoEnvio::Transitorio);
    TEST_ASSERT_TRUE(classificarCodigoOracle(-1003) == ResultadoEnvio::Transitorio);
}

void test_sequencia_cresce_e_nunca_da_a_volta() {
    uint64_t proxima = 0;
    TEST_ASSERT_TRUE(proximaSequenciaApos(0, proxima));
    TEST_ASSERT_EQUAL_UINT64(1, proxima);
    TEST_ASSERT_TRUE(proximaSequenciaApos(41, proxima));
    TEST_ASSERT_EQUAL_UINT64(42, proxima);
    TEST_ASSERT_FALSE(proximaSequenciaApos(UINT64_MAX, proxima));
}

void test_potencia_simulada_bate_com_tensao_e_corrente() {
    const Medicao medicao = criarMedicaoSimulada(10, 77);
    TEST_ASSERT_EQUAL_UINT64(220000, medicao.potenciaAtivaMw);
    TEST_ASSERT_EQUAL_UINT64(medicao.tensaoMv * medicao.correnteMa / 1000, medicao.potenciaAtivaMw);
    TEST_ASSERT_EQUAL_UINT64(77, medicao.energiaWh);
    TEST_ASSERT_EQUAL_UINT16(1000, medicao.fatorPotencia);
}

void test_simulacao_gera_energia_acumulada_crescente() {
    Bancada bancada;
    bancada.armazenamento.estado.ultimoEnvioEmEpoch = epochBase;  // nenhum envio neste teste
    bancada.reiniciar(0);
    uint64_t anterior = 0;
    for (uint64_t passo = 1; passo <= 360; ++passo) {
        bancada.ciclo(passo, false);
        TEST_ASSERT_TRUE(bancada.agendador->energiaWhParaEnviar() >= anterior);
        anterior = bancada.agendador->energiaWhParaEnviar();
    }
    // 1 hora a 220 W.
    TEST_ASSERT_UINT64_WITHIN(1, 220, anterior);

    const double antes = bancada.agendador->energiaWh();
    bancada.agendador->adicionarEnergia(-50.0, 1.0);
    bancada.agendador->adicionarEnergia(100.0, -1.0);
    TEST_ASSERT_TRUE(antes == bancada.agendador->energiaWh());
}

void test_sem_envio_antes_do_periodo_e_um_so_no_vencimento() {
    Bancada bancada;
    bancada.armazenamento.estado.ultimoEnvioEmEpoch = epochBase;
    bancada.reiniciar(0);
    for (uint64_t passo = 1; passo < passosPorDia; ++passo) bancada.ciclo(passo, false);
    TEST_ASSERT_EQUAL_UINT64(0, bancada.enviador.tentativas.size());

    bancada.ciclo(passosPorDia, false);
    TEST_ASSERT_EQUAL_UINT64(1, bancada.enviador.aceitos.size());
    TEST_ASSERT_EQUAL_UINT64(epochBase + 86400, bancada.armazenamento.estado.ultimoEnvioEmEpoch);
}

void test_intervalo_de_envio_configuravel_para_demonstracao() {
    Bancada bancada({ 300000, 30, 10000, 300000 });
    for (uint64_t passo = 0; passo < 60; ++passo) bancada.ciclo(passo, false);  // 10 minutos
    TEST_ASSERT_EQUAL_UINT64(20, bancada.enviador.aceitos.size());
    TEST_ASSERT_EQUAL_UINT64(60, bancada.medicoes);
}

void test_trinta_dias_contam_medicoes_envios_e_violacao_separados() {
    Bancada bancada;
    const uint64_t dias = 30;
    const uint64_t violacaoLiga = passosPorDia * 15 / 2;   // dia 7,5
    const uint64_t violacaoDesliga = passosPorDia * 8;       // o simulador volta ao normal
    const uint64_t violacaoDeNovo = passosPorDia * 20;    // segunda transição local
    bancada.enviador.quedaDesde = epochBase + violacaoLiga * 10;
    bancada.enviador.quedaAte = bancada.enviador.quedaDesde + 30;  // Oracle indisponível por 3 tentativas

    for (uint64_t passo = 0; passo < dias * passosPorDia; ++passo) {
        const bool violacaoLocal = (passo >= violacaoLiga && passo < violacaoDesliga) || passo >= violacaoDeNovo;
        bancada.ciclo(passo, violacaoLocal);
    }

    uint64_t programados = 0;
    for (const Payload &payload : bancada.enviador.aceitos) programados += (payload.epoch - epochBase) % 86400 == 0 ? 1 : 0;
    const uint64_t imediatos = bancada.enviador.aceitos.size() - programados;
    TEST_ASSERT_EQUAL_UINT64(259200, bancada.medicoes);
    TEST_ASSERT_EQUAL_UINT64(30, programados);
    // Duas transições locais de violação e um só envio imediato: a segunda fica absorvida pela trava.
    TEST_ASSERT_EQUAL_UINT64(1, imediatos);
    TEST_ASSERT_EQUAL_UINT64(31, bancada.enviador.aceitos.size());
    TEST_ASSERT_EQUAL_UINT64(31, bancada.enviador.preparados.size());
    TEST_ASSERT_EQUAL_UINT64(34, bancada.enviador.tentativas.size());

    // O aviso de violação é uma leitura extra, reenviada com a mesma sequência enquanto o Oracle está fora.
    const Payload &envioViolacao = bancada.enviador.preparados[8];
    TEST_ASSERT_TRUE(envioViolacao.violacao);
    TEST_ASSERT_EQUAL_UINT64(epochBase + violacaoLiga * 10, envioViolacao.epoch);
    TEST_ASSERT_EQUAL_UINT64(4, bancada.enviador.tentativasDe(envioViolacao.sequencia));
    // Toda leitura aceita depois do aviso leva a violação travada, mesmo com o simulador em normal.
    TEST_ASSERT_EQUAL_UINT64(23, contarAceitos(bancada.enviador, true));
    for (size_t indice = 0; indice < bancada.enviador.aceitos.size(); ++indice) {
        const Payload &payload = bancada.enviador.aceitos[indice];
        TEST_ASSERT_EQUAL(payload.epoch >= envioViolacao.epoch, payload.violacao);
    }
    TEST_ASSERT_TRUE(bancada.armazenamento.estado.violacaoConfirmada);
    TEST_ASSERT_FALSE(bancada.armazenamento.estado.violacaoPendente);
    TEST_ASSERT_EQUAL_INT(2, bancada.armazenamento.gravacoesViolacao);

    // Sequências crescentes, contador que não diminui e deltas que somam certo (sem perda nem contagem dupla).
    uint64_t consumido = 0;
    for (size_t indice = 1; indice < bancada.enviador.aceitos.size(); ++indice) {
        const Payload &anterior = bancada.enviador.aceitos[indice - 1];
        const Payload &atual = bancada.enviador.aceitos[indice];
        TEST_ASSERT_TRUE(atual.sequencia > anterior.sequencia);
        TEST_ASSERT_TRUE(atual.epoch > anterior.epoch);
        TEST_ASSERT_TRUE(atual.energiaWh >= anterior.energiaWh);
        consumido += atual.energiaWh - anterior.energiaWh;
    }
    const Payload &primeiro = bancada.enviador.aceitos.front();
    const Payload &ultimo = bancada.enviador.aceitos.back();
    TEST_ASSERT_EQUAL_UINT64(ultimo.energiaWh - primeiro.energiaWh, consumido);
    const double ultimoWhEsperado = potenciaAtivaSimuladaW * static_cast<double>((ultimo.epoch - epochBase) + 10) / 3600.0;
    TEST_ASSERT_UINT64_WITHIN(1, static_cast<uint64_t>(ultimoWhEsperado), ultimo.energiaWh);

    // NVS: uma gravação a cada 5 minutos (aqui os envios caem junto com elas), nunca uma por medição.
    TEST_ASSERT_EQUAL_INT(8640, bancada.armazenamento.gravacoesEnergia);
    TEST_ASSERT_EQUAL_INT(30, bancada.armazenamento.gravacoesUltimoEnvio);
}

void test_cadencia_de_gravacao_cabe_no_limite_de_apagamentos_da_flash() {
    Bancada bancada;
    bancada.armazenamento.estado.ultimoEnvioEmEpoch = epochBase;
    bancada.reiniciar(0);
    for (uint64_t passo = 1; passo <= passosPorDia; ++passo) bancada.ciclo(passo, false);
    TEST_ASSERT_EQUAL_INT(288, bancada.armazenamento.gravacoesEnergia);

    // Estimativa da Espressif: ~1 apagamento de página da NVS a cada 126 gravações; a flash NOR aguenta ~100 mil (uso 10 mil).
    const uint64_t gravacoesEmDezAnos = static_cast<uint64_t>(bancada.armazenamento.gravacoesEnergia) * 365 * 10;
    const uint64_t apagamentosEmDezAnos = gravacoesEmDezAnos / 126;
    TEST_ASSERT_TRUE(apagamentosEmDezAnos < 10000);
}

void test_reinicio_antes_da_gravacao_nunca_fica_abaixo_do_enviado() {
    Bancada bancada;
    bancada.armazenamento.estado.ultimoEnvioEmEpoch = epochBase + 150 - 86400;  // o envio cai entre duas gravações
    bancada.reiniciar(0);
    for (uint64_t passo = 1; passo <= 29; ++passo) bancada.ciclo(passo, false);  // até 290 s, antes da gravação dos 300 s
    TEST_ASSERT_EQUAL_UINT64(1, bancada.enviador.aceitos.size());
    const uint64_t enviado = bancada.enviador.aceitos.back().energiaWh;
    const double antesDeReiniciar = bancada.agendador->energiaWh();

    bancada.reiniciar(29 * passoMs);
    const double restaurado = bancada.agendador->energiaWh();
    TEST_ASSERT_TRUE(static_cast<uint64_t>(restaurado) >= enviado);
    TEST_ASSERT_TRUE(restaurado <= antesDeReiniciar);
    // Perde no máximo um intervalo de gravação na potência simulada.
    TEST_ASSERT_TRUE(antesDeReiniciar - restaurado <= potenciaAtivaSimuladaW * 300.0 / 3600.0);

    bancada.armazenamento.estado.ultimoEnvioEmEpoch = 0;
    bancada.reiniciar(29 * passoMs);
    bancada.ciclo(30, false);
    TEST_ASSERT_TRUE(bancada.enviador.aceitos.back().energiaWh >= enviado);
    TEST_ASSERT_TRUE(bancada.enviador.aceitos.back().sequencia > bancada.enviador.aceitos.front().sequencia);
}

void test_violacao_pendente_sobrevive_a_reinicios_e_respostas_ambiguas() {
    Bancada bancada;
    bancada.armazenamento.estado.ultimoEnvioEmEpoch = epochBase;
    bancada.reiniciar(0);

    // Detectada com o relógio ainda inválido: gravada antes de qualquer tentativa de rede.
    bancada.ciclo(1, true, false);
    TEST_ASSERT_TRUE(bancada.armazenamento.estado.violacaoPendente);
    TEST_ASSERT_EQUAL_UINT64(0, bancada.enviador.tentativas.size());

    // Reinício: o simulador (RAM) volta ao normal, o aviso pendente não.
    bancada.reiniciar(1 * passoMs);
    bancada.enviador.roteiro = { 504, -1003 };
    bancada.ciclo(2, false);
    TEST_ASSERT_TRUE(bancada.agendador->hasPayloadPendente());
    const uint64_t primeiraSequencia = bancada.enviador.preparados.back().sequencia;
    TEST_ASSERT_TRUE(bancada.enviador.preparados.back().violacao);
    bancada.ciclo(3, false);
    TEST_ASSERT_EQUAL_UINT64(2, bancada.enviador.tentativasDe(primeiraSequencia));
    TEST_ASSERT_TRUE(bancada.armazenamento.estado.violacaoPendente);

    // Recusa definitiva descarta o payload, mas nunca o aviso.
    bancada.enviador.roteiro = { 409 };
    bancada.ciclo(4, false);
    TEST_ASSERT_FALSE(bancada.agendador->hasPayloadPendente());
    TEST_ASSERT_TRUE(bancada.armazenamento.estado.violacaoPendente);
    TEST_ASSERT_FALSE(bancada.armazenamento.estado.violacaoConfirmada);
    for (uint64_t passo = 5; passo < 34; ++passo) bancada.ciclo(passo, false);  // espera depois da recusa: 300 s
    TEST_ASSERT_EQUAL_UINT64(3, bancada.enviador.tentativas.size());

    bancada.reiniciar(34 * passoMs);
    bancada.ciclo(34, false);
    TEST_ASSERT_EQUAL_UINT64(2, bancada.enviador.preparados.size());
    TEST_ASSERT_TRUE(bancada.enviador.preparados.back().sequencia > primeiraSequencia);
    TEST_ASSERT_TRUE(bancada.enviador.preparados.back().violacao);
    TEST_ASSERT_TRUE(bancada.armazenamento.estado.violacaoConfirmada);
    TEST_ASSERT_FALSE(bancada.armazenamento.estado.violacaoPendente);

    // Travada: os envios programados seguintes continuam com violação, mesmo com o simulador em normal.
    for (uint64_t passo = 35; passo <= passosPorDia + 1; ++passo) bancada.ciclo(passo, passo % 2 == 0);
    TEST_ASSERT_EQUAL_UINT64(2, bancada.enviador.aceitos.size());
    TEST_ASSERT_EQUAL_UINT64(3, bancada.enviador.preparados.size());
    TEST_ASSERT_TRUE(bancada.enviador.aceitos.back().violacao);
    TEST_ASSERT_EQUAL_UINT64(epochBase + 86400, bancada.enviador.aceitos.back().epoch);
}

void test_violacao_regularizada_volta_ao_normal_e_nova_deteccao_trava() {
    Bancada bancada;
    bancada.ciclo(0, true);  // o primeiro envio já leva a violação e confirma
    TEST_ASSERT_TRUE(bancada.armazenamento.estado.violacaoConfirmada);
    TEST_ASSERT_TRUE(bancada.enviador.aceitos.back().violacao);

    // A distribuidora regularizou on-chain e o sensor voltou ao normal: o próximo período sai sem violação.
    TEST_ASSERT_TRUE(bancada.agendador->limparViolacaoConfirmada());
    TEST_ASSERT_FALSE(bancada.armazenamento.estado.violacaoConfirmada);
    TEST_ASSERT_FALSE(bancada.agendador->limparViolacaoConfirmada());
    for (uint64_t passo = 1; passo <= passosPorDia; ++passo) bancada.ciclo(passo, false);
    TEST_ASSERT_EQUAL_UINT64(2, bancada.enviador.aceitos.size());
    TEST_ASSERT_FALSE(bancada.enviador.aceitos.back().violacao);

    // Violação nova: aviso imediato, travado de novo.
    bancada.ciclo(passosPorDia + 1, true);
    TEST_ASSERT_EQUAL_UINT64(3, bancada.enviador.aceitos.size());
    TEST_ASSERT_TRUE(bancada.enviador.aceitos.back().violacao);
    TEST_ASSERT_TRUE(bancada.armazenamento.estado.violacaoConfirmada);
}

void test_regularizar_mantem_aviso_nao_entregue() {
    Bancada bancada;
    bancada.ciclo(0, true, false);  // sem relógio: fica só pendente
    TEST_ASSERT_TRUE(bancada.armazenamento.estado.violacaoPendente);
    TEST_ASSERT_FALSE(bancada.agendador->limparViolacaoConfirmada());
    TEST_ASSERT_TRUE(bancada.armazenamento.estado.violacaoPendente);
}

void test_falha_transitoria_reenvia_mesmo_payload_e_recusa_espera() {
    Bancada bancada;
    bancada.enviador.roteiro = { 502, 422 };
    bancada.ciclo(0, false);
    bancada.ciclo(1, false);
    TEST_ASSERT_EQUAL_UINT64(1, bancada.enviador.preparados.size());
    TEST_ASSERT_EQUAL_UINT64(2, bancada.enviador.tentativasDe(bancada.enviador.preparados.front().sequencia));
    TEST_ASSERT_EQUAL_UINT64(0, bancada.armazenamento.estado.ultimoEnvioEmEpoch);

    for (uint64_t passo = 2; passo < 31; ++passo) bancada.ciclo(passo, false);
    TEST_ASSERT_EQUAL_UINT64(2, bancada.enviador.tentativas.size());
    bancada.ciclo(31, false);
    TEST_ASSERT_EQUAL_UINT64(2, bancada.enviador.preparados.size());
    TEST_ASSERT_EQUAL_UINT64(1, bancada.enviador.aceitos.size());
    TEST_ASSERT_EQUAL_UINT64(epochBase + 310, bancada.armazenamento.estado.ultimoEnvioEmEpoch);
}

int main() {
    UNITY_BEGIN();
    RUN_TEST(test_passou_ms_seguro_contra_estouro);
    RUN_TEST(test_periodo_vencido_usa_relogio_e_ignora_relogio_voltando);
    RUN_TEST(test_borda_da_violacao_so_e_nova_uma_vez);
    RUN_TEST(test_classificacao_do_codigo_do_oracle);
    RUN_TEST(test_sequencia_cresce_e_nunca_da_a_volta);
    RUN_TEST(test_potencia_simulada_bate_com_tensao_e_corrente);
    RUN_TEST(test_simulacao_gera_energia_acumulada_crescente);
    RUN_TEST(test_sem_envio_antes_do_periodo_e_um_so_no_vencimento);
    RUN_TEST(test_intervalo_de_envio_configuravel_para_demonstracao);
    RUN_TEST(test_trinta_dias_contam_medicoes_envios_e_violacao_separados);
    RUN_TEST(test_cadencia_de_gravacao_cabe_no_limite_de_apagamentos_da_flash);
    RUN_TEST(test_reinicio_antes_da_gravacao_nunca_fica_abaixo_do_enviado);
    RUN_TEST(test_violacao_pendente_sobrevive_a_reinicios_e_respostas_ambiguas);
    RUN_TEST(test_violacao_regularizada_volta_ao_normal_e_nova_deteccao_trava);
    RUN_TEST(test_regularizar_mantem_aviso_nao_entregue);
    RUN_TEST(test_falha_transitoria_reenvia_mesmo_payload_e_recusa_espera);
    return UNITY_END();
}

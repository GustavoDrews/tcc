// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.13;

import {Script, console} from "forge-std/Script.sol";
import {RegistroEnergia} from "../src/RegistroEnergia.sol";

// Cenário fictício, só para o Anvil: 3 clientes, 3 medidores, leituras, duas tarifas, cobranças pagas e pendentes.
contract DadosIniciaisScript is Script {
    // Contas públicas padrão do Anvil (índices 1, 2 e 3); nenhuma chave passa por aqui.
    address internal constant CLIENTE_PADRAO_A = 0x70997970C51812dc3A010C7d01b50e0d17dc79C8;
    address internal constant CLIENTE_PADRAO_B = 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC;
    address internal constant CLIENTE_PADRAO_C = 0x90F79bf6EB2c4f870365E785982E1f101E93b906;
    // 1.0.0 no formato major * 10000 + minor * 100 + patch.
    uint256 internal constant VERSAO_FIRMWARE_DEMO = 10_000;

    // ~R$ 0,98/kWh com ETH a ~R$ 12.100 (out/2026); o contrato só conhece wei/Wh. 86e9 é o reajuste (~R$ 1,04/kWh).
    uint256 internal constant TARIFA_1_WEI_POR_WH = 81_000_000_000;
    uint256 internal constant TARIFA_2_WEI_POR_WH = 86_000_000_000;

    address internal clienteA;
    address internal clienteB;
    address internal clienteC;
    // Relayer da API; zero = não autoriza ninguém.
    address internal relayer;

    function run() external {
        RegistroEnergia registro = RegistroEnergia(vm.envAddress("ENDERECO_REGISTRO_ENERGIA"));
        clienteA = vm.envOr("ENDERECO_CLIENTE_DEMO_A", CLIENTE_PADRAO_A);
        clienteB = vm.envOr("ENDERECO_CLIENTE_DEMO_B", CLIENTE_PADRAO_B);
        clienteC = vm.envOr("ENDERECO_CLIENTE_DEMO_C", CLIENTE_PADRAO_C);

        relayer = vm.envOr("ENDERECO_RELAYER", address(0));

        vm.startBroadcast(registro.owner());
        _popular(registro);
        _autorizarRelayer(registro, relayer);
        vm.stopBroadcast();

        _imprimir(registro);
    }

    function _popular(RegistroEnergia registro) internal {
        if (clienteA == address(0)) {
            clienteA = CLIENTE_PADRAO_A;
            clienteB = CLIENTE_PADRAO_B;
            clienteC = CLIENTE_PADRAO_C;
        }
        address admin = registro.owner();
        registro.autorizarOracle(admin);
        uint256 m1 = registro.registrarMedidor(bytes32("DEMO-001"), bytes32("demo-identity-001"), VERSAO_FIRMWARE_DEMO);
        uint256 m2 = registro.registrarMedidor(bytes32("DEMO-002"), bytes32("demo-identity-002"), VERSAO_FIRMWARE_DEMO);
        uint256 m3 = registro.registrarMedidor(bytes32("DEMO-003"), bytes32("demo-identity-003"), VERSAO_FIRMWARE_DEMO);
        uint256[3] memory ids = [m1, m2, m3];
        address[3] memory clientes = [clienteA, clienteB, clienteC];
        for (uint256 i = 0; i < 3; i++) {
            registro.setClienteMedidor(ids[i], clientes[i]);
        }

        // Leituras mensais em Wh (residência de 130 a 220 kWh/mês). Índices 0 a 3 são o histórico (T - 180d a
        // T - 90d), já cobrado e pago; do 4 em diante, os períodos recentes.
        uint256 t = block.timestamp;
        uint256[4][3] memory historico = [
            [uint256(1_200_000), 1_365_000, 1_540_000, 1_702_000],
            [uint256(4_620_000), 4_835_000, 5_048_000, 5_259_000],
            [uint256(1_680_000), 1_812_000, 1_951_000, 2_078_000]
        ];
        for (uint256 i = 0; i < 3; i++) {
            for (uint256 j = 0; j < 4; j++) {
                _registrar(registro, ids[i], t - (6 - j) * 30 days, historico[i][j], 400000, 1818, 910, j + 1);
            }
        }

        // Medidor 1: 1702 -> 1880 -> 2038 -> 2222 kWh (T - 60d, T - 30d, T - 1d)
        _registrar(registro, m1, t - 60 days, 1_880_000, 450000, 2045, 920, 5);
        _registrar(registro, m1, t - 30 days, 2_038_000, 520000, 2364, 935, 6);
        _registrar(registro, m1, t - 1 days, 2_222_000, 610000, 2773, 940, 7);
        // Medidor 2: 5259 -> 5470 -> 5688 kWh
        _registrar(registro, m2, t - 60 days, 5_470_000, 380000, 1727, 905, 5);
        _registrar(registro, m2, t - 30 days, 5_688_000, 410000, 1864, 912, 6);
        // Medidor 3: 2078 -> 2215 -> 2356 kWh; o último período fica para a cobrança em lote.
        _registrar(registro, m3, t - 60 days, 2_215_000, 300000, 1364, 900, 5);
        _registrar(registro, m3, t - 30 days, 2_356_000, 330000, 1500, 910, 6);

        // Cobranças 1 a 12: 4 meses por medidor na tarifa 1, pagas pelo cliente. Criação, pagamento e vencimento
        // usam o relógio atual do Anvil; só o período é histórico.
        uint256 vencimento = block.timestamp + 7 days;
        registro.setTarifa(TARIFA_1_WEI_POR_WH);
        uint256[12] memory cobrancasPagas;
        for (uint256 i = 0; i < 3; i++) {
            for (uint256 j = 0; j < 4; j++) {
                cobrancasPagas[i * 4 + j] = registro.criarCobranca(ids[i], j, j + 1, vencimento);
            }
        }
        vm.stopBroadcast();
        for (uint256 k = 0; k < 12; k++) {
            uint256 idCobranca = cobrancasPagas[k];
            vm.startBroadcast(clientes[k / 4]);
            registro.pagarCobranca{value: registro.getCobranca(idCobranca).valorWei}(idCobranca);
            vm.stopBroadcast();
        }
        vm.startBroadcast(admin);

        // Cobranças 13 a 15, pendentes, sobre as leituras recentes.
        registro.criarCobranca(m1, 4, 5, vencimento); // 13: 158 kWh x tarifa 1 = 0,012798 ETH
        registro.setTarifa(TARIFA_2_WEI_POR_WH);
        registro.criarCobranca(m1, 5, 6, vencimento); // 14: 184 kWh x tarifa 2 = 0,015824 ETH
        registro.criarCobranca(m2, 4, 5, vencimento); // 15: 218 kWh x tarifa 2 = 0,018748 ETH
    }

    // Sem ENDERECO_RELAYER (fora do ambiente local) o script não concede nada.
    function _autorizarRelayer(RegistroEnergia registro, address conta) internal {
        if (conta == address(0)) return;
        registro.autorizarOperador(conta);
    }

    function _registrar(
        RegistroEnergia registro,
        uint256 idMedidor,
        uint256 timestamp,
        uint256 energiaWh,
        uint256 potenciaAtivaMw,
        uint256 correnteMa,
        uint16 fatorPotencia,
        uint256 sequencia
    ) private {
        bytes32 hashDados = registro.calcularHashDados(
            idMedidor, timestamp, 220000, correnteMa, potenciaAtivaMw, energiaWh, fatorPotencia, sequencia, false
        );
        registro.registrarLeitura(
            idMedidor,
            timestamp,
            220000,
            correnteMa,
            potenciaAtivaMw,
            energiaWh,
            fatorPotencia,
            sequencia,
            false,
            hashDados
        );
    }

    function _imprimir(RegistroEnergia registro) private view {
        console.log("====================================");
        console.log(unicode"TCC DEMONSTRAÇÃO LOCAL");
        console.log("====================================");
        console.log("Rede: Anvil | Chain ID:", block.chainid);
        console.log("RegistroEnergia:", address(registro));
        console.log("Distribuidora (owner):", registro.owner());
        if (relayer != address(0)) console.log("Relayer (operador):", relayer);
        console.log("Cliente A:", clienteA);
        console.log("Cliente B:", clienteB);
        console.log("Cliente C:", clienteC);
        console.log("Medidores: 1 (cliente A, 7 leituras), 2 (cliente B, 6 leituras), 3 (cliente C, 6 leituras)");
        console.log("Tarifas (wei/Wh): 81e9 (~R$ 0,98/kWh), depois 86e9 (~R$ 1,04/kWh) com ETH a ~R$ 12.100");
        console.log(
            unicode"Cobranças 1-4 (medidor 1, A), 5-8 (medidor 2, B), 9-12 (medidor 3, C): histórico mensal, PAGAS"
        );
        console.log(unicode"Cobrança 13: medidor 1, 158 kWh x 81e9 = 0.012798 ETH, PENDENTE, cliente A");
        console.log(unicode"Cobrança 14: medidor 1, 184 kWh x 86e9 = 0.015824 ETH, PENDENTE, cliente A");
        console.log(unicode"Cobrança 15: medidor 2, 218 kWh x 86e9 = 0.018748 ETH, PENDENTE, cliente B");
        console.log(unicode"Medidor 3: 141 kWh (2215 -> 2356 kWh), sem cobrança (use a cobrança em lote)");
        console.log("====================================");
    }
}

// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.13;

import {Script, console} from "forge-std/Script.sol";
import {EnergyRegistry} from "../src/EnergyRegistry.sol";

// Cenário fictício exclusivo para Anvil: 3 clientes, 3 medidores, leituras, tarifas, cobranças pagas e pendentes.
contract SeedScript is Script {
    // Contas públicas padrão do Anvil (índices 1, 2 e 3); nenhuma chave é usada ou armazenada.
    address internal constant DEFAULT_CLIENT_A = 0x70997970C51812dc3A010C7d01b50e0d17dc79C8;
    address internal constant DEFAULT_CLIENT_B = 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC;
    address internal constant DEFAULT_CLIENT_C = 0x90F79bf6EB2c4f870365E785982E1f101E93b906;
    uint256 internal constant SEED_FIRMWARE_VERSION = 10_000;

    // Referência de demonstração: ~R$ 0,98/kWh com ETH a ~R$ 12.100 (out/2026). O contrato só conhece wei/Wh;
    // o equivalente em R$ varia com a cotação. 81e9 wei/Wh ≈ R$ 0,98/kWh; 86e9 wei/Wh ≈ R$ 1,04/kWh (reajuste).
    uint256 internal constant TARIFF_1_WEI_PER_WH = 81_000_000_000;
    uint256 internal constant TARIFF_2_WEI_PER_WH = 86_000_000_000;

    address internal clientA;
    address internal clientB;
    address internal clientC;

    function run() external {
        EnergyRegistry registry = EnergyRegistry(vm.envAddress("ENERGY_REGISTRY_ADDRESS"));
        clientA = vm.envOr("DEMO_CLIENT_A_ADDRESS", DEFAULT_CLIENT_A);
        clientB = vm.envOr("DEMO_CLIENT_B_ADDRESS", DEFAULT_CLIENT_B);
        clientC = vm.envOr("DEMO_CLIENT_C_ADDRESS", DEFAULT_CLIENT_C);

        vm.startBroadcast(registry.owner());
        _populate(registry);
        vm.stopBroadcast();

        _print(registry);
    }

    function _populate(EnergyRegistry registry) internal {
        if (clientA == address(0)) {
            clientA = DEFAULT_CLIENT_A;
            clientB = DEFAULT_CLIENT_B;
            clientC = DEFAULT_CLIENT_C;
        }
        address admin = registry.owner();
        registry.authorizeOracle(admin);
        // Versão 10000 = 1.0.0 (major * 10000 + minor * 100 + patch), o FIRMWARE_VERSION padrão do ESP32:
        // o dispositivo recém-gravado já está na versão alvo e não tenta baixar o firmware de demonstração.
        registry.registerFirmware(
            SEED_FIRMWARE_VERSION,
            bytes32("demo-firmware"),
            1,
            "Versao inicial: medicao, assinatura das leituras e envio diario."
        );
        registry.authorizeFirmware(SEED_FIRMWARE_VERSION);

        uint256 m1 = registry.registerMeter(bytes32("DEMO-001"), bytes32("demo-identity-001"));
        uint256 m2 = registry.registerMeter(bytes32("DEMO-002"), bytes32("demo-identity-002"));
        uint256 m3 = registry.registerMeter(bytes32("DEMO-003"), bytes32("demo-identity-003"));
        uint256[3] memory ids = [m1, m2, m3];
        address[3] memory clients = [clientA, clientB, clientC];
        for (uint256 i = 0; i < 3; i++) {
            registry.setMeterFirmware(ids[i], SEED_FIRMWARE_VERSION);
            registry.setMeterCustomer(ids[i], clients[i]);
        }

        // Leituras mensais (contador cumulativo em Wh; consumo residencial de ~130–220 kWh/mês).
        // Índices 0..3: histórico (T - 180d ... T - 90d), faturado e pago. Índices 4..: períodos recentes.
        uint256 t = block.timestamp;
        uint256[4][3] memory history = [
            [uint256(1_200_000), 1_365_000, 1_540_000, 1_702_000],
            [uint256(4_620_000), 4_835_000, 5_048_000, 5_259_000],
            [uint256(1_680_000), 1_812_000, 1_951_000, 2_078_000]
        ];
        for (uint256 i = 0; i < 3; i++) {
            for (uint256 j = 0; j < 4; j++) {
                _record(registry, ids[i], t - (6 - j) * 30 days, history[i][j], 400000, 1818, 910, j + 1);
            }
        }

        // Medidor 1: 1702 -> 1880 -> 2038 -> 2222 kWh (T - 60d, T - 30d, T - 1d)
        _record(registry, m1, t - 60 days, 1_880_000, 450000, 2045, 920, 5);
        _record(registry, m1, t - 30 days, 2_038_000, 520000, 2364, 935, 6);
        _record(registry, m1, t - 1 days, 2_222_000, 610000, 2773, 940, 7);
        // Medidor 2: 5259 -> 5470 -> 5688 kWh
        _record(registry, m2, t - 60 days, 5_470_000, 380000, 1727, 905, 5);
        _record(registry, m2, t - 30 days, 5_688_000, 410000, 1864, 912, 6);
        // Medidor 3: 2078 -> 2215 -> 2356 kWh (último período fica para a cobrança em lote)
        _record(registry, m3, t - 60 days, 2_215_000, 300000, 1364, 900, 5);
        _record(registry, m3, t - 30 days, 2_356_000, 330000, 1500, 910, 6);

        // Faturas históricas (ids 1..12): 4 períodos mensais por medidor na tarifa 1, pagas pelo cliente.
        // createdAt/paidAt/dueDate usam o relógio atual do Anvil; só o período (periodStart/End) é histórico.
        uint256 dueDate = block.timestamp + 7 days;
        registry.setTariff(TARIFF_1_WEI_PER_WH);
        uint256[12] memory paidBills;
        for (uint256 i = 0; i < 3; i++) {
            for (uint256 j = 0; j < 4; j++) {
                paidBills[i * 4 + j] = registry.createBill(ids[i], j, j + 1, dueDate);
            }
        }
        vm.stopBroadcast();
        for (uint256 k = 0; k < 12; k++) {
            uint256 billId = paidBills[k];
            vm.startBroadcast(clients[k / 4]);
            registry.payBill{value: registry.getBill(billId).amountWei}(billId);
            vm.stopBroadcast();
        }
        vm.startBroadcast(admin);

        // Faturas pendentes (ids 13..15) sobre as leituras recentes.
        registry.createBill(m1, 4, 5, dueDate); // Bill 13: 158 kWh x tarifa 1 = 0,012798 ETH
        registry.setTariff(TARIFF_2_WEI_PER_WH);
        registry.createBill(m1, 5, 6, dueDate); // Bill 14: 184 kWh x tarifa 2 = 0,015824 ETH
        registry.createBill(m2, 4, 5, dueDate); // Bill 15: 218 kWh x tarifa 2 = 0,018748 ETH

        // Atualizações aguardando decisão dos clientes (hashes fictícios: nenhum dispositivo real baixa estas versões).
        // 1.1.0 comum para o cliente A (exige aprovação); 1.2.0 de segurança para o cliente B (aplicável após 7 dias).
        registry.registerFirmware(
            10100, bytes32("demo-firmware-1.1.0"), 1, "Leituras mais estaveis em quedas de Wi-Fi."
        );
        registry.authorizeFirmware(10100);
        registry.registerFirmware(
            10200, bytes32("demo-firmware-1.2.0"), 2, "Correcao de seguranca na conexao com o Oracle."
        );
        registry.authorizeFirmware(10200);
        registry.proposeMeterFirmware(m1, 10100);
        registry.proposeMeterFirmware(m2, 10200);
        registry.proposeMeterReportInterval(m1, 12 hours);

        // Código em execução (relatos simulados, feitos depois das leituras): o medidor 1 informa o código publicado
        // da 1.0.0; o 3 informa uma build não publicada e passa a ter leituras recusadas; o 2 não informa.
        // keccak256 em vez de bytes32("..."): abreviado na tela, um texto curto com zeros pareceria o código publicado.
        registry.reportRunningFirmware(m1, SEED_FIRMWARE_VERSION, bytes32("demo-firmware"));
        registry.reportRunningFirmware(m3, SEED_FIRMWARE_VERSION, keccak256("demo-build-nao-publicada"));
    }

    function _record(
        EnergyRegistry registry,
        uint256 meterId,
        uint256 timestamp,
        uint256 energyWh,
        uint256 activePowerMw,
        uint256 currentMa,
        uint16 powerFactor,
        uint256 sequence
    ) private {
        bytes32 dataHash = registry.computeDataHash(
            meterId, timestamp, 220000, currentMa, activePowerMw, energyWh, powerFactor, sequence, false
        );
        registry.recordReading(
            meterId, timestamp, 220000, currentMa, activePowerMw, energyWh, powerFactor, sequence, false, dataHash
        );
    }

    function _print(EnergyRegistry registry) private view {
        console.log("====================================");
        console.log("TCC LOCAL DEMO");
        console.log("====================================");
        console.log("Network: Anvil | Chain ID:", block.chainid);
        console.log("EnergyRegistry:", address(registry));
        console.log("Distributor (owner):", registry.owner());
        console.log("Client A:", clientA);
        console.log("Client B:", clientB);
        console.log("Client C:", clientC);
        console.log("Meters: 1 (Client A, 7 readings), 2 (Client B, 6 readings), 3 (Client C, 6 readings)");
        console.log("Tariffs (wei/Wh): 81e9 (~R$ 0,98/kWh), then 86e9 (~R$ 1,04/kWh) at ETH ~R$ 12.100");
        console.log("Bills 1-4 (meter 1, A), 5-8 (meter 2, B), 9-12 (meter 3, C): monthly history, PAID");
        console.log("Bill 13: meter 1, 158 kWh x 81e9 = 0.012798 ETH, PENDING, customer A");
        console.log("Bill 14: meter 1, 184 kWh x 86e9 = 0.015824 ETH, PENDING, customer A");
        console.log("Bill 15: meter 2, 218 kWh x 86e9 = 0.018748 ETH, PENDING, customer B");
        console.log("Meter 3: 141 kWh (2215 -> 2356 kWh), no bill created (use batch billing)");
        console.log("====================================");
    }
}

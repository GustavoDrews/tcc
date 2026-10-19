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

    uint256 internal constant TARIFF_1_WEI_PER_WH = 100;
    uint256 internal constant TARIFF_2_WEI_PER_WH = 150;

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
        registry.registerFirmware(1, bytes32("demo-firmware"), 1);
        registry.authorizeFirmware(1);

        uint256 m1 = registry.registerMeter(bytes32("DEMO-001"), bytes32("demo-identity-001"));
        uint256 m2 = registry.registerMeter(bytes32("DEMO-002"), bytes32("demo-identity-002"));
        uint256 m3 = registry.registerMeter(bytes32("DEMO-003"), bytes32("demo-identity-003"));
        uint256[3] memory ids = [m1, m2, m3];
        address[3] memory clients = [clientA, clientB, clientC];
        for (uint256 i = 0; i < 3; i++) {
            registry.setMeterFirmware(ids[i], 1);
            registry.setMeterCustomer(ids[i], clients[i]);
        }

        // Histórico: 4 leituras mensais por medidor (t0 - 120d ... t0 - 30d), antes das leituras recentes.
        uint256 t0 = block.timestamp - 4 days;
        uint256[4][3] memory history = [
            [uint256(6500), 7350, 8280, 9120],
            [uint256(46200), 47150, 48080, 49040],
            [uint256(16800), 17620, 18450, 19210]
        ];
        for (uint256 i = 0; i < 3; i++) {
            for (uint256 j = 0; j < 4; j++) {
                _record(registry, ids[i], t0 - (4 - j) * 30 days, history[i][j], 400000, 1818, 910, j + 1);
            }
        }

        // Leituras recentes, 1 dia entre si, terminando antes do bloco atual.
        // Medidor 1: 10000 -> 10130 -> 10400 Wh
        _record(registry, m1, t0, 10000, 450000, 2045, 920, 5);
        _record(registry, m1, t0 + 1 days, 10130, 520000, 2364, 935, 6);
        _record(registry, m1, t0 + 2 days, 10400, 610000, 2773, 940, 7);
        // Medidor 2: 50000 -> 50180 Wh
        _record(registry, m2, t0, 50000, 380000, 1727, 905, 5);
        _record(registry, m2, t0 + 1 days, 50180, 410000, 1864, 912, 6);
        // Medidor 3: 20000 -> 20250 Wh
        _record(registry, m3, t0, 20000, 300000, 1364, 900, 5);
        _record(registry, m3, t0 + 1 days, 20250, 330000, 1500, 910, 6);

        // Faturas históricas (ids 1..12): 4 períodos mensais por medidor a 100 wei/Wh, pagas pelo cliente.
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
        registry.createBill(m1, 4, 5, dueDate); // Bill 13: 130 Wh x 100 = 13000 wei
        registry.setTariff(TARIFF_2_WEI_PER_WH);
        registry.createBill(m1, 5, 6, dueDate); // Bill 14: 270 Wh x 150 = 40500 wei
        registry.createBill(m2, 4, 5, dueDate); // Bill 15: 180 Wh x 150 = 27000 wei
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
        console.log("Tariffs (wei/Wh): 100, then 150");
        console.log("Bills 1-4 (meter 1, A), 5-8 (meter 2, B), 9-12 (meter 3, C): monthly history, PAID");
        console.log("Bill 13: meter 1, 130 Wh x 100 = 13000 wei, PENDING, customer A");
        console.log("Bill 14: meter 1, 270 Wh x 150 = 40500 wei, PENDING, customer A");
        console.log("Bill 15: meter 2, 180 Wh x 150 = 27000 wei, PENDING, customer B");
        console.log("Meter 3: 250 Wh (20000 -> 20250), no bill created");
        console.log("====================================");
    }
}

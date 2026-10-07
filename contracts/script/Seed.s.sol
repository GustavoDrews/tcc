// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.13;

import {Script, console} from "forge-std/Script.sol";
import {EnergyRegistry} from "../src/EnergyRegistry.sol";

// Cenário fictício exclusivo para Anvil: 3 clientes, 3 medidores, leituras, tarifas e cobranças.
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

        // Timestamps de 1 dia entre leituras, terminando antes do bloco atual.
        uint256 t0 = block.timestamp > 4 days ? block.timestamp - 4 days : 1;

        // Medidor 1: 10000 -> 10130 -> 10400 Wh
        _record(registry, m1, t0, 10000, 450000, 2045, 920, 1);
        _record(registry, m1, t0 + 1 days, 10130, 520000, 2364, 935, 2);
        _record(registry, m1, t0 + 2 days, 10400, 610000, 2773, 940, 3);
        // Medidor 2: 50000 -> 50180 Wh
        _record(registry, m2, t0, 50000, 380000, 1727, 905, 1);
        _record(registry, m2, t0 + 1 days, 50180, 410000, 1864, 912, 2);
        // Medidor 3: 20000 -> 20250 Wh
        _record(registry, m3, t0, 20000, 300000, 1364, 900, 1);
        _record(registry, m3, t0 + 1 days, 20250, 330000, 1500, 910, 2);

        uint256 dueDate = block.timestamp + 7 days;
        registry.setTariff(TARIFF_1_WEI_PER_WH);
        registry.createBill(m1, 0, 1, dueDate); // Bill 1: 130 Wh x 100 = 13000 wei
        registry.setTariff(TARIFF_2_WEI_PER_WH);
        registry.createBill(m1, 1, 2, dueDate); // Bill 2: 270 Wh x 150 = 40500 wei
        registry.createBill(m2, 0, 1, dueDate); // Bill 3: 180 Wh x 150 = 27000 wei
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
        console.log("Meters: 1 (Client A, 3 readings), 2 (Client B, 2 readings), 3 (Client C, 2 readings)");
        console.log("Tariffs (wei/Wh): 100, then 150");
        console.log("Bill 1: meter 1, 130 Wh x 100 = 13000 wei, PENDING, customer A");
        console.log("Bill 2: meter 1, 270 Wh x 150 = 40500 wei, PENDING, customer A");
        console.log("Bill 3: meter 2, 180 Wh x 150 = 27000 wei, PENDING, customer B");
        console.log("Meter 3: 250 Wh (20000 -> 20250), no bill created");
        console.log("====================================");
    }
}

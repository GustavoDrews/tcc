// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.13;

import {Test} from "forge-std/Test.sol";
import {EnergyRegistry} from "../src/EnergyRegistry.sol";
import {SeedScript} from "../script/Seed.s.sol";

contract DemoScenarioTest is Test, SeedScript {
    EnergyRegistry private registry;

    event BillPaid(
        uint256 indexed billId, uint256 indexed meterId, address indexed customer, uint256 amountWei, uint256 paidAt
    );

    receive() external payable {}

    function setUp() public {
        vm.warp(1_700_000_000);
        registry = new EnergyRegistry();
        // _populate alterna o broadcast entre owner e clientes (pagamento das faturas históricas).
        vm.deal(DEFAULT_CLIENT_A, 1 ether);
        vm.deal(DEFAULT_CLIENT_B, 1 ether);
        vm.deal(DEFAULT_CLIENT_C, 1 ether);
        vm.startBroadcast(address(this));
        _populate(registry);
        vm.stopBroadcast();
    }

    function _consumption(uint256 meterId, uint256 from, uint256 to) private view returns (uint256) {
        return registry.getReading(meterId, to).energyWh - registry.getReading(meterId, from).energyWh;
    }

    function test_SeedCreatesMetersCustomersAndReadings() public view {
        assertEq(registry.nextMeterId(), 4);
        address[3] memory clients = [DEFAULT_CLIENT_A, DEFAULT_CLIENT_B, DEFAULT_CLIENT_C];
        uint256[3] memory counts = [uint256(7), 6, 6];
        for (uint256 i = 0; i < 3; i++) {
            EnergyRegistry.Meter memory meter = registry.getMeter(i + 1);
            assertTrue(meter.active);
            assertEq(registry.customerForMeter(i + 1), clients[i]);
            assertEq(registry.getReadingCount(i + 1), counts[i]);
        }
    }

    function test_SeedRegistersTheInformationalFirmwareVersion() public view {
        // A versão do firmware é só informativa: vem do cadastro e não condiciona as leituras do Seed.
        for (uint256 id = 1; id <= 3; id++) {
            assertEq(registry.getMeter(id).firmwareVersion, SEED_FIRMWARE_VERSION);
        }
    }

    function test_ConsumptionComesFromOnChainReadings() public view {
        assertEq(_consumption(1, 4, 5), 158_000);
        assertEq(_consumption(1, 5, 6), 184_000);
        assertEq(_consumption(2, 4, 5), 218_000);
        assertEq(_consumption(3, 4, 5), 141_000);
    }

    function test_HistoricalBillsArePaidByTheirCustomers() public view {
        address[3] memory clients = [DEFAULT_CLIENT_A, DEFAULT_CLIENT_B, DEFAULT_CLIENT_C];
        for (uint256 id = 1; id <= 12; id++) {
            EnergyRegistry.Bill memory bill = registry.getBill(id);
            assertTrue(bill.paid);
            assertEq(bill.customer, clients[(id - 1) / 4]);
            assertEq(bill.tariffWeiPerWh, TARIFF_1_WEI_PER_WH);
            assertEq(bill.amountWei, bill.consumptionWh * TARIFF_1_WEI_PER_WH);
        }
    }

    function test_BillsFreezeTariffAndStartPending() public view {
        EnergyRegistry.Bill memory b1 = registry.getBill(13);
        EnergyRegistry.Bill memory b2 = registry.getBill(14);
        EnergyRegistry.Bill memory b3 = registry.getBill(15);
        assertEq(b1.tariffWeiPerWh, TARIFF_1_WEI_PER_WH);
        assertEq(b1.amountWei, 0.012798 ether);
        assertEq(b2.tariffWeiPerWh, TARIFF_2_WEI_PER_WH);
        assertEq(b2.amountWei, 0.015824 ether);
        assertEq(b3.consumptionWh, 218_000);
        assertEq(b3.amountWei, 0.018748 ether);
        assertEq(b1.customer, DEFAULT_CLIENT_A);
        assertEq(b3.customer, DEFAULT_CLIENT_B);
        assertFalse(b1.paid || b2.paid || b3.paid);
        assertEq(registry.nextBillId(), 16);
    }

    function test_ChangingTariffDoesNotAlterExistingBills() public {
        registry.setTariff(999);
        assertEq(registry.getBill(13).tariffWeiPerWh, TARIFF_1_WEI_PER_WH);
        assertEq(registry.getBill(13).amountWei, 0.012798 ether);
        registry.createBill(3, 4, 5, block.timestamp + 1 days);
        assertEq(registry.getBill(16).tariffWeiPerWh, 999);
        assertEq(registry.getBill(16).amountWei, 141_000 * 999);
    }

    function test_DuplicateBillReverts() public {
        vm.expectRevert(EnergyRegistry.BillAlreadyExists.selector);
        registry.createBill(1, 4, 5, block.timestamp + 1 days);
    }

    function test_SeedAuthorizesTheRelayerOnlyWhenAnAddressIsGiven() public {
        address account = address(0x4E1A7E);
        _authorizeRelayer(registry, address(0));
        assertFalse(registry.authorizedOperators(account));
        assertFalse(registry.authorizedOperators(address(0)));

        _authorizeRelayer(registry, account);
        assertTrue(registry.authorizedOperators(account));
        // O operador de desenvolvimento não ganha nada do owner: tarifa continua só dele.
        vm.prank(account);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.setTariff(1);
    }

    function test_ClientCannotAdministrate() public {
        vm.startPrank(DEFAULT_CLIENT_A);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.setTariff(1);
        vm.expectRevert(EnergyRegistry.NotOperator.selector);
        registry.createBill(3, 4, 5, block.timestamp + 1 days);
        vm.expectRevert(EnergyRegistry.NotOperator.selector);
        registry.setMeterCustomer(1, DEFAULT_CLIENT_A);
        vm.expectRevert(EnergyRegistry.NotOperator.selector);
        registry.deactivateMeter(1);
        vm.stopPrank();
    }

    function test_CustomerCanPayPendingBill() public {
        vm.deal(DEFAULT_CLIENT_A, 1 ether);
        uint256 ownerBefore = address(this).balance;
        vm.expectEmit(true, true, true, true);
        emit BillPaid(13, 1, DEFAULT_CLIENT_A, 0.012798 ether, block.timestamp);
        vm.prank(DEFAULT_CLIENT_A);
        registry.payBill{value: 0.012798 ether}(13);
        assertTrue(registry.getBill(13).paid);
        assertEq(address(this).balance, ownerBefore + 0.012798 ether);
        assertFalse(registry.getBill(14).paid);
    }
}

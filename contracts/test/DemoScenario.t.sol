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
        _populate(registry);
    }

    function _consumption(uint256 meterId, uint256 from, uint256 to) private view returns (uint256) {
        return registry.getReading(meterId, to).energyWh - registry.getReading(meterId, from).energyWh;
    }

    function test_SeedCreatesMetersCustomersAndReadings() public view {
        assertEq(registry.nextMeterId(), 4);
        address[3] memory clients = [DEFAULT_CLIENT_A, DEFAULT_CLIENT_B, DEFAULT_CLIENT_C];
        uint256[3] memory counts = [uint256(3), 2, 2];
        for (uint256 i = 0; i < 3; i++) {
            EnergyRegistry.Meter memory meter = registry.getMeter(i + 1);
            assertTrue(meter.active);
            assertEq(registry.customerForMeter(i + 1), clients[i]);
            assertEq(registry.getReadingCount(i + 1), counts[i]);
        }
    }

    function test_ConsumptionComesFromOnChainReadings() public view {
        assertEq(_consumption(1, 0, 1), 130);
        assertEq(_consumption(1, 1, 2), 270);
        assertEq(_consumption(2, 0, 1), 180);
        assertEq(_consumption(3, 0, 1), 250);
    }

    function test_BillsFreezeTariffAndStartPending() public view {
        EnergyRegistry.Bill memory b1 = registry.getBill(1);
        EnergyRegistry.Bill memory b2 = registry.getBill(2);
        EnergyRegistry.Bill memory b3 = registry.getBill(3);
        assertEq(b1.tariffWeiPerWh, 100);
        assertEq(b1.amountWei, 13000);
        assertEq(b2.tariffWeiPerWh, 150);
        assertEq(b2.amountWei, 40500);
        assertEq(b3.consumptionWh, 180);
        assertEq(b3.amountWei, 27000);
        assertEq(b1.customer, DEFAULT_CLIENT_A);
        assertEq(b3.customer, DEFAULT_CLIENT_B);
        assertFalse(b1.paid || b2.paid || b3.paid);
        assertEq(registry.nextBillId(), 4);
    }

    function test_ChangingTariffDoesNotAlterExistingBills() public {
        registry.setTariff(999);
        assertEq(registry.getBill(1).tariffWeiPerWh, 100);
        assertEq(registry.getBill(1).amountWei, 13000);
        registry.createBill(3, 0, 1, block.timestamp + 1 days);
        assertEq(registry.getBill(4).tariffWeiPerWh, 999);
        assertEq(registry.getBill(4).amountWei, 250 * 999);
    }

    function test_DuplicateBillReverts() public {
        vm.expectRevert(EnergyRegistry.BillAlreadyExists.selector);
        registry.createBill(1, 0, 1, block.timestamp + 1 days);
    }

    function test_ClientCannotAdministrate() public {
        vm.startPrank(DEFAULT_CLIENT_A);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.setTariff(1);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.createBill(3, 0, 1, block.timestamp + 1 days);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.setMeterCustomer(1, DEFAULT_CLIENT_A);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.deactivateMeter(1);
        vm.stopPrank();
    }

    function test_CustomerCanPayPendingBill() public {
        vm.deal(DEFAULT_CLIENT_A, 1 ether);
        uint256 ownerBefore = address(this).balance;
        vm.expectEmit(true, true, true, true);
        emit BillPaid(1, 1, DEFAULT_CLIENT_A, 13000, block.timestamp);
        vm.prank(DEFAULT_CLIENT_A);
        registry.payBill{value: 13000}(1);
        assertTrue(registry.getBill(1).paid);
        assertEq(address(this).balance, ownerBefore + 13000);
        assertFalse(registry.getBill(2).paid);
    }
}

// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.13;

import {Test} from "forge-std/Test.sol";
import {EnergyRegistry} from "../src/EnergyRegistry.sol";

/// @notice Papel de operador: o que ele pode fazer, o que continua só do owner e o que a revogação desfaz.
/// @dev O owner é este contrato de teste (quem implanta). `operator` representa a conta operacional da API.
contract OperatorRoleTest is Test {
    event OperatorAuthorized(address indexed operator);
    event OperatorRevoked(address indexed operator);
    event MeterRegistered(
        uint256 indexed meterId, bytes32 indexed deviceId, bytes32 deviceIdentity, uint256 firmwareVersion
    );
    event BillCancelled(
        uint256 indexed billId,
        uint256 indexed meterId,
        address indexed customer,
        uint256 amountWei,
        uint256 startReadingIndex,
        uint256 endReadingIndex,
        string reason
    );
    event BillPaid(
        uint256 indexed billId, uint256 indexed meterId, address indexed customer, uint256 amountWei, uint256 paidAt
    );
    event TamperCleared(uint256 indexed meterId, uint256 timestamp, string reason);

    EnergyRegistry private registry;
    address private operator = address(0x0F0F);
    address private oracle = address(0xBEEF);
    address private stranger = address(0xCAFE);
    address private customer = address(0xD00D);
    address private newCustomer = address(0xD00E);
    uint256 private constant TARIFF_WEI_PER_WH = 1e12;
    uint256 private constant FIRMWARE_VERSION = 10_000;

    receive() external payable {}

    function setUp() public {
        registry = new EnergyRegistry();
        registry.authorizeOracle(oracle);
        registry.authorizeOperator(operator);
        registry.setTariff(TARIFF_WEI_PER_WH);
        vm.warp(1_000_000);
    }

    // ----------------------------------------------------------------------------------------------- helpers

    function _registerAsOperator() private returns (uint256 meterId) {
        vm.prank(operator);
        meterId = registry.registerMeter(bytes32("ESP-001"), bytes32("identity-001"), FIRMWARE_VERSION);
    }

    function _record(uint256 meterId, uint256 energyWh, bool tamper) private {
        uint256 sequence = registry.getReadingCount(meterId) + 1;
        uint256 timestamp = block.timestamp + sequence;
        bytes32 dataHash =
            registry.computeDataHash(meterId, timestamp, 220000, 1000, 220000000, energyWh, 1000, sequence, tamper);
        vm.prank(oracle);
        registry.recordReading(meterId, timestamp, 220000, 1000, 220000000, energyWh, 1000, sequence, tamper, dataHash);
    }

    function _meterWithCustomerAndReadings() private returns (uint256 meterId) {
        meterId = _registerAsOperator();
        vm.prank(operator);
        registry.setMeterCustomer(meterId, customer);
        _record(meterId, 100, false);
        _record(meterId, 160, false);
        _record(meterId, 230, false);
    }

    // ------------------------------------------------------------------------- governança dos operadores

    function test_OwnerAuthorizesAndRevokesOperatorsAndEmitsEvents() public {
        address fresh = address(0x1234);
        assertFalse(registry.authorizedOperators(fresh));

        vm.expectEmit(true, false, false, false);
        emit OperatorAuthorized(fresh);
        registry.authorizeOperator(fresh);
        assertTrue(registry.authorizedOperators(fresh));

        vm.expectEmit(true, false, false, false);
        emit OperatorRevoked(fresh);
        registry.revokeOperator(fresh);
        assertFalse(registry.authorizedOperators(fresh));
    }

    function test_RevokingAnAccountThatWasNeverAnOperatorStillEmitsLikeOracles() public {
        vm.expectEmit(true, false, false, false);
        emit OperatorRevoked(stranger);
        registry.revokeOperator(stranger);
    }

    function test_AuthorizeAndRevokeRejectTheZeroAddress() public {
        vm.expectRevert(EnergyRegistry.ZeroAddress.selector);
        registry.authorizeOperator(address(0));
        vm.expectRevert(EnergyRegistry.ZeroAddress.selector);
        registry.revokeOperator(address(0));
    }

    function test_OnlyTheOwnerManagesOperators() public {
        // Nem um estranho nem o próprio operador: um operador não cria outros operadores (escalada de privilégio).
        address[2] memory callers = [stranger, operator];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.startPrank(callers[i]);
            vm.expectRevert(EnergyRegistry.NotOwner.selector);
            registry.authorizeOperator(stranger);
            vm.expectRevert(EnergyRegistry.NotOwner.selector);
            registry.revokeOperator(operator);
            vm.stopPrank();
        }
        assertFalse(registry.authorizedOperators(stranger));
        assertTrue(registry.authorizedOperators(operator));
    }

    // ------------------------------------------------------------------- o que o operador consegue fazer

    function test_OperatorRegistersAndAdministersMeters() public {
        vm.expectEmit(true, true, false, true);
        emit MeterRegistered(1, bytes32("ESP-001"), bytes32("identity-001"), FIRMWARE_VERSION);
        uint256 meterId = _registerAsOperator();

        vm.startPrank(operator);
        registry.setMeterFirmwareVersion(meterId, 10_500);
        registry.deactivateMeter(meterId);
        assertFalse(registry.getMeter(meterId).active);
        registry.activateMeter(meterId);
        registry.setMeterCustomer(meterId, customer);
        vm.stopPrank();

        EnergyRegistry.Meter memory meter = registry.getMeter(meterId);
        assertTrue(meter.active);
        assertEq(meter.firmwareVersion, 10_500);
        assertEq(registry.customerForMeter(meterId), customer);
    }

    function test_OperatorBillsAndCancelsAndPaymentsStillGoToTheOwner() public {
        uint256 meterId = _meterWithCustomerAndReadings();
        uint256 dueDate = block.timestamp + 1 days;

        vm.prank(operator);
        uint256 firstBill = registry.createBill(meterId, 0, 1, dueDate);
        vm.prank(operator);
        uint256 secondBill = registry.createBill(meterId, 1, 2, dueDate);

        vm.expectEmit(true, true, true, true);
        emit BillCancelled(secondBill, meterId, customer, 70 * TARIFF_WEI_PER_WH, 1, 2, "tarifa errada");
        vm.prank(operator);
        registry.cancelBill(secondBill, "tarifa errada");
        assertTrue(registry.getBill(secondBill).cancelled);

        uint256 amount = registry.getBill(firstBill).amountWei;
        vm.deal(customer, amount);
        uint256 ownerBefore = address(this).balance;
        uint256 operatorBefore = operator.balance;
        vm.expectEmit(true, true, true, true);
        emit BillPaid(firstBill, meterId, customer, amount, block.timestamp);
        vm.prank(customer);
        registry.payBill{value: amount}(firstBill);

        // Regressão: quem cria a cobrança não muda quem recebe. O ETH vai ao owner, nunca ao operador.
        assertEq(address(this).balance, ownerBefore + amount);
        assertEq(operator.balance, operatorBefore);
        assertEq(registry.owner(), address(this));
    }

    function test_OperatorManagesCustomerChanges() public {
        uint256 meterId = _meterWithCustomerAndReadings();

        vm.startPrank(operator);
        registry.proposeMeterCustomer(meterId, newCustomer);
        assertEq(registry.getCustomerChange(meterId).customer, newCustomer);
        registry.cancelMeterCustomerChange(meterId);
        vm.stopPrank();

        assertEq(registry.getCustomerChange(meterId).customer, address(0));
        assertEq(registry.customerForMeter(meterId), customer);
    }

    function test_OperatorClearsTamperWithAReasonOnTheEvent() public {
        uint256 meterId = _registerAsOperator();
        _record(meterId, 100, true);
        assertTrue(registry.getMeter(meterId).tamperDetected);

        vm.expectEmit(true, false, false, true);
        emit TamperCleared(meterId, block.timestamp, "OS 123");
        vm.prank(operator);
        registry.clearTamper(meterId, "OS 123");
        assertFalse(registry.getMeter(meterId).tamperDetected);
    }

    function test_PauseStillBlocksOnlyFieldDataSoOperatorsKeepWorking() public {
        registry.pause();
        uint256 meterId = _registerAsOperator();
        vm.prank(operator);
        registry.setMeterCustomer(meterId, customer);
        assertEq(registry.customerForMeter(meterId), customer);
    }

    // ----------------------------------------------------------------- o que continua só do owner

    function test_OperatorCannotUseOwnerOnlyFunctions() public {
        uint256 meterId = _registerAsOperator();
        vm.startPrank(operator);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.pause();
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.unpause();
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.authorizeOracle(operator);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.revokeOracle(oracle);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.setDeviceIdentity(meterId, bytes32("outra"));
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.setTariff(1);
        vm.stopPrank();

        assertFalse(registry.paused());
        assertFalse(registry.authorizedOracles(operator));
        assertTrue(registry.authorizedOracles(oracle));
        assertEq(registry.tariffWeiPerWh(), TARIFF_WEI_PER_WH);
        assertEq(registry.getMeter(meterId).deviceIdentity, bytes32("identity-001"));
    }

    function test_OperatorCannotActAsOracle() public {
        uint256 meterId = _registerAsOperator();
        vm.startPrank(operator);
        vm.expectRevert(EnergyRegistry.OracleNotAuthorized.selector);
        registry.provisionDevice(meterId, bytes32("public-key"));
        vm.expectRevert(EnergyRegistry.OracleNotAuthorized.selector);
        registry.recordReading(meterId, block.timestamp, 220000, 1000, 220000000, 10, 1000, 1, false, bytes32(0));
        vm.stopPrank();
    }

    function test_OracleIsNotAnOperatorEither() public {
        vm.prank(oracle);
        vm.expectRevert(EnergyRegistry.NotOperator.selector);
        registry.registerMeter(bytes32("ESP-009"), bytes32("identity-009"), FIRMWARE_VERSION);
    }

    function test_OwnerIsAnImplicitOperator() public {
        assertFalse(registry.authorizedOperators(address(this)));
        uint256 meterId = registry.registerMeter(bytes32("ESP-001"), bytes32("identity-001"), FIRMWARE_VERSION);
        registry.setMeterCustomer(meterId, customer);
        assertEq(registry.customerForMeter(meterId), customer);
    }

    // ------------------------------------------------------------------------ estranhos e revogação

    function test_StrangersAreRejectedByEveryDelegatedFunction() public {
        uint256 meterId = _meterWithCustomerAndReadings();
        vm.prank(operator);
        uint256 billId = registry.createBill(meterId, 0, 1, block.timestamp + 1 days);
        vm.prank(operator);
        registry.proposeMeterCustomer(meterId, newCustomer);

        bytes[10] memory calls = [
            abi.encodeCall(registry.registerMeter, (bytes32("ESP-002"), bytes32("identity-002"), FIRMWARE_VERSION)),
            abi.encodeCall(registry.activateMeter, (meterId)),
            abi.encodeCall(registry.deactivateMeter, (meterId)),
            abi.encodeCall(registry.clearTamper, (meterId, "motivo")),
            abi.encodeCall(registry.setMeterFirmwareVersion, (meterId, 1)),
            abi.encodeCall(registry.setMeterCustomer, (meterId, customer)),
            abi.encodeCall(registry.proposeMeterCustomer, (meterId, stranger)),
            abi.encodeCall(registry.cancelMeterCustomerChange, (meterId)),
            abi.encodeCall(registry.createBill, (meterId, 1, 2, block.timestamp + 1 days)),
            abi.encodeCall(registry.cancelBill, (billId, "motivo"))
        ];
        // Nem o cliente, nem o Oracle, nem qualquer outra conta.
        address[3] memory callers = [stranger, customer, oracle];
        for (uint256 c = 0; c < callers.length; c++) {
            for (uint256 i = 0; i < calls.length; i++) {
                vm.prank(callers[c]);
                (bool ok, bytes memory data) = address(registry).call(calls[i]);
                assertFalse(ok);
                assertEq(bytes4(data), EnergyRegistry.NotOperator.selector);
            }
        }
    }

    function test_RevokedOperatorLosesAccessOnTheNextCall() public {
        uint256 meterId = _registerAsOperator();
        registry.revokeOperator(operator);

        vm.startPrank(operator);
        vm.expectRevert(EnergyRegistry.NotOperator.selector);
        registry.deactivateMeter(meterId);
        vm.expectRevert(EnergyRegistry.NotOperator.selector);
        registry.registerMeter(bytes32("ESP-002"), bytes32("identity-002"), FIRMWARE_VERSION);
        vm.stopPrank();

        // O que já foi registrado fica: revogar não apaga história.
        assertEq(registry.getMeter(meterId).deviceId, bytes32("ESP-001"));
        assertTrue(registry.getMeter(meterId).active);
    }

    function test_RevokedOperatorCanBeAuthorizedAgain() public {
        registry.revokeOperator(operator);
        registry.authorizeOperator(operator);
        assertTrue(registry.authorizedOperators(operator));
        _registerAsOperator();
    }

    // ------------------------------------------------------------------------------------------------- gás

    /// @dev Mede o custo do novo modificador: a mesma chamada pelo owner (compara com o `immutable`, sem ler
    ///      armazenamento) e por um operador (uma leitura de `authorizedOperators`). `vm.cool` zera o aquecimento
    ///      para as duas medições partirem do mesmo estado frio.
    function test_OperatorCheckCostsAboutOneColdStorageRead() public {
        uint256 meterId = _registerAsOperator();

        vm.cool(address(registry));
        uint256 before = gasleft();
        registry.activateMeter(meterId);
        uint256 ownerGas = before - gasleft();

        vm.cool(address(registry));
        vm.prank(operator);
        before = gasleft();
        registry.activateMeter(meterId);
        uint256 operatorGas = before - gasleft();

        emit log_named_uint("gas de activateMeter pelo owner", ownerGas);
        emit log_named_uint("gas de activateMeter por operador", operatorGas);
        emit log_named_uint("custo extra do operador", operatorGas - ownerGas);
        assertGe(operatorGas, ownerGas);
        // Uma leitura a frio de armazenamento custa 2.100 de gás; qualquer coisa perto disso é o esperado.
        assertLt(operatorGas - ownerGas, 3_000);
    }

    // ------------------------------------------------------------------------------------------- fuzz

    function testFuzz_OnlyTheOwnerAndAuthorizedOperatorsPass(address caller) public {
        uint256 meterId = registry.registerMeter(bytes32("ESP-001"), bytes32("identity-001"), FIRMWARE_VERSION);
        bool allowed = caller == address(this) || caller == operator;

        vm.prank(caller);
        (bool ok, bytes memory data) = address(registry).call(abi.encodeCall(registry.deactivateMeter, (meterId)));
        assertEq(ok, allowed);
        if (!allowed) assertEq(bytes4(data), EnergyRegistry.NotOperator.selector);
    }

    function testFuzz_AnAuthorizedThenRevokedAccountIsAlwaysRejected(address account) public {
        vm.assume(account != address(0) && account != address(this));
        uint256 meterId = registry.registerMeter(bytes32("ESP-001"), bytes32("identity-001"), FIRMWARE_VERSION);
        registry.authorizeOperator(account);
        vm.prank(account);
        registry.deactivateMeter(meterId);

        registry.revokeOperator(account);
        vm.prank(account);
        vm.expectRevert(EnergyRegistry.NotOperator.selector);
        registry.activateMeter(meterId);
    }

    function testFuzz_AnOperatorNeverReachesOwnerOnlyFunctions(address account, uint256 tariff) public {
        vm.assume(account != address(this) && account != address(0));
        registry.authorizeOperator(account);
        vm.startPrank(account);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.setTariff(tariff);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.authorizeOperator(account);
        vm.expectRevert(EnergyRegistry.NotOwner.selector);
        registry.pause();
        vm.stopPrank();
        assertEq(registry.tariffWeiPerWh(), TARIFF_WEI_PER_WH);
    }
}

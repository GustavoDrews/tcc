// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.13;

import {Test} from "forge-std/Test.sol";
import {RegistroEnergia} from "../src/RegistroEnergia.sol";
import {DadosIniciaisScript} from "../script/DadosIniciais.s.sol";

contract CenarioDemonstracaoTest is Test, DadosIniciaisScript {
    RegistroEnergia private registro;

    event CobrancaPaga(
        uint256 indexed idCobranca, uint256 indexed idMedidor, address indexed cliente, uint256 valorWei, uint256 pagaEm
    );

    receive() external payable {}

    function setUp() public {
        vm.warp(1_700_000_000);
        registro = new RegistroEnergia();
        // _popular alterna o broadcast entre owner e clientes (pagamento das cobranças históricas).
        vm.deal(CLIENTE_PADRAO_A, 1 ether);
        vm.deal(CLIENTE_PADRAO_B, 1 ether);
        vm.deal(CLIENTE_PADRAO_C, 1 ether);
        vm.startBroadcast(address(this));
        _popular(registro);
        vm.stopBroadcast();
    }

    function _consumo(uint256 idMedidor, uint256 from, uint256 to) private view returns (uint256) {
        return registro.getLeitura(idMedidor, to).energiaWh - registro.getLeitura(idMedidor, from).energiaWh;
    }

    function test_DadosIniciaisCriamMedidoresClientesELeituras() public view {
        assertEq(registro.proximoIdMedidor(), 4);
        address[3] memory clientes = [CLIENTE_PADRAO_A, CLIENTE_PADRAO_B, CLIENTE_PADRAO_C];
        uint256[3] memory counts = [uint256(7), 6, 6];
        for (uint256 i = 0; i < 3; i++) {
            RegistroEnergia.Medidor memory medidor = registro.getMedidor(i + 1);
            assertTrue(medidor.ativo);
            assertEq(registro.clienteDoMedidor(i + 1), clientes[i]);
            assertEq(registro.getQuantidadeLeituras(i + 1), counts[i]);
        }
    }

    function test_DadosIniciaisRegistramVersaoFirmwareInformativa() public view {
        // A versão do firmware é só informativa: vem do cadastro e não condiciona as leituras.
        for (uint256 id = 1; id <= 3; id++) {
            assertEq(registro.getMedidor(id).versaoFirmware, VERSAO_FIRMWARE_DEMO);
        }
    }

    function test_ConsumoVemDasLeiturasOnChain() public view {
        assertEq(_consumo(1, 4, 5), 158_000);
        assertEq(_consumo(1, 5, 6), 184_000);
        assertEq(_consumo(2, 4, 5), 218_000);
        assertEq(_consumo(3, 4, 5), 141_000);
    }

    function test_CobrancasHistoricasPagasPelosClientes() public view {
        address[3] memory clientes = [CLIENTE_PADRAO_A, CLIENTE_PADRAO_B, CLIENTE_PADRAO_C];
        for (uint256 id = 1; id <= 12; id++) {
            RegistroEnergia.Cobranca memory cobranca = registro.getCobranca(id);
            assertTrue(cobranca.paga);
            assertEq(cobranca.cliente, clientes[(id - 1) / 4]);
            assertEq(cobranca.tarifaWeiPorWh, TARIFA_1_WEI_POR_WH);
            assertEq(cobranca.valorWei, cobranca.consumoWh * TARIFA_1_WEI_POR_WH);
        }
    }

    function test_CobrancasCongelamTarifaEComecamPendentes() public view {
        RegistroEnergia.Cobranca memory b1 = registro.getCobranca(13);
        RegistroEnergia.Cobranca memory b2 = registro.getCobranca(14);
        RegistroEnergia.Cobranca memory b3 = registro.getCobranca(15);
        assertEq(b1.tarifaWeiPorWh, TARIFA_1_WEI_POR_WH);
        assertEq(b1.valorWei, 0.012798 ether);
        assertEq(b2.tarifaWeiPorWh, TARIFA_2_WEI_POR_WH);
        assertEq(b2.valorWei, 0.015824 ether);
        assertEq(b3.consumoWh, 218_000);
        assertEq(b3.valorWei, 0.018748 ether);
        assertEq(b1.cliente, CLIENTE_PADRAO_A);
        assertEq(b3.cliente, CLIENTE_PADRAO_B);
        assertFalse(b1.paga || b2.paga || b3.paga);
        assertEq(registro.proximoIdCobranca(), 16);
    }

    function test_MudarTarifaNaoAlteraCobrancasExistentes() public {
        registro.setTarifa(999);
        assertEq(registro.getCobranca(13).tarifaWeiPorWh, TARIFA_1_WEI_POR_WH);
        assertEq(registro.getCobranca(13).valorWei, 0.012798 ether);
        registro.criarCobranca(3, 4, 5, block.timestamp + 1 days);
        assertEq(registro.getCobranca(16).tarifaWeiPorWh, 999);
        assertEq(registro.getCobranca(16).valorWei, 141_000 * 999);
    }

    function test_CobrancaDuplicadaReverte() public {
        vm.expectRevert(RegistroEnergia.CobrancaJaExiste.selector);
        registro.criarCobranca(1, 4, 5, block.timestamp + 1 days);
    }

    function test_DadosIniciaisSoAutorizamRelayerComEndereco() public {
        address conta = address(0x4E1A7E);
        _autorizarRelayer(registro, address(0));
        assertFalse(registro.operadoresAutorizados(conta));
        assertFalse(registro.operadoresAutorizados(address(0)));

        _autorizarRelayer(registro, conta);
        assertTrue(registro.operadoresAutorizados(conta));
        // O operador de desenvolvimento não ganha nada do owner: tarifa continua só dele.
        vm.prank(conta);
        vm.expectRevert(RegistroEnergia.ApenasOwner.selector);
        registro.setTarifa(1);
    }

    function test_ClienteNaoAdministra() public {
        vm.startPrank(CLIENTE_PADRAO_A);
        vm.expectRevert(RegistroEnergia.ApenasOwner.selector);
        registro.setTarifa(1);
        vm.expectRevert(RegistroEnergia.ApenasOperador.selector);
        registro.criarCobranca(3, 4, 5, block.timestamp + 1 days);
        vm.expectRevert(RegistroEnergia.ApenasOperador.selector);
        registro.setClienteMedidor(1, CLIENTE_PADRAO_A);
        vm.expectRevert(RegistroEnergia.ApenasOperador.selector);
        registro.desativarMedidor(1);
        vm.stopPrank();
    }

    function test_ClientePagaCobrancaPendente() public {
        vm.deal(CLIENTE_PADRAO_A, 1 ether);
        uint256 ownerAntes = address(this).balance;
        vm.expectEmit(true, true, true, true);
        emit CobrancaPaga(13, 1, CLIENTE_PADRAO_A, 0.012798 ether, block.timestamp);
        vm.prank(CLIENTE_PADRAO_A);
        registro.pagarCobranca{value: 0.012798 ether}(13);
        assertTrue(registro.getCobranca(13).paga);
        assertEq(address(this).balance, ownerAntes + 0.012798 ether);
        assertFalse(registro.getCobranca(14).paga);
    }
}

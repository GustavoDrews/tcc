// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.13;

import {Test} from "forge-std/Test.sol";
import {RegistroEnergia} from "../src/RegistroEnergia.sol";

/// @notice Papel de operador: o que ele pode fazer, o que continua só do owner e o que a revogação desfaz.
/// @dev O owner é este contrato de teste (quem implanta). `operador` representa a conta operacional da API.
contract PapelOperadorTest is Test {
    event OperadorAutorizado(address indexed operador);
    event OperadorRevogado(address indexed operador);
    event MedidorRegistrado(
        uint256 indexed idMedidor, bytes32 indexed idDispositivo, bytes32 identidadeDispositivo, uint256 versaoFirmware
    );
    event CobrancaCancelada(
        uint256 indexed idCobranca,
        uint256 indexed idMedidor,
        address indexed cliente,
        uint256 valorWei,
        uint256 indiceLeituraInicial,
        uint256 indiceLeituraFinal,
        string motivo
    );
    event CobrancaPaga(
        uint256 indexed idCobranca, uint256 indexed idMedidor, address indexed cliente, uint256 valorWei, uint256 pagaEm
    );
    event ViolacaoRegularizada(uint256 indexed idMedidor, uint256 timestamp, string motivo);

    RegistroEnergia private registro;
    address private operador = address(0x0F0F);
    address private oracle = address(0xBEEF);
    address private estranho = address(0xCAFE);
    address private cliente = address(0xD00D);
    address private novoCliente = address(0xD00E);
    uint256 private constant TARIFA_WEI_POR_WH = 1e12;
    uint256 private constant VERSAO_FIRMWARE = 10_000;

    receive() external payable {}

    function setUp() public {
        registro = new RegistroEnergia();
        registro.autorizarOracle(oracle);
        registro.autorizarOperador(operador);
        registro.setTarifa(TARIFA_WEI_POR_WH);
        vm.warp(1_000_000);
    }

    // ----------------------------------------------------------------------------------------------- auxiliares

    function _registrarComoOperador() private returns (uint256 idMedidor) {
        vm.prank(operador);
        idMedidor = registro.registrarMedidor(bytes32("ESP-001"), bytes32("identity-001"), VERSAO_FIRMWARE);
    }

    function _registrar(uint256 idMedidor, uint256 energiaWh, bool violacao) private {
        uint256 sequencia = registro.getQuantidadeLeituras(idMedidor) + 1;
        uint256 timestamp = block.timestamp + sequencia;
        bytes32 hashDados = registro.calcularHashDados(
            idMedidor, timestamp, 220000, 1000, 220000000, energiaWh, 1000, sequencia, violacao
        );
        vm.prank(oracle);
        registro.registrarLeitura(
            idMedidor, timestamp, 220000, 1000, 220000000, energiaWh, 1000, sequencia, violacao, hashDados
        );
    }

    function _medidorComClienteELeituras() private returns (uint256 idMedidor) {
        idMedidor = _registrarComoOperador();
        vm.prank(operador);
        registro.setClienteMedidor(idMedidor, cliente);
        _registrar(idMedidor, 100, false);
        _registrar(idMedidor, 160, false);
        _registrar(idMedidor, 230, false);
    }

    // ------------------------------------------------------------------------- governança dos operadores

    function test_OwnerAutorizaERevogaOperadoresEEmiteEventos() public {
        address novo = address(0x1234);
        assertFalse(registro.operadoresAutorizados(novo));

        vm.expectEmit(true, false, false, false);
        emit OperadorAutorizado(novo);
        registro.autorizarOperador(novo);
        assertTrue(registro.operadoresAutorizados(novo));

        vm.expectEmit(true, false, false, false);
        emit OperadorRevogado(novo);
        registro.revogarOperador(novo);
        assertFalse(registro.operadoresAutorizados(novo));
    }

    function test_RevogarContaQueNuncaFoiOperadorEmiteComoOracles() public {
        vm.expectEmit(true, false, false, false);
        emit OperadorRevogado(estranho);
        registro.revogarOperador(estranho);
    }

    function test_AutorizarERevogarRecusamEnderecoZero() public {
        vm.expectRevert(RegistroEnergia.EnderecoZero.selector);
        registro.autorizarOperador(address(0));
        vm.expectRevert(RegistroEnergia.EnderecoZero.selector);
        registro.revogarOperador(address(0));
    }

    function test_SoOOwnerGerenciaOperadores() public {
        // Nem um estranho nem o próprio operador: um operador não cria outros operadores (escalada de privilégio).
        address[2] memory chamadores = [estranho, operador];
        for (uint256 i = 0; i < chamadores.length; i++) {
            vm.startPrank(chamadores[i]);
            vm.expectRevert(RegistroEnergia.ApenasOwner.selector);
            registro.autorizarOperador(estranho);
            vm.expectRevert(RegistroEnergia.ApenasOwner.selector);
            registro.revogarOperador(operador);
            vm.stopPrank();
        }
        assertFalse(registro.operadoresAutorizados(estranho));
        assertTrue(registro.operadoresAutorizados(operador));
    }

    // ------------------------------------------------------------------- o que o operador consegue fazer

    function test_OperadorCadastraEAdministraMedidores() public {
        vm.expectEmit(true, true, false, true);
        emit MedidorRegistrado(1, bytes32("ESP-001"), bytes32("identity-001"), VERSAO_FIRMWARE);
        uint256 idMedidor = _registrarComoOperador();

        vm.startPrank(operador);
        registro.setVersaoFirmware(idMedidor, 10_500);
        registro.desativarMedidor(idMedidor);
        assertFalse(registro.getMedidor(idMedidor).ativo);
        registro.ativarMedidor(idMedidor);
        registro.setClienteMedidor(idMedidor, cliente);
        vm.stopPrank();

        RegistroEnergia.Medidor memory medidor = registro.getMedidor(idMedidor);
        assertTrue(medidor.ativo);
        assertEq(medidor.versaoFirmware, 10_500);
        assertEq(registro.clienteDoMedidor(idMedidor), cliente);
    }

    function test_OperadorCobraECancelaEPagamentosVaoParaOOwner() public {
        uint256 idMedidor = _medidorComClienteELeituras();
        uint256 vencimento = block.timestamp + 1 days;

        vm.prank(operador);
        uint256 primeiraCobranca = registro.criarCobranca(idMedidor, 0, 1, vencimento);
        vm.prank(operador);
        uint256 segundaCobranca = registro.criarCobranca(idMedidor, 1, 2, vencimento);

        vm.expectEmit(true, true, true, true);
        emit CobrancaCancelada(segundaCobranca, idMedidor, cliente, 70 * TARIFA_WEI_POR_WH, 1, 2, "tarifa errada");
        vm.prank(operador);
        registro.cancelarCobranca(segundaCobranca, "tarifa errada");
        assertTrue(registro.getCobranca(segundaCobranca).cancelada);

        uint256 valor = registro.getCobranca(primeiraCobranca).valorWei;
        vm.deal(cliente, valor);
        uint256 ownerAntes = address(this).balance;
        uint256 operadorAntes = operador.balance;
        vm.expectEmit(true, true, true, true);
        emit CobrancaPaga(primeiraCobranca, idMedidor, cliente, valor, block.timestamp);
        vm.prank(cliente);
        registro.pagarCobranca{value: valor}(primeiraCobranca);

        // Regressão: quem cria a cobrança não muda quem recebe. O ETH vai ao owner, nunca ao operador.
        assertEq(address(this).balance, ownerAntes + valor);
        assertEq(operador.balance, operadorAntes);
        assertEq(registro.owner(), address(this));
    }

    function test_OperadorGerenciaTrocasDeCliente() public {
        uint256 idMedidor = _medidorComClienteELeituras();

        vm.startPrank(operador);
        registro.proporClienteMedidor(idMedidor, novoCliente);
        assertEq(registro.getTrocaCliente(idMedidor).cliente, novoCliente);
        registro.cancelarTrocaCliente(idMedidor);
        vm.stopPrank();

        assertEq(registro.getTrocaCliente(idMedidor).cliente, address(0));
        assertEq(registro.clienteDoMedidor(idMedidor), cliente);
    }

    function test_OperadorRegularizaViolacaoComMotivoNoEvento() public {
        uint256 idMedidor = _registrarComoOperador();
        _registrar(idMedidor, 100, true);
        assertTrue(registro.getMedidor(idMedidor).violacaoDetectada);

        vm.expectEmit(true, false, false, true);
        emit ViolacaoRegularizada(idMedidor, block.timestamp, "OS 123");
        vm.prank(operador);
        registro.regularizarViolacao(idMedidor, "OS 123");
        assertFalse(registro.getMedidor(idMedidor).violacaoDetectada);
    }

    function test_PausaBloqueiaSoDadosDeCampoEOperadoresContinuam() public {
        registro.pausar();
        uint256 idMedidor = _registrarComoOperador();
        vm.prank(operador);
        registro.setClienteMedidor(idMedidor, cliente);
        assertEq(registro.clienteDoMedidor(idMedidor), cliente);
    }

    // ----------------------------------------------------------------- o que continua só do owner

    function test_OperadorNaoUsaFuncoesExclusivasDoOwner() public {
        uint256 idMedidor = _registrarComoOperador();
        vm.startPrank(operador);
        vm.expectRevert(RegistroEnergia.ApenasOwner.selector);
        registro.pausar();
        vm.expectRevert(RegistroEnergia.ApenasOwner.selector);
        registro.retomar();
        vm.expectRevert(RegistroEnergia.ApenasOwner.selector);
        registro.autorizarOracle(operador);
        vm.expectRevert(RegistroEnergia.ApenasOwner.selector);
        registro.revogarOracle(oracle);
        vm.expectRevert(RegistroEnergia.ApenasOwner.selector);
        registro.setIdentidadeDispositivo(idMedidor, bytes32("outra"));
        vm.expectRevert(RegistroEnergia.ApenasOwner.selector);
        registro.setTarifa(1);
        vm.stopPrank();

        assertFalse(registro.pausado());
        assertFalse(registro.oraclesAutorizados(operador));
        assertTrue(registro.oraclesAutorizados(oracle));
        assertEq(registro.tarifaWeiPorWh(), TARIFA_WEI_POR_WH);
        assertEq(registro.getMedidor(idMedidor).identidadeDispositivo, bytes32("identity-001"));
    }

    function test_OperadorNaoAtuaComoOracle() public {
        uint256 idMedidor = _registrarComoOperador();
        vm.startPrank(operador);
        vm.expectRevert(RegistroEnergia.OracleNaoAutorizado.selector);
        registro.provisionarDispositivo(idMedidor, bytes32("public-key"));
        vm.expectRevert(RegistroEnergia.OracleNaoAutorizado.selector);
        registro.registrarLeitura(idMedidor, block.timestamp, 220000, 1000, 220000000, 10, 1000, 1, false, bytes32(0));
        vm.stopPrank();
    }

    function test_OracleTambemNaoEOperador() public {
        vm.prank(oracle);
        vm.expectRevert(RegistroEnergia.ApenasOperador.selector);
        registro.registrarMedidor(bytes32("ESP-009"), bytes32("identity-009"), VERSAO_FIRMWARE);
    }

    function test_OwnerEOperadorImplicito() public {
        assertFalse(registro.operadoresAutorizados(address(this)));
        uint256 idMedidor = registro.registrarMedidor(bytes32("ESP-001"), bytes32("identity-001"), VERSAO_FIRMWARE);
        registro.setClienteMedidor(idMedidor, cliente);
        assertEq(registro.clienteDoMedidor(idMedidor), cliente);
    }

    // ------------------------------------------------------------------------ estranhos e revogação

    function test_EstranhosSaoRecusadosEmTodaFuncaoDelegada() public {
        uint256 idMedidor = _medidorComClienteELeituras();
        vm.prank(operador);
        uint256 idCobranca = registro.criarCobranca(idMedidor, 0, 1, block.timestamp + 1 days);
        vm.prank(operador);
        registro.proporClienteMedidor(idMedidor, novoCliente);

        bytes[10] memory calls = [
            abi.encodeCall(registro.registrarMedidor, (bytes32("ESP-002"), bytes32("identity-002"), VERSAO_FIRMWARE)),
            abi.encodeCall(registro.ativarMedidor, (idMedidor)),
            abi.encodeCall(registro.desativarMedidor, (idMedidor)),
            abi.encodeCall(registro.regularizarViolacao, (idMedidor, "motivo")),
            abi.encodeCall(registro.setVersaoFirmware, (idMedidor, 1)),
            abi.encodeCall(registro.setClienteMedidor, (idMedidor, cliente)),
            abi.encodeCall(registro.proporClienteMedidor, (idMedidor, estranho)),
            abi.encodeCall(registro.cancelarTrocaCliente, (idMedidor)),
            abi.encodeCall(registro.criarCobranca, (idMedidor, 1, 2, block.timestamp + 1 days)),
            abi.encodeCall(registro.cancelarCobranca, (idCobranca, "motivo"))
        ];
        // Nem o cliente, nem o Oracle, nem qualquer outra conta.
        address[3] memory chamadores = [estranho, cliente, oracle];
        for (uint256 c = 0; c < chamadores.length; c++) {
            for (uint256 i = 0; i < calls.length; i++) {
                vm.prank(chamadores[c]);
                (bool ok, bytes memory data) = address(registro).call(calls[i]);
                assertFalse(ok);
                assertEq(bytes4(data), RegistroEnergia.ApenasOperador.selector);
            }
        }
    }

    function test_OperadorRevogadoPerdeAcessoNaProximaChamada() public {
        uint256 idMedidor = _registrarComoOperador();
        registro.revogarOperador(operador);

        vm.startPrank(operador);
        vm.expectRevert(RegistroEnergia.ApenasOperador.selector);
        registro.desativarMedidor(idMedidor);
        vm.expectRevert(RegistroEnergia.ApenasOperador.selector);
        registro.registrarMedidor(bytes32("ESP-002"), bytes32("identity-002"), VERSAO_FIRMWARE);
        vm.stopPrank();

        // O que já foi registrado fica: revogar não apaga história.
        assertEq(registro.getMedidor(idMedidor).idDispositivo, bytes32("ESP-001"));
        assertTrue(registro.getMedidor(idMedidor).ativo);
    }

    function test_OperadorRevogadoPodeSerAutorizadoDeNovo() public {
        registro.revogarOperador(operador);
        registro.autorizarOperador(operador);
        assertTrue(registro.operadoresAutorizados(operador));
        _registrarComoOperador();
    }

    // ------------------------------------------------------------------------------------------------- gás

    /// @dev Custo do modificador: a mesma chamada pelo owner (compara com o `immutable`, sem ler
    ///      armazenamento) e por um operador (uma leitura de `operadoresAutorizados`). `vm.cool` zera o aquecimento
    ///      para as duas medições partirem do mesmo estado frio.
    function test_ChecagemDeOperadorCustaCercaDeUmaLeituraFria() public {
        uint256 idMedidor = _registrarComoOperador();

        vm.cool(address(registro));
        uint256 before = gasleft();
        registro.ativarMedidor(idMedidor);
        uint256 gasOwner = before - gasleft();

        vm.cool(address(registro));
        vm.prank(operador);
        before = gasleft();
        registro.ativarMedidor(idMedidor);
        uint256 gasOperador = before - gasleft();

        emit log_named_uint("gas de ativarMedidor pelo owner", gasOwner);
        emit log_named_uint("gas de ativarMedidor por operador", gasOperador);
        emit log_named_uint("custo extra do operador", gasOperador - gasOwner);
        assertGe(gasOperador, gasOwner);
        // Uma leitura a frio de armazenamento custa 2.100 de gás; qualquer coisa perto disso é o esperado.
        assertLt(gasOperador - gasOwner, 3_000);
    }

    // ------------------------------------------------------------------------------------------- fuzz

    function testFuzz_SoOOwnerEOperadoresAutorizadosPassam(address chamador) public {
        uint256 idMedidor = registro.registrarMedidor(bytes32("ESP-001"), bytes32("identity-001"), VERSAO_FIRMWARE);
        bool allowed = chamador == address(this) || chamador == operador;

        vm.prank(chamador);
        (bool ok, bytes memory data) = address(registro).call(abi.encodeCall(registro.desativarMedidor, (idMedidor)));
        assertEq(ok, allowed);
        if (!allowed) assertEq(bytes4(data), RegistroEnergia.ApenasOperador.selector);
    }

    function testFuzz_ContaAutorizadaDepoisRevogadaSempreERecusada(address conta) public {
        vm.assume(conta != address(0) && conta != address(this));
        uint256 idMedidor = registro.registrarMedidor(bytes32("ESP-001"), bytes32("identity-001"), VERSAO_FIRMWARE);
        registro.autorizarOperador(conta);
        vm.prank(conta);
        registro.desativarMedidor(idMedidor);

        registro.revogarOperador(conta);
        vm.prank(conta);
        vm.expectRevert(RegistroEnergia.ApenasOperador.selector);
        registro.ativarMedidor(idMedidor);
    }

    function testFuzz_OperadorNuncaAlcancaFuncoesDoOwner(address conta, uint256 tarifa) public {
        vm.assume(conta != address(this) && conta != address(0));
        registro.autorizarOperador(conta);
        vm.startPrank(conta);
        vm.expectRevert(RegistroEnergia.ApenasOwner.selector);
        registro.setTarifa(tarifa);
        vm.expectRevert(RegistroEnergia.ApenasOwner.selector);
        registro.autorizarOperador(conta);
        vm.expectRevert(RegistroEnergia.ApenasOwner.selector);
        registro.pausar();
        vm.stopPrank();
        assertEq(registro.tarifaWeiPorWh(), TARIFA_WEI_POR_WH);
    }
}

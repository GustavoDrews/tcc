// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.13;

import {Test} from "forge-std/Test.sol";
import {RegistroEnergia} from "../src/RegistroEnergia.sol";

contract RegistroEnergiaTest is Test {
    event MedidorRegistrado(
        uint256 indexed idMedidor, bytes32 indexed idDispositivo, bytes32 identidadeDispositivo, uint256 versaoFirmware
    );
    event VersaoFirmwareAtualizada(uint256 indexed idMedidor, uint256 versaoFirmware);
    event IdentidadeDispositivoAtualizada(uint256 indexed idMedidor, bytes32 identidadeDispositivo);
    event DispositivoProvisionado(uint256 indexed idMedidor, bytes32 indexed idDispositivo, bytes32 chavePublica);
    event ClienteAssociado(uint256 indexed idMedidor, address indexed cliente);
    event TarifaAtualizada(uint256 weiPorWh);
    event CobrancaCriada(
        uint256 indexed idCobranca,
        uint256 indexed idMedidor,
        address indexed cliente,
        uint256 inicioPeriodo,
        uint256 fimPeriodo,
        uint256 consumoWh,
        uint256 tarifaWeiPorWh,
        uint256 valorWei,
        uint256 vencimento
    );
    event CobrancaPaga(
        uint256 indexed idCobranca, uint256 indexed idMedidor, address indexed cliente, uint256 valorWei, uint256 pagaEm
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
    event ResumoEnergiaRegistrado(
        uint256 indexed idMedidor,
        uint256 indexed sequencia,
        uint256 energiaAnteriorWh,
        uint256 energiaWh,
        uint256 consumoWh,
        bool violacaoDetectada
    );
    event ViolacaoDetectada(uint256 indexed idMedidor, uint256 timestamp);
    event ViolacaoRegularizada(uint256 indexed idMedidor, uint256 timestamp, string motivo);

    RegistroEnergia private registro;
    address private oracle = address(0xBEEF);
    address private estranho = address(0xCAFE);
    address private cliente = address(0xD00D);
    uint256 private idMedidor;
    uint256 private constant TARIFA_WEI_POR_WH = 1e12;
    // 1.0.0 (major * 10000 + minor * 100 + patch): versão informativa do cadastro, sem efeito nas regras.
    uint256 private constant VERSAO_FIRMWARE = 10_000;

    receive() external payable {}

    function setUp() public {
        registro = new RegistroEnergia();
        registro.autorizarOracle(oracle);
        idMedidor = registro.registrarMedidor(bytes32("ESP-001"), bytes32("identity-001"), VERSAO_FIRMWARE);
        vm.warp(1_000_000);
    }

    function _registrarLeitura(uint256 energiaWh, uint256 timestamp) private {
        _registrarLeituraComViolacao(energiaWh, timestamp, false);
    }

    function _registrarLeituraComViolacao(uint256 energiaWh, uint256 timestamp, bool violacao) private {
        uint256 sequencia = registro.getQuantidadeLeituras(idMedidor) + 1;
        bytes32 hashDados = registro.calcularHashDados(
            idMedidor, timestamp, 220000, 1000, 220000000, energiaWh, 1000, sequencia, violacao
        );
        vm.prank(oracle);
        registro.registrarLeitura(
            idMedidor, timestamp, 220000, 1000, 220000000, energiaWh, 1000, sequencia, violacao, hashDados
        );
    }

    function _prepararCobranca() private returns (uint256 vencimento) {
        registro.setClienteMedidor(idMedidor, cliente);
        registro.setTarifa(TARIFA_WEI_POR_WH);
        _registrarLeitura(100, block.timestamp + 1);
        _registrarLeitura(160, block.timestamp + 2);
        vencimento = block.timestamp + 1 days;
    }

    function test_RegistrarMedidorGuardaVersaoFirmwareInformativa() public view {
        RegistroEnergia.Medidor memory medidor = registro.getMedidor(idMedidor);

        assertTrue(medidor.ativo);
        assertEq(medidor.idDispositivo, bytes32("ESP-001"));
        assertEq(medidor.chavePublica, bytes32(0));
        assertEq(medidor.versaoFirmware, VERSAO_FIRMWARE);
    }

    function test_VersaoFirmwareEInformativaENuncaBloqueiaLeituras() public {
        // Qualquer versão informada no cadastro (ou corrigida depois) aceita leituras: não há catálogo nem hash.
        uint256 idSegundoMedidor = registro.registrarMedidor(bytes32("ESP-002"), bytes32("identity-002"), 1);
        registro.setVersaoFirmware(idSegundoMedidor, type(uint256).max);

        bytes32 hash =
            registro.calcularHashDados(idSegundoMedidor, block.timestamp, 220000, 1000, 220000000, 10, 1000, 1, false);
        vm.prank(oracle);
        registro.registrarLeitura(idSegundoMedidor, block.timestamp, 220000, 1000, 220000000, 10, 1000, 1, false, hash);
        assertEq(registro.getQuantidadeLeituras(idSegundoMedidor), 1);
    }

    function test_OwnerCorrigeVersaoFirmwareMesmoComCliente() public {
        registro.setClienteMedidor(idMedidor, cliente);

        vm.expectEmit(true, false, false, true);
        emit VersaoFirmwareAtualizada(idMedidor, 10_500);
        registro.setVersaoFirmware(idMedidor, 10_500);
        assertEq(registro.getMedidor(idMedidor).versaoFirmware, 10_500);
    }

    function test_SetVersaoFirmwareRecusaChamadasInvalidas() public {
        vm.prank(estranho);
        vm.expectRevert(RegistroEnergia.ApenasOperador.selector);
        registro.setVersaoFirmware(idMedidor, 10_500);

        vm.expectRevert(RegistroEnergia.ValorZero.selector);
        registro.setVersaoFirmware(idMedidor, 0);

        vm.expectRevert(RegistroEnergia.MedidorInvalido.selector);
        registro.setVersaoFirmware(999, 10_500);
        assertEq(registro.getMedidor(idMedidor).versaoFirmware, VERSAO_FIRMWARE);
    }

    function test_PermissoesDeAdministracaoEDoOracle() public {
        vm.prank(estranho);
        vm.expectRevert(RegistroEnergia.ApenasOwner.selector);
        registro.autorizarOracle(estranho);

        vm.prank(estranho);
        vm.expectRevert(RegistroEnergia.OracleNaoAutorizado.selector);
        registro.provisionarDispositivo(idMedidor, bytes32("public-key-1"));

        vm.prank(estranho);
        vm.expectRevert(RegistroEnergia.OracleNaoAutorizado.selector);
        registro.registrarLeitura(idMedidor, block.timestamp, 220000, 1000, 220000000, 10, 1000, 1, false, bytes32(0));

        registro.revogarOracle(oracle);
        vm.prank(oracle);
        vm.expectRevert(RegistroEnergia.OracleNaoAutorizado.selector);
        registro.registrarLeitura(
            idMedidor, block.timestamp + 1, 220000, 1000, 220000000, 10, 1000, 1, false, bytes32(0)
        );
    }

    function test_OracleProvisionaMedidorUmaVez() public {
        bytes32 chavePublica = bytes32("public-key-1");
        vm.expectEmit(true, true, false, true);
        emit DispositivoProvisionado(idMedidor, bytes32("ESP-001"), chavePublica);

        vm.prank(oracle);
        registro.provisionarDispositivo(idMedidor, chavePublica);

        RegistroEnergia.Medidor memory medidor = registro.getMedidor(idMedidor);
        assertEq(medidor.idDispositivo, bytes32("ESP-001"));
        assertEq(medidor.chavePublica, chavePublica);
        assertEq(registro.medidorDoDispositivo(bytes32("ESP-001")), idMedidor);
        assertEq(registro.medidorDaChavePublica(chavePublica), idMedidor);
    }

    function test_ProvisionamentoRecusaTrocaEDuplicacaoDeChave() public {
        bytes32 chavePublica = bytes32("public-key-1");
        vm.prank(oracle);
        registro.provisionarDispositivo(idMedidor, chavePublica);

        vm.prank(oracle);
        vm.expectRevert(RegistroEnergia.DispositivoJaProvisionado.selector);
        registro.provisionarDispositivo(idMedidor, bytes32("public-key-2"));

        uint256 idSegundoMedidor =
            registro.registrarMedidor(bytes32("ESP-002"), bytes32("identity-002"), VERSAO_FIRMWARE);
        vm.prank(oracle);
        vm.expectRevert(RegistroEnergia.ChavePublicaJaRegistrada.selector);
        registro.provisionarDispositivo(idSegundoMedidor, chavePublica);
    }

    function test_CadastroEProvisionamentoRecusamConflitos() public {
        vm.expectRevert(RegistroEnergia.DispositivoJaRegistrado.selector);
        registro.registrarMedidor(bytes32("ESP-001"), bytes32("identity-002"), VERSAO_FIRMWARE);

        uint256 idSegundoMedidor =
            registro.registrarMedidor(bytes32("ESP-002"), bytes32("identity-002"), VERSAO_FIRMWARE);
        registro.desativarMedidor(idSegundoMedidor);
        vm.prank(oracle);
        vm.expectRevert(RegistroEnergia.MedidorInativo.selector);
        registro.provisionarDispositivo(idSegundoMedidor, bytes32("public-key-2"));

        vm.prank(oracle);
        vm.expectRevert(RegistroEnergia.ValorZero.selector);
        registro.provisionarDispositivo(idMedidor, bytes32(0));

        vm.prank(oracle);
        vm.expectRevert(RegistroEnergia.MedidorInvalido.selector);
        registro.provisionarDispositivo(999, bytes32("public-key-3"));
    }

    function test_RegistrarLeituraEHashCanonico() public {
        uint256 timestamp = block.timestamp;
        bytes32 hashDados =
            registro.calcularHashDados(idMedidor, timestamp, 220400, 2310, 498200000, 15432, 979, 1, false);

        vm.prank(oracle);
        registro.registrarLeitura(idMedidor, timestamp, 220400, 2310, 498200000, 15432, 979, 1, false, hashDados);

        RegistroEnergia.Leitura memory leitura = registro.getUltimaLeitura(idMedidor);
        assertEq(leitura.hashDados, hashDados);
        assertEq(leitura.sequencia, 1);
        assertEq(registro.getUltimaSequencia(idMedidor), 1);
        assertEq(registro.getQuantidadeLeituras(idMedidor), 1);
    }

    function test_ReplayEHashDivergenteSaoRecusados() public {
        uint256 timestamp = block.timestamp;
        bytes32 hashDados =
            registro.calcularHashDados(idMedidor, timestamp, 220000, 1000, 220000000, 10, 1000, 1, false);

        vm.startPrank(oracle);
        registro.registrarLeitura(idMedidor, timestamp, 220000, 1000, 220000000, 10, 1000, 1, false, hashDados);

        vm.expectRevert(RegistroEnergia.SequenciaNaoCrescente.selector);
        registro.registrarLeitura(idMedidor, timestamp + 1, 220000, 1000, 220000000, 10, 1000, 1, false, hashDados);

        vm.expectRevert(RegistroEnergia.HashDadosDivergente.selector);
        registro.registrarLeitura(idMedidor, timestamp + 1, 220000, 1000, 220000000, 10, 1000, 2, false, hashDados);
        vm.stopPrank();
    }

    function test_MedidorInativoETimestampInvalidoSaoRecusados() public {
        registro.desativarMedidor(idMedidor);
        vm.prank(oracle);
        vm.expectRevert(RegistroEnergia.MedidorInativo.selector);
        registro.registrarLeitura(idMedidor, block.timestamp, 1, 1, 1, 1, 1, 1, false, bytes32(0));

        registro.ativarMedidor(idMedidor);
        uint256 timestamp = block.timestamp + registro.MAX_DESVIO_TIMESTAMP_FUTURO() + 1;
        bytes32 hash = registro.calcularHashDados(idMedidor, timestamp, 1, 1, 1, 1, 1, 1, false);
        vm.prank(oracle);
        vm.expectRevert(RegistroEnergia.TimestampInvalido.selector);
        registro.registrarLeitura(idMedidor, timestamp, 1, 1, 1, 1, 1, 1, false, hash);
    }

    function test_ViolacaoTravaEEmiteEstado() public {
        uint256 timestamp = block.timestamp;
        bytes32 hash = registro.calcularHashDados(idMedidor, timestamp, 1, 1, 1, 1, 1, 1, true);

        vm.prank(oracle);
        registro.registrarLeitura(idMedidor, timestamp, 1, 1, 1, 1, 1, 1, true, hash);
        assertTrue(registro.getMedidor(idMedidor).violacaoDetectada);

        timestamp += 1;
        hash = registro.calcularHashDados(idMedidor, timestamp, 1, 1, 1, 1, 1, 2, false);
        vm.prank(oracle);
        vm.expectRevert(RegistroEnergia.ViolacaoJaDetectada.selector);
        registro.registrarLeitura(idMedidor, timestamp, 1, 1, 1, 1, 1, 2, false, hash);
    }

    function test_RegularizarViolacaoLiberaTravaEMantemHistorico() public {
        _registrarLeituraComViolacao(100, block.timestamp + 1, true);

        vm.expectEmit(true, false, false, true);
        emit ViolacaoRegularizada(idMedidor, block.timestamp, "OS 123: lacre conferido");
        registro.regularizarViolacao(idMedidor, "OS 123: lacre conferido");

        assertFalse(registro.getMedidor(idMedidor).violacaoDetectada);
        assertTrue(registro.getLeitura(idMedidor, 0).violacaoDetectada);
        _registrarLeituraComViolacao(200, block.timestamp + 2, false);
        assertEq(registro.getQuantidadeLeituras(idMedidor), 2);
    }

    function test_ViolacaoTravaDeNovoDepoisDaRegularizacao() public {
        _registrarLeituraComViolacao(100, block.timestamp + 1, true);
        registro.regularizarViolacao(idMedidor, "vistoria ok");

        vm.expectEmit(true, false, false, true);
        emit ViolacaoDetectada(idMedidor, block.timestamp + 2);
        _registrarLeituraComViolacao(200, block.timestamp + 2, true);
        assertTrue(registro.getMedidor(idMedidor).violacaoDetectada);

        uint256 timestamp = block.timestamp + 3;
        bytes32 hash = registro.calcularHashDados(idMedidor, timestamp, 220000, 1000, 220000000, 300, 1000, 3, false);
        vm.prank(oracle);
        vm.expectRevert(RegistroEnergia.ViolacaoJaDetectada.selector);
        registro.registrarLeitura(idMedidor, timestamp, 220000, 1000, 220000000, 300, 1000, 3, false, hash);
    }

    function test_RegularizarViolacaoRecusaChamadasInvalidas() public {
        vm.expectRevert(RegistroEnergia.ViolacaoNaoDetectada.selector);
        registro.regularizarViolacao(idMedidor, "vistoria ok");

        _registrarLeituraComViolacao(100, block.timestamp + 1, true);
        vm.prank(oracle);
        vm.expectRevert(RegistroEnergia.ApenasOperador.selector);
        registro.regularizarViolacao(idMedidor, "vistoria ok");

        vm.expectRevert(RegistroEnergia.MotivoRegularizacaoVazio.selector);
        registro.regularizarViolacao(idMedidor, "");

        vm.expectRevert(RegistroEnergia.MedidorInvalido.selector);
        registro.regularizarViolacao(999, "vistoria ok");
        assertTrue(registro.getMedidor(idMedidor).violacaoDetectada);
    }

    function test_PausaBloqueiaLeituras() public {
        registro.pausar();
        bytes32 hash = registro.calcularHashDados(idMedidor, block.timestamp, 1, 1, 1, 1, 1, 1, false);

        vm.prank(oracle);
        vm.expectRevert(RegistroEnergia.ContratoPausado.selector);
        registro.registrarLeitura(idMedidor, block.timestamp, 1, 1, 1, 1, 1, 1, false, hash);

        registro.retomar();
        vm.prank(oracle);
        registro.registrarLeitura(idMedidor, block.timestamp, 1, 1, 1, 1, 1, 1, false, hash);
    }

    function test_ValidacaoDeEntradaEEntidadesDesconhecidas() public {
        vm.expectRevert(RegistroEnergia.EnderecoZero.selector);
        registro.autorizarOracle(address(0));

        vm.expectRevert(RegistroEnergia.EnderecoZero.selector);
        registro.revogarOracle(address(0));

        vm.expectRevert(RegistroEnergia.ValorZero.selector);
        registro.registrarMedidor(bytes32(0), bytes32("identity"), VERSAO_FIRMWARE);

        vm.expectRevert(RegistroEnergia.ValorZero.selector);
        registro.registrarMedidor(bytes32("ESP-009"), bytes32("identity"), 0);

        vm.expectRevert(RegistroEnergia.MedidorInvalido.selector);
        registro.ativarMedidor(999);
    }

    function test_LimitesDeValidacaoDeRegistrarLeitura() public {
        vm.startPrank(oracle);

        vm.expectRevert(RegistroEnergia.TimestampInvalido.selector);
        registro.registrarLeitura(idMedidor, 0, 1, 1, 1, 1, 1, 1, false, bytes32(0));

        vm.expectRevert(RegistroEnergia.FatorPotenciaInvalido.selector);
        registro.registrarLeitura(idMedidor, block.timestamp, 1, 1, 1, 1, 1001, 1, false, bytes32(0));

        uint256 timestamp = block.timestamp;
        bytes32 hash = registro.calcularHashDados(idMedidor, timestamp, 1, 1, 1, 1, 1000, 1, false);
        registro.registrarLeitura(idMedidor, timestamp, 1, 1, 1, 1, 1000, 1, false, hash);

        hash = registro.calcularHashDados(idMedidor, timestamp, 1, 1, 1, 1, 1000, 2, false);
        vm.expectRevert(RegistroEnergia.TimestampInvalido.selector);
        registro.registrarLeitura(idMedidor, timestamp, 1, 1, 1, 1, 1000, 2, false, hash);
        vm.stopPrank();
    }

    function test_ConsultasECicloDeVidaDoMedidor() public {
        vm.expectEmit(true, true, true, true);
        emit MedidorRegistrado(2, bytes32("ESP-002"), bytes32("identity-002"), VERSAO_FIRMWARE);
        uint256 idSegundoMedidor =
            registro.registrarMedidor(bytes32("ESP-002"), bytes32("identity-002"), VERSAO_FIRMWARE);

        vm.expectEmit(true, false, false, true);
        emit IdentidadeDispositivoAtualizada(idSegundoMedidor, bytes32("identity-002b"));
        registro.setIdentidadeDispositivo(idSegundoMedidor, bytes32("identity-002b"));
        assertEq(registro.getMedidor(idSegundoMedidor).identidadeDispositivo, bytes32("identity-002b"));

        registro.desativarMedidor(idSegundoMedidor);
        assertFalse(registro.getMedidor(idSegundoMedidor).ativo);
        registro.ativarMedidor(idSegundoMedidor);
        assertTrue(registro.getMedidor(idSegundoMedidor).ativo);

        uint256 timestamp = block.timestamp;
        bytes32 hash = registro.calcularHashDados(idMedidor, timestamp, 1, 2, 3, 4, 5, 1, false);
        vm.prank(oracle);
        registro.registrarLeitura(idMedidor, timestamp, 1, 2, 3, 4, 5, 1, false, hash);

        RegistroEnergia.Leitura memory leitura = registro.getLeitura(idMedidor, 0);
        assertEq(leitura.timestamp, timestamp);
        assertEq(leitura.correnteMa, 2);
        assertEq(leitura.hashDados, hash);
        assertEq(registro.getQuantidadeLeituras(idMedidor), 1);
    }

    function test_AssociarClienteDefinirTarifaECriarCobranca() public {
        uint256 vencimento = _prepararCobranca();
        vm.expectEmit(true, true, true, true);
        emit ClienteAssociado(idMedidor, cliente);
        registro.setClienteMedidor(idMedidor, cliente);

        vm.expectEmit(false, false, false, true);
        emit TarifaAtualizada(TARIFA_WEI_POR_WH);
        registro.setTarifa(TARIFA_WEI_POR_WH);

        uint256 valorWei = 60 * TARIFA_WEI_POR_WH;
        vm.expectEmit(true, true, true, true);
        emit CobrancaCriada(
            1, idMedidor, cliente, block.timestamp + 1, block.timestamp + 2, 60, TARIFA_WEI_POR_WH, valorWei, vencimento
        );
        uint256 idCobranca = registro.criarCobranca(idMedidor, 0, 1, vencimento);

        RegistroEnergia.Cobranca memory cobranca = registro.getCobranca(idCobranca);
        assertEq(cobranca.id, 1);
        assertEq(cobranca.idMedidor, idMedidor);
        assertEq(cobranca.cliente, cliente);
        assertEq(cobranca.inicioPeriodo, block.timestamp + 1);
        assertEq(cobranca.fimPeriodo, block.timestamp + 2);
        assertEq(cobranca.indiceLeituraInicial, 0);
        assertEq(cobranca.indiceLeituraFinal, 1);
        assertEq(cobranca.consumoWh, 60);
        assertEq(cobranca.tarifaWeiPorWh, TARIFA_WEI_POR_WH);
        assertEq(cobranca.valorWei, valorWei);
        assertEq(cobranca.vencimento, vencimento);
        assertFalse(cobranca.paga);
        assertEq(cobranca.pagaEm, 0);
        assertEq(registro.getIdsCobrancasDoMedidor(idMedidor).length, 1);
        assertEq(registro.getIdsCobrancasDoCliente(cliente).length, 1);

        registro.setTarifa(TARIFA_WEI_POR_WH * 2);
        assertEq(registro.getCobranca(idCobranca).tarifaWeiPorWh, TARIFA_WEI_POR_WH);
        assertEq(registro.getCobranca(idCobranca).valorWei, valorWei);
    }

    function test_AdministracaoDeCobrancaExigePermissao() public {
        vm.prank(estranho);
        vm.expectRevert(RegistroEnergia.ApenasOperador.selector);
        registro.setClienteMedidor(idMedidor, cliente);

        vm.prank(estranho);
        vm.expectRevert(RegistroEnergia.ApenasOwner.selector);
        registro.setTarifa(TARIFA_WEI_POR_WH);

        vm.prank(estranho);
        vm.expectRevert(RegistroEnergia.ApenasOperador.selector);
        registro.criarCobranca(idMedidor, 0, 1, block.timestamp + 1 days);
    }

    function test_CobrancaRecusaDadosFaltandoPeriodosInvalidosEDuplicatas() public {
        _registrarLeitura(100, block.timestamp + 1);
        _registrarLeitura(160, block.timestamp + 2);
        uint256 vencimento = block.timestamp + 1 days;

        vm.expectRevert(RegistroEnergia.ClienteNaoAssociado.selector);
        registro.criarCobranca(idMedidor, 0, 1, vencimento);

        // O primeiro cliente assume as leituras de instalação, mesmo associado depois delas.
        registro.setClienteMedidor(idMedidor, cliente);
        assertEq(registro.indiceLeituraEntradaCliente(idMedidor), 0);
        vm.expectRevert(RegistroEnergia.TarifaNaoDefinida.selector);
        registro.criarCobranca(idMedidor, 0, 1, vencimento);

        registro.setTarifa(TARIFA_WEI_POR_WH);
        vm.expectRevert(RegistroEnergia.PeriodoCobrancaInvalido.selector);
        registro.criarCobranca(idMedidor, 1, 1, vencimento);

        vm.expectRevert(RegistroEnergia.PeriodoCobrancaInvalido.selector);
        registro.criarCobranca(idMedidor, 0, 2, vencimento);

        vm.expectRevert(RegistroEnergia.VencimentoInvalido.selector);
        registro.criarCobranca(idMedidor, 0, 1, block.timestamp);

        registro.criarCobranca(idMedidor, 0, 1, vencimento);
        vm.expectRevert(RegistroEnergia.CobrancaJaExiste.selector);
        registro.criarCobranca(idMedidor, 0, 1, vencimento);

        vm.expectRevert(RegistroEnergia.CobrancaInexistente.selector);
        registro.getCobranca(999);
    }

    function test_CobrancaRecusaConsumoDecrescenteEZero() public {
        registro.setClienteMedidor(idMedidor, cliente);
        registro.setTarifa(TARIFA_WEI_POR_WH);
        _registrarLeitura(160, block.timestamp + 1);
        // Um contador decrescente é rejeitado já no registro da leitura, então nunca chega ao faturamento.
        uint256 sequencia = 2;
        uint256 timestamp = block.timestamp + 2;
        bytes32 hash =
            registro.calcularHashDados(idMedidor, timestamp, 220000, 1000, 220000000, 100, 1000, sequencia, false);
        vm.prank(oracle);
        vm.expectRevert(RegistroEnergia.ContadorEnergiaDiminuiu.selector);
        registro.registrarLeitura(idMedidor, timestamp, 220000, 1000, 220000000, 100, 1000, sequencia, false, hash);
        assertEq(registro.getQuantidadeLeituras(idMedidor), 1);

        uint256 idSegundoMedidor =
            registro.registrarMedidor(bytes32("ESP-002"), bytes32("identity-002"), VERSAO_FIRMWARE);
        registro.setClienteMedidor(idSegundoMedidor, cliente);
        uint256 primeiroTimestamp = block.timestamp + 1;
        bytes32 primeiroHash = registro.calcularHashDados(idSegundoMedidor, primeiroTimestamp, 1, 1, 1, 50, 1, 1, false);
        vm.prank(oracle);
        registro.registrarLeitura(idSegundoMedidor, primeiroTimestamp, 1, 1, 1, 50, 1, 1, false, primeiroHash);
        uint256 segundoTimestamp = block.timestamp + 2;
        bytes32 segundoHash = registro.calcularHashDados(idSegundoMedidor, segundoTimestamp, 1, 1, 1, 50, 1, 2, false);
        vm.prank(oracle);
        registro.registrarLeitura(idSegundoMedidor, segundoTimestamp, 1, 1, 1, 50, 1, 2, false, segundoHash);
        vm.expectRevert(RegistroEnergia.ConsumoZero.selector);
        registro.criarCobranca(idSegundoMedidor, 0, 1, block.timestamp + 1 days);
    }

    function test_PagarCobrancaExigeClienteValorExatoEPagamentoUnico() public {
        uint256 vencimento = _prepararCobranca();
        uint256 idCobranca = registro.criarCobranca(idMedidor, 0, 1, vencimento);
        uint256 valorWei = 60 * TARIFA_WEI_POR_WH;

        vm.deal(estranho, valorWei);
        vm.prank(estranho);
        vm.expectRevert(RegistroEnergia.NaoClienteDaCobranca.selector);
        registro.pagarCobranca{value: valorWei}(idCobranca);

        vm.deal(cliente, valorWei);
        vm.prank(cliente);
        vm.expectRevert(RegistroEnergia.ValorPagamentoIncorreto.selector);
        registro.pagarCobranca{value: valorWei - 1}(idCobranca);

        uint256 saldoOwnerAntes = registro.owner().balance;
        uint256 pagaEm = block.timestamp;
        vm.expectEmit(true, true, true, true);
        emit CobrancaPaga(idCobranca, idMedidor, cliente, valorWei, pagaEm);
        vm.prank(cliente);
        registro.pagarCobranca{value: valorWei}(idCobranca);

        RegistroEnergia.Cobranca memory cobranca = registro.getCobranca(idCobranca);
        assertTrue(cobranca.paga);
        assertEq(cobranca.pagaEm, pagaEm);
        assertEq(registro.owner().balance, saldoOwnerAntes + valorWei);

        vm.deal(cliente, valorWei);
        vm.prank(cliente);
        vm.expectRevert(RegistroEnergia.CobrancaJaPaga.selector);
        registro.pagarCobranca{value: valorWei}(idCobranca);
    }

    function test_RegistrarLeituraRecusaContadorDecrescente() public {
        assertEq(registro.getMedidor(idMedidor).ultimaEnergiaWh, 0);
        _registrarLeitura(100, block.timestamp + 1);
        assertEq(registro.getMedidor(idMedidor).ultimaEnergiaWh, 100);

        uint256 timestamp = block.timestamp + 2;
        bytes32 hash = registro.calcularHashDados(idMedidor, timestamp, 220000, 1000, 220000000, 99, 1000, 2, false);
        vm.prank(oracle);
        vm.expectRevert(RegistroEnergia.ContadorEnergiaDiminuiu.selector);
        registro.registrarLeitura(idMedidor, timestamp, 220000, 1000, 220000000, 99, 1000, 2, false, hash);

        // Contador igual é um período válido sem consumo.
        _registrarLeitura(100, block.timestamp + 3);
        assertEq(registro.getQuantidadeLeituras(idMedidor), 2);
        assertEq(registro.getMedidor(idMedidor).ultimaEnergiaWh, 100);
        assertEq(registro.getMedidor(idMedidor).ultimaSequencia, 2);
    }

    function test_RegistrarLeituraEmiteResumoComAnteriorEAtual() public {
        vm.expectEmit(true, true, false, true);
        emit ResumoEnergiaRegistrado(idMedidor, 1, 0, 10_000, 10_000, false);
        _registrarLeitura(10_000, block.timestamp + 1);

        vm.warp(block.timestamp + 1 days);
        vm.expectEmit(true, true, false, true);
        emit ResumoEnergiaRegistrado(idMedidor, 2, 10_000, 10_130, 130, false);
        _registrarLeitura(10_130, block.timestamp);

        RegistroEnergia.Leitura memory anterior = registro.getLeitura(idMedidor, 0);
        RegistroEnergia.Leitura memory atual = registro.getLeitura(idMedidor, 1);
        assertEq(atual.energiaWh - anterior.energiaWh, 130);
        assertEq(registro.getMedidor(idMedidor).ultimaEnergiaWh, atual.energiaWh);
    }

    function test_LeiturasDiariasComViolacaoMantemEnergiaECobranca() public {
        registro.setClienteMedidor(idMedidor, cliente);
        registro.setTarifa(TARIFA_WEI_POR_WH);
        uint256 inicio = block.timestamp;

        vm.warp(inicio + 1 days);
        _registrarLeitura(1000, inicio + 1 days);
        // A violação é enviada na hora, no meio do período, como leitura extra.
        vm.warp(inicio + 1 days + 6 hours);
        vm.expectEmit(true, false, false, true);
        emit ViolacaoDetectada(idMedidor, inicio + 1 days + 6 hours);
        vm.expectEmit(true, true, false, true);
        emit ResumoEnergiaRegistrado(idMedidor, 2, 1000, 1100, 100, true);
        _registrarLeituraComViolacao(1100, inicio + 1 days + 6 hours, true);
        vm.warp(inicio + 2 days);
        _registrarLeituraComViolacao(1500, inicio + 2 days, true);

        // A trava continua na próxima leitura periódica.
        uint256 timestamp = inicio + 2 days + 1;
        bytes32 hash = registro.calcularHashDados(idMedidor, timestamp, 220000, 1000, 220000000, 1600, 1000, 4, false);
        vm.prank(oracle);
        vm.expectRevert(RegistroEnergia.ViolacaoJaDetectada.selector);
        registro.registrarLeitura(idMedidor, timestamp, 220000, 1000, 220000000, 1600, 1000, 4, false, hash);

        // A soma dos deltas por leitura é igual à diferença cumulativa: nada se perde nem é contado duas vezes.
        uint256 quantidade = registro.getQuantidadeLeituras(idMedidor);
        assertEq(quantidade, 3);
        uint256 somado;
        for (uint256 i = 1; i < quantidade; i++) {
            somado += registro.getLeitura(idMedidor, i).energiaWh - registro.getLeitura(idMedidor, i - 1).energiaWh;
        }
        assertEq(somado, 500);

        uint256 idCobranca = registro.criarCobranca(idMedidor, 0, 2, block.timestamp + 1 days);
        RegistroEnergia.Cobranca memory cobranca = registro.getCobranca(idCobranca);
        assertEq(cobranca.consumoWh, 500);
        assertEq(cobranca.valorWei, 500 * TARIFA_WEI_POR_WH);
        assertEq(cobranca.inicioPeriodo, inicio + 1 days);
        assertEq(cobranca.fimPeriodo, inicio + 2 days);

        vm.expectRevert(RegistroEnergia.CobrancaJaExiste.selector);
        registro.criarCobranca(idMedidor, 0, 2, block.timestamp + 1 days);
    }

    // ---- Não sobreposição de cobranças (B1) ----
    // Uma cobrança (início, fim) cobra os segmentos de consumo entre as leituras de índice início e fim, ou seja,
    // o intervalo semiaberto [início, fim). Intervalos adjacentes compartilham só a leitura de fronteira.

    function _registrarLeituraPara(uint256 idMedidorAlvo, uint256 energiaWh, uint256 timestamp) private {
        uint256 sequencia = registro.getQuantidadeLeituras(idMedidorAlvo) + 1;
        bytes32 hashDados = registro.calcularHashDados(
            idMedidorAlvo, timestamp, 220000, 1000, 220000000, energiaWh, 1000, sequencia, false
        );
        vm.prank(oracle);
        registro.registrarLeitura(
            idMedidorAlvo, timestamp, 220000, 1000, 220000000, energiaWh, 1000, sequencia, false, hashDados
        );
    }

    /// @dev Cliente, tarifa e `quantidade` leituras com contador crescente (100 Wh por segmento) no medidor informado.
    function _prepararLeiturasCobraveis(uint256 idMedidorAlvo, uint256 quantidade)
        private
        returns (uint256 vencimento)
    {
        registro.setClienteMedidor(idMedidorAlvo, cliente);
        registro.setTarifa(TARIFA_WEI_POR_WH);
        for (uint256 i = 0; i < quantidade; i++) {
            _registrarLeituraPara(idMedidorAlvo, 1000 + i * 100, block.timestamp + 1 + i);
        }
        vencimento = block.timestamp + 1 days;
    }

    function _esperarSobreposicaoRecusada(uint256 inicio, uint256 fim, uint256 vencimento) private {
        vm.expectRevert(RegistroEnergia.CobrancaJaExiste.selector);
        registro.criarCobranca(idMedidor, inicio, fim, vencimento);
    }

    function test_SobreposicaoRecusaDuplicataExata() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 5);
        registro.criarCobranca(idMedidor, 0, 2, vencimento);
        _esperarSobreposicaoRecusada(0, 2, vencimento);
    }

    function test_SobreposicaoRecusaSobreposicaoParcial() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 5);
        registro.criarCobranca(idMedidor, 0, 2, vencimento);
        _esperarSobreposicaoRecusada(1, 3, vencimento);
    }

    function test_SobreposicaoRecusaNoInicio() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 5);
        registro.criarCobranca(idMedidor, 2, 4, vencimento);
        // Começa antes do período existente e termina dentro dele.
        _esperarSobreposicaoRecusada(1, 3, vencimento);
    }

    function test_SobreposicaoRecusaNoFim() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 5);
        registro.criarCobranca(idMedidor, 1, 3, vencimento);
        // Começa dentro do período existente e termina depois dele.
        _esperarSobreposicaoRecusada(2, 4, vencimento);
    }

    function test_SobreposicaoRecusaPeriodoQueEnvolve() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 5);
        registro.criarCobranca(idMedidor, 1, 2, vencimento);
        _esperarSobreposicaoRecusada(0, 3, vencimento);
    }

    function test_SobreposicaoRecusaPeriodoContido() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 5);
        registro.criarCobranca(idMedidor, 0, 4, vencimento);
        _esperarSobreposicaoRecusada(1, 2, vencimento);
    }

    function test_SobreposicaoAceitaPeriodosAdjacentesEForaDeOrdem() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 6);
        // Fora de ordem: o período posterior é cobrado antes, deixando uma lacuna em (2, 3).
        uint256 later = registro.criarCobranca(idMedidor, 3, 5, vencimento);
        uint256 earlier = registro.criarCobranca(idMedidor, 0, 2, vencimento);
        // A lacuna é adjacente aos dois períodos (compartilha só as leituras 2 e 3) e continua faturável.
        uint256 lacuna = registro.criarCobranca(idMedidor, 2, 3, vencimento);

        assertEq(registro.getCobranca(later).consumoWh, 200);
        assertEq(registro.getCobranca(earlier).consumoWh, 200);
        assertEq(registro.getCobranca(lacuna).consumoWh, 100);
        // Os três cobrem exatamente o consumo total, sem sobra nem duplicidade.
        assertEq(registro.getLeitura(idMedidor, 5).energiaWh - registro.getLeitura(idMedidor, 0).energiaWh, 500);
    }

    function test_SobreposicaoValePorMedidor() public {
        uint256 idSegundoMedidor =
            registro.registrarMedidor(bytes32("ESP-002"), bytes32("identity-002"), VERSAO_FIRMWARE);
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 3);
        _prepararLeiturasCobraveis(idSegundoMedidor, 3);

        registro.criarCobranca(idMedidor, 0, 2, vencimento);
        uint256 cobrancaOutroMedidor = registro.criarCobranca(idSegundoMedidor, 0, 2, vencimento);
        assertEq(registro.getCobranca(cobrancaOutroMedidor).idMedidor, idSegundoMedidor);
        _esperarSobreposicaoRecusada(0, 2, vencimento);
    }

    function test_SobreposicaoResisteATrocaDeTarifaECliente() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 5);
        registro.criarCobranca(idMedidor, 0, 2, vencimento);

        // O consumo já cobrado continua cobrado mesmo com nova tarifa.
        registro.setTarifa(TARIFA_WEI_POR_WH * 2);
        _esperarSobreposicaoRecusada(1, 3, vencimento);
        registro.criarCobranca(idMedidor, 2, 4, vencimento);

        // Novo cliente: só as leituras a partir da entrada dele (índice 4, a última antes da troca) são cobráveis.
        _trocarCliente(idMedidor, estranho);
        vm.expectRevert(RegistroEnergia.LeiturasAntesDoCliente.selector);
        registro.criarCobranca(idMedidor, 1, 3, vencimento);
        _registrarLeituraPara(idMedidor, 2000, block.timestamp + 10);
        uint256 idCobranca = registro.criarCobranca(idMedidor, 4, 5, vencimento);
        RegistroEnergia.Cobranca memory cobranca = registro.getCobranca(idCobranca);
        assertEq(cobranca.cliente, estranho);
        assertEq(cobranca.tarifaWeiPorWh, TARIFA_WEI_POR_WH * 2);
    }

    function test_RecusaPorSobreposicaoNaoAlteraEstado() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 5);
        registro.criarCobranca(idMedidor, 0, 2, vencimento);
        uint256 proximoIdCobrancaAntes = registro.proximoIdCobranca();

        _esperarSobreposicaoRecusada(1, 3, vencimento);

        assertEq(registro.proximoIdCobranca(), proximoIdCobrancaAntes);
        assertEq(registro.getIdsCobrancasDoMedidor(idMedidor).length, 1);
        assertEq(registro.getIdsCobrancasDoCliente(cliente).length, 1);
        // O intervalo rejeitado não ficou marcado: depois do período existente, (2, 3) é aceito normalmente.
        registro.criarCobranca(idMedidor, 2, 3, vencimento);
        assertEq(registro.getIdsCobrancasDoMedidor(idMedidor).length, 2);
    }

    function testFuzz_RegraDeSobreposicao(uint256 a, uint256 b, uint256 c, uint256 d) public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 6);
        a = bound(a, 0, 4);
        b = bound(b, a + 1, 5);
        c = bound(c, 0, 4);
        d = bound(d, c + 1, 5);
        registro.criarCobranca(idMedidor, a, b, vencimento);

        bool overlaps = c < b && a < d;
        if (overlaps) vm.expectRevert(RegistroEnergia.CobrancaJaExiste.selector);
        registro.criarCobranca(idMedidor, c, d, vencimento);
        assertEq(registro.getIdsCobrancasDoMedidor(idMedidor).length, overlaps ? 1 : 2);
    }

    function test_PreencherLacunaDepoisDeAcrescentarAindaEChecado() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 8);
        registro.criarCobranca(idMedidor, 2, 4, vencimento);
        registro.criarCobranca(idMedidor, 4, 6, vencimento);

        // Começa antes do maior índice já cobrado (6): passa pela varredura e esbarra em (2, 4).
        _esperarSobreposicaoRecusada(0, 3, vencimento);
        // A lacuna (0, 2) é legítima.
        registro.criarCobranca(idMedidor, 0, 2, vencimento);
        // Preencher a lacuna não reduz o ponteiro: (5, 7) ainda se sobrepõe a (4, 6).
        _esperarSobreposicaoRecusada(5, 7, vencimento);
        // Depois de tudo o que já foi cobrado: aceito sem varredura.
        registro.criarCobranca(idMedidor, 6, 7, vencimento);
        assertEq(registro.getIdsCobrancasDoMedidor(idMedidor).length, 4);
    }

    function test_SobreposicaoContaCobrancasPagas() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 5);
        uint256 idCobranca = registro.criarCobranca(idMedidor, 1, 3, vencimento);
        uint256 valorWei = registro.getCobranca(idCobranca).valorWei;
        vm.deal(cliente, valorWei);
        vm.prank(cliente);
        registro.pagarCobranca{value: valorWei}(idCobranca);
        assertTrue(registro.getCobranca(idCobranca).paga);

        // Consumo já pago não pode ser cobrado de novo, nem parcialmente.
        _esperarSobreposicaoRecusada(0, 2, vencimento);
        _esperarSobreposicaoRecusada(2, 4, vencimento);
    }

    function testFuzz_RegraDeSobreposicaoTresCobrancasEmQualquerOrdem(uint256[6] memory bounds) public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 8);
        uint256[3] memory inicios;
        uint256[3] memory fins;
        bool[3] memory aceito;
        for (uint256 k = 0; k < 3; k++) {
            inicios[k] = bound(bounds[2 * k], 0, 6);
            fins[k] = bound(bounds[2 * k + 1], inicios[k] + 1, 7);
            // Modelo de referência: aceita só se não se sobrepõe a nenhuma cobrança aceita antes.
            bool overlaps = false;
            for (uint256 j = 0; j < k; j++) {
                if (aceito[j] && inicios[k] < fins[j] && inicios[j] < fins[k]) overlaps = true;
            }
            if (overlaps) vm.expectRevert(RegistroEnergia.CobrancaJaExiste.selector);
            registro.criarCobranca(idMedidor, inicios[k], fins[k], vencimento);
            aceito[k] = !overlaps;
        }
    }

    // ---- Cancelamento de cobranças (SC-5, sem estorno) ----
    // Só o owner cancela, só cobrança não paga; o registro fica (cancelada = true) e o intervalo volta a ser faturável.

    // Slots de armazenamento privados, conferidos com `forge inspect RegistroEnergia storageLayout`. Lidos com
    // vm.load para provar que o cancelamento mantém as estruturas de controle de período coerentes.
    uint256 private constant SLOT_PERIODOS_COBRADOS = 13;
    uint256 private constant SLOT_COBRADO_ATE_INDICE = 15;

    function _cobradoAte(uint256 idMedidorAlvo) private view returns (uint256) {
        return uint256(vm.load(address(registro), keccak256(abi.encode(idMedidorAlvo, SLOT_COBRADO_ATE_INDICE))));
    }

    function _periodoMarcado(uint256 idMedidorAlvo, uint256 inicio, uint256 fim) private view returns (bool) {
        bytes32 chavePeriodo = keccak256(abi.encode(idMedidorAlvo, inicio, fim));
        return uint256(vm.load(address(registro), keccak256(abi.encode(chavePeriodo, SLOT_PERIODOS_COBRADOS)))) != 0;
    }

    function _pagarCobranca(uint256 idCobranca) private {
        uint256 valorWei = registro.getCobranca(idCobranca).valorWei;
        vm.deal(cliente, valorWei);
        vm.prank(cliente);
        registro.pagarCobranca{value: valorWei}(idCobranca);
    }

    function test_CancelarCobrancaMantemHistoricoEEmiteMotivo() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 3);
        uint256 idCobranca = registro.criarCobranca(idMedidor, 0, 2, vencimento);
        RegistroEnergia.Cobranca memory before = registro.getCobranca(idCobranca);

        vm.expectEmit(true, true, true, true);
        emit CobrancaCancelada(idCobranca, idMedidor, cliente, before.valorWei, 0, 2, "Tarifa errada");
        registro.cancelarCobranca(idCobranca, "Tarifa errada");

        RegistroEnergia.Cobranca memory cobranca = registro.getCobranca(idCobranca);
        assertTrue(cobranca.cancelada);
        assertFalse(cobranca.paga);
        // Todo o resto do registro permanece igual (histórico).
        assertEq(cobranca.id, before.id);
        assertEq(cobranca.cliente, before.cliente);
        assertEq(cobranca.indiceLeituraInicial, 0);
        assertEq(cobranca.indiceLeituraFinal, 2);
        assertEq(cobranca.consumoWh, before.consumoWh);
        assertEq(cobranca.valorWei, before.valorWei);
        assertEq(cobranca.criadaEm, before.criadaEm);
        assertEq(registro.getIdsCobrancasDoMedidor(idMedidor).length, 1);
        assertEq(registro.getIdsCobrancasDoCliente(cliente).length, 1);
        assertFalse(_periodoMarcado(idMedidor, 0, 2));
        assertEq(_cobradoAte(idMedidor), 0);
    }

    function test_CancelarCobrancaExigePermissao() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 3);
        uint256 idCobranca = registro.criarCobranca(idMedidor, 0, 2, vencimento);

        vm.prank(estranho);
        vm.expectRevert(RegistroEnergia.ApenasOperador.selector);
        registro.cancelarCobranca(idCobranca, "motivo");
        vm.prank(cliente);
        vm.expectRevert(RegistroEnergia.ApenasOperador.selector);
        registro.cancelarCobranca(idCobranca, "motivo");
        assertFalse(registro.getCobranca(idCobranca).cancelada);
    }

    function test_CancelarCobrancaRecusaInexistenteCanceladaPagaEMotivoVazio() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 4);
        uint256 open = registro.criarCobranca(idMedidor, 0, 1, vencimento);
        uint256 paga = registro.criarCobranca(idMedidor, 1, 2, vencimento);
        _pagarCobranca(paga);

        vm.expectRevert(RegistroEnergia.CobrancaInexistente.selector);
        registro.cancelarCobranca(999, "motivo");
        vm.expectRevert(RegistroEnergia.CobrancaInexistente.selector);
        registro.cancelarCobranca(0, "motivo");

        vm.expectRevert(RegistroEnergia.MotivoCancelamentoVazio.selector);
        registro.cancelarCobranca(open, "");

        // Paga não cancela: o ETH já foi repassado e cancelar daria a entender um estorno que não existe.
        vm.expectRevert(RegistroEnergia.CobrancaJaPaga.selector);
        registro.cancelarCobranca(paga, "motivo");
        assertFalse(registro.getCobranca(paga).cancelada);
        assertTrue(_periodoMarcado(idMedidor, 1, 2));

        registro.cancelarCobranca(open, "motivo");
        vm.expectRevert(RegistroEnergia.CobrancaJaCancelada.selector);
        registro.cancelarCobranca(open, "outro motivo");
    }

    function test_CobrancaCanceladaNaoPodeSerPaga() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 3);
        uint256 idCobranca = registro.criarCobranca(idMedidor, 0, 2, vencimento);
        uint256 valorWei = registro.getCobranca(idCobranca).valorWei;
        registro.cancelarCobranca(idCobranca, "Leitura inconsistente");

        uint256 saldoOwnerAntes = registro.owner().balance;
        vm.deal(cliente, valorWei);
        vm.prank(cliente);
        vm.expectRevert(RegistroEnergia.CobrancaJaCancelada.selector);
        registro.pagarCobranca{value: valorWei}(idCobranca);
        assertEq(registro.owner().balance, saldoOwnerAntes);
        assertEq(cliente.balance, valorWei);
        assertFalse(registro.getCobranca(idCobranca).paga);
    }

    function test_PeriodoCanceladoPodeSerCobradoDeNovoCorrigido() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 3);
        uint256 errado = registro.criarCobranca(idMedidor, 0, 2, vencimento);
        registro.cancelarCobranca(errado, "Tarifa errada");

        registro.setTarifa(TARIFA_WEI_POR_WH * 2);
        uint256 corrigido = registro.criarCobranca(idMedidor, 0, 2, vencimento + 1 days);

        assertTrue(corrigido != errado);
        RegistroEnergia.Cobranca memory cobrancaAntiga = registro.getCobranca(errado);
        RegistroEnergia.Cobranca memory novaCobranca = registro.getCobranca(corrigido);
        assertTrue(cobrancaAntiga.cancelada);
        assertEq(cobrancaAntiga.tarifaWeiPorWh, TARIFA_WEI_POR_WH);
        assertFalse(novaCobranca.cancelada);
        assertEq(novaCobranca.tarifaWeiPorWh, TARIFA_WEI_POR_WH * 2);
        assertEq(novaCobranca.valorWei, 200 * TARIFA_WEI_POR_WH * 2);
        assertEq(novaCobranca.vencimento, vencimento + 1 days);
        assertEq(registro.getIdsCobrancasDoMedidor(idMedidor).length, 2);
        assertTrue(_periodoMarcado(idMedidor, 0, 2));
        assertEq(_cobradoAte(idMedidor), 2);

        // A nova cobrança bloqueia o intervalo de novo e pode ser paga normalmente.
        _esperarSobreposicaoRecusada(0, 2, vencimento);
        _esperarSobreposicaoRecusada(1, 2, vencimento);
        _pagarCobranca(corrigido);
        assertTrue(registro.getCobranca(corrigido).paga);
    }

    function test_CancelarCobrancaNaoLiberaOutrasAtivas() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 6);
        uint256 primeiro = registro.criarCobranca(idMedidor, 0, 2, vencimento);
        uint256 segundo = registro.criarCobranca(idMedidor, 2, 4, vencimento);
        uint256 terceiro = registro.criarCobranca(idMedidor, 4, 5, vencimento);

        // Cancela a do meio: as vizinhas continuam bloqueando, inclusive parcialmente.
        registro.cancelarCobranca(segundo, "motivo");
        assertTrue(_periodoMarcado(idMedidor, 0, 2));
        assertFalse(_periodoMarcado(idMedidor, 2, 4));
        assertTrue(_periodoMarcado(idMedidor, 4, 5));
        assertEq(_cobradoAte(idMedidor), 5);
        _esperarSobreposicaoRecusada(1, 3, vencimento);
        _esperarSobreposicaoRecusada(3, 5, vencimento);
        _esperarSobreposicaoRecusada(0, 2, vencimento);
        // O trecho liberado é exatamente (2, 4), adjacente às duas vizinhas.
        uint256 recobranca = registro.criarCobranca(idMedidor, 2, 4, vencimento);
        assertEq(registro.getCobranca(recobranca).consumoWh, 200);
        assertFalse(registro.getCobranca(primeiro).cancelada);
        assertFalse(registro.getCobranca(terceiro).cancelada);
    }

    function test_CancelarUltimaCobrancaBaixaMarcaParaAsAtivas() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 6);
        registro.criarCobranca(idMedidor, 0, 2, vencimento);
        uint256 last = registro.criarCobranca(idMedidor, 2, 5, vencimento);
        assertEq(_cobradoAte(idMedidor), 5);

        registro.cancelarCobranca(last, "motivo");
        // A marca d'água volta ao fim da maior cobrança ativa: o refaturamento a partir dali não precisa de varredura.
        assertEq(_cobradoAte(idMedidor), 2);
        registro.criarCobranca(idMedidor, 2, 3, vencimento);
        assertEq(_cobradoAte(idMedidor), 3);
        _esperarSobreposicaoRecusada(1, 3, vencimento);
    }

    function test_CancelarUnicaCobrancaZeraMarca() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 4);
        uint256 idCobranca = registro.criarCobranca(idMedidor, 1, 3, vencimento);
        registro.cancelarCobranca(idCobranca, "motivo");
        assertEq(_cobradoAte(idMedidor), 0);
        // Intervalo maior que o cancelado, cobrindo-o: aceito porque nada ativo resta.
        registro.criarCobranca(idMedidor, 0, 3, vencimento);
    }

    function test_CancelarCobrancaValePorMedidor() public {
        uint256 idSegundoMedidor =
            registro.registrarMedidor(bytes32("ESP-002"), bytes32("identity-002"), VERSAO_FIRMWARE);
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 3);
        _prepararLeiturasCobraveis(idSegundoMedidor, 3);
        uint256 cobrancaA = registro.criarCobranca(idMedidor, 0, 2, vencimento);
        registro.criarCobranca(idSegundoMedidor, 0, 2, vencimento);

        registro.cancelarCobranca(cobrancaA, "motivo");
        assertEq(_cobradoAte(idSegundoMedidor), 2);
        assertTrue(_periodoMarcado(idSegundoMedidor, 0, 2));
        vm.expectRevert(RegistroEnergia.CobrancaJaExiste.selector);
        registro.criarCobranca(idSegundoMedidor, 0, 2, vencimento);
        registro.criarCobranca(idMedidor, 0, 2, vencimento);
    }

    function test_CancelarCobrancaNaFronteiraECiclosRepetidos() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 3);
        // Cancelar e recriar várias vezes nunca deixa duas cobranças ativas no mesmo intervalo.
        uint256 idCobranca = registro.criarCobranca(idMedidor, 0, 2, vencimento);
        for (uint256 i = 0; i < 3; i++) {
            registro.cancelarCobranca(idCobranca, "ciclo");
            idCobranca = registro.criarCobranca(idMedidor, 0, 2, vencimento);
            _esperarSobreposicaoRecusada(0, 2, vencimento);
            _esperarSobreposicaoRecusada(0, 1, vencimento);
            _esperarSobreposicaoRecusada(1, 2, vencimento);
        }
        uint256[] memory ids = registro.getIdsCobrancasDoMedidor(idMedidor);
        uint256 ativo = 0;
        for (uint256 i = 0; i < ids.length; i++) {
            if (!registro.getCobranca(ids[i]).cancelada) ativo++;
        }
        assertEq(ids.length, 4);
        assertEq(ativo, 1);
        // Recancelar uma antiga continua proibido e não mexe na ativa.
        vm.expectRevert(RegistroEnergia.CobrancaJaCancelada.selector);
        registro.cancelarCobranca(ids[0], "de novo");
        assertTrue(_periodoMarcado(idMedidor, 0, 2));
    }

    /// @dev Sequência aleatória de criar/cancelar/pagar contra um modelo em memória das cobranças ativas. A cada
    ///      passo, o contrato aceita uma cobrança só se ela não sobrepõe nenhuma ativa, e as estruturas de
    ///      controle (chave exata e marca d'água) refletem exatamente as cobranças ativas.
    function testFuzz_CancelarCobrancaMantemFaturamentoCoerente(uint256 semente) public {
        uint256 quantidadeLeituras = 7;
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, quantidadeLeituras);
        uint256[] memory ids = new uint256[](24);
        uint256 quantidadeCobrancas = 0;

        for (uint256 passo = 0; passo < 24; passo++) {
            uint256 r = uint256(keccak256(abi.encode(semente, passo)));
            if (r % 3 == 0 && quantidadeCobrancas > 0) {
                uint256 idCobranca = ids[(r >> 8) % quantidadeCobrancas];
                RegistroEnergia.Cobranca memory cobranca = registro.getCobranca(idCobranca);
                if (cobranca.cancelada) vm.expectRevert(RegistroEnergia.CobrancaJaCancelada.selector);
                else if (cobranca.paga) vm.expectRevert(RegistroEnergia.CobrancaJaPaga.selector);
                registro.cancelarCobranca(idCobranca, "fuzz");
            } else if (r % 7 == 1 && quantidadeCobrancas > 0) {
                uint256 idCobranca = ids[(r >> 8) % quantidadeCobrancas];
                RegistroEnergia.Cobranca memory cobranca = registro.getCobranca(idCobranca);
                if (!cobranca.paga && !cobranca.cancelada) _pagarCobranca(idCobranca);
            } else {
                uint256 inicio = (r >> 16) % (quantidadeLeituras - 1);
                uint256 fim = inicio + 1 + ((r >> 32) % (quantidadeLeituras - 1 - inicio));
                bool overlaps = false;
                for (uint256 i = 0; i < quantidadeCobrancas; i++) {
                    RegistroEnergia.Cobranca memory existente = registro.getCobranca(ids[i]);
                    if (
                        !existente.cancelada && inicio < existente.indiceLeituraFinal
                            && existente.indiceLeituraInicial < fim
                    ) {
                        overlaps = true;
                    }
                }
                if (overlaps) {
                    vm.expectRevert(RegistroEnergia.CobrancaJaExiste.selector);
                    registro.criarCobranca(idMedidor, inicio, fim, vencimento);
                } else {
                    ids[quantidadeCobrancas++] = registro.criarCobranca(idMedidor, inicio, fim, vencimento);
                }
            }

            uint256 ateEsperado = 0;
            for (uint256 i = 0; i < quantidadeCobrancas; i++) {
                RegistroEnergia.Cobranca memory cobranca = registro.getCobranca(ids[i]);
                if (!cobranca.cancelada && cobranca.indiceLeituraFinal > ateEsperado) {
                    ateEsperado = cobranca.indiceLeituraFinal;
                }
                // Uma chave exata pode ser reutilizada por uma cobrança posterior: vale o estado da ativa, se houver.
                bool ativaMesmoPeriodo = false;
                for (uint256 j = 0; j < quantidadeCobrancas; j++) {
                    RegistroEnergia.Cobranca memory outro = registro.getCobranca(ids[j]);
                    if (
                        !outro.cancelada && outro.indiceLeituraInicial == cobranca.indiceLeituraInicial
                            && outro.indiceLeituraFinal == cobranca.indiceLeituraFinal
                    ) ativaMesmoPeriodo = true;
                }
                assertEq(
                    _periodoMarcado(idMedidor, cobranca.indiceLeituraInicial, cobranca.indiceLeituraFinal),
                    ativaMesmoPeriodo
                );
            }
            assertEq(_cobradoAte(idMedidor), ateEsperado);
        }
    }

    function test_GasDeCancelarCresceComAsCobrancasDoMedidor() public {
        uint256 quantidade = 100;
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, quantidade + 1);
        for (uint256 i = 0; i < quantidade; i++) {
            registro.criarCobranca(idMedidor, i, i + 1, vencimento);
        }
        uint256 gasAntes = gasleft();
        registro.cancelarCobranca(quantidade, "ultima");
        uint256 used = gasAntes - gasleft();
        emit log_named_uint("gas cancelarCobranca com 100 cobrancas", used);
        // Teto folgado: varredura de 100 cobranças, ordem de 1 milhão de gás.
        assertLt(used, 1_500_000);
    }

    // ---- Troca de cliente ----

    /// @dev Troca de cliente com a anuência do cliente atual (sem esperar o aviso).
    function _trocarCliente(uint256 idMedidorAlvo, address novoCliente) private {
        registro.proporClienteMedidor(idMedidorAlvo, novoCliente);
        vm.prank(registro.clienteDoMedidor(idMedidorAlvo));
        registro.aceitarTrocaCliente(idMedidorAlvo, novoCliente);
    }

    address private constant NOVO_CLIENTE = address(0xFACE);

    // ---- Cobrança restrita ao período do cliente (SC-4) ----

    function test_CobrancaNaoCobraNovoClientePeloConsumoDoAnterior() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 3);
        assertEq(registro.indiceLeituraEntradaCliente(idMedidor), 0);

        // Troca de titular com leituras 1 e 2 ainda não cobradas: elas pertencem ao cliente anterior.
        _trocarCliente(idMedidor, NOVO_CLIENTE);
        assertEq(registro.indiceLeituraEntradaCliente(idMedidor), 2);
        vm.expectRevert(RegistroEnergia.LeiturasAntesDoCliente.selector);
        registro.criarCobranca(idMedidor, 0, 2, vencimento);
        vm.expectRevert(RegistroEnergia.LeiturasAntesDoCliente.selector);
        registro.criarCobranca(idMedidor, 1, 2, vencimento);

        // Do índice de entrada em diante, o consumo é do novo cliente.
        _registrarLeituraPara(idMedidor, 2000, block.timestamp + 10);
        uint256 idCobranca = registro.criarCobranca(idMedidor, 2, 3, vencimento);
        assertEq(registro.getCobranca(idCobranca).cliente, NOVO_CLIENTE);
        assertEq(registro.getCobranca(idCobranca).consumoWh, 2000 - 1200);
    }

    function test_ReassociarMesmoClienteMantemLeiturasCobraveis() public {
        uint256 vencimento = _prepararLeiturasCobraveis(idMedidor, 3);
        registro.setClienteMedidor(idMedidor, cliente);
        assertEq(registro.indiceLeituraEntradaCliente(idMedidor), 0);
        registro.criarCobranca(idMedidor, 0, 2, vencimento);
    }

    function test_TrocaAposAvisoDeixaLeiturasDoAvisoComClienteAnterior() public {
        _prepararLeiturasCobraveis(idMedidor, 2);
        registro.proporClienteMedidor(idMedidor, NOVO_CLIENTE);
        // Leituras aceitas durante o aviso ainda são do cliente atual: a entrada do novo só é fixada quando a troca vale.
        _registrarLeituraPara(idMedidor, 1500, block.timestamp + 10);
        assertEq(registro.indiceLeituraEntradaCliente(idMedidor), 0);
        vm.warp(block.timestamp + registro.AVISO_TROCA_CLIENTE());
        registro.aplicarTrocaCliente(idMedidor);
        assertEq(registro.indiceLeituraEntradaCliente(idMedidor), 2);

        uint256 vencimento = block.timestamp + 1 days;
        vm.expectRevert(RegistroEnergia.LeiturasAntesDoCliente.selector);
        registro.criarCobranca(idMedidor, 0, 2, vencimento);
        _registrarLeituraPara(idMedidor, 1800, block.timestamp + 10);
        uint256 idCobranca = registro.criarCobranca(idMedidor, 2, 3, vencimento);
        assertEq(registro.getCobranca(idCobranca).cliente, NOVO_CLIENTE);
        assertEq(registro.getCobranca(idCobranca).consumoWh, 300);
    }

    // ---- Troca de cliente com aviso público (SC-2) ----

    function test_OwnerNaoTrocaClienteEmSilencioParaAprovarPropriaProposta() public {
        registro.setClienteMedidor(idMedidor, cliente);

        // O desvio antigo: associar uma carteira da distribuidora, aprovar e devolver o medidor no mesmo bloco.
        vm.expectRevert(RegistroEnergia.TrocaClienteExigeAviso.selector);
        registro.setClienteMedidor(idMedidor, address(this));

        registro.proporClienteMedidor(idMedidor, address(this));
        assertEq(registro.clienteDoMedidor(idMedidor), cliente);
        vm.expectRevert(RegistroEnergia.AvisoTrocaClienteEmCurso.selector);
        registro.aplicarTrocaCliente(idMedidor);
        // Durante o aviso, o cliente atual continua sendo o único que decide.
        vm.expectRevert(RegistroEnergia.NaoClienteDoMedidor.selector);
        registro.aceitarTrocaCliente(idMedidor, address(this));
    }

    function test_TrocaDeClienteValeAposAvisoOuComAceiteDoAtual() public {
        registro.setClienteMedidor(idMedidor, cliente);
        uint256 efetivaEm = block.timestamp + registro.AVISO_TROCA_CLIENTE();
        registro.proporClienteMedidor(idMedidor, NOVO_CLIENTE);
        RegistroEnergia.TrocaCliente memory change = registro.getTrocaCliente(idMedidor);
        assertEq(change.cliente, NOVO_CLIENTE);
        assertEq(change.efetivaEm, efetivaEm);

        vm.warp(efetivaEm - 1);
        vm.prank(estranho);
        vm.expectRevert(RegistroEnergia.AvisoTrocaClienteEmCurso.selector);
        registro.aplicarTrocaCliente(idMedidor);

        vm.warp(efetivaEm);
        vm.prank(estranho);
        registro.aplicarTrocaCliente(idMedidor);
        assertEq(registro.clienteDoMedidor(idMedidor), NOVO_CLIENTE);
        assertEq(registro.getTrocaCliente(idMedidor).cliente, address(0));

        // Com a anuência do cliente atual, a troca vale na hora; só ele pode aceitar.
        registro.proporClienteMedidor(idMedidor, cliente);
        vm.prank(cliente);
        vm.expectRevert(RegistroEnergia.NaoClienteDoMedidor.selector);
        registro.aceitarTrocaCliente(idMedidor, cliente);
        // A aceitação fica presa à carteira que o cliente viu: uma troca substituída não é aceita por engano.
        vm.prank(NOVO_CLIENTE);
        vm.expectRevert(RegistroEnergia.PropostaAlterada.selector);
        registro.aceitarTrocaCliente(idMedidor, estranho);
        vm.prank(NOVO_CLIENTE);
        registro.aceitarTrocaCliente(idMedidor, cliente);
        assertEq(registro.clienteDoMedidor(idMedidor), cliente);
    }

    function test_RegrasECancelamentoDaTrocaDeCliente() public {
        vm.expectRevert(RegistroEnergia.ClienteNaoAssociado.selector);
        registro.proporClienteMedidor(idMedidor, cliente);

        registro.setClienteMedidor(idMedidor, cliente);
        // Reafirmar o cliente atual continua permitido e sem efeito.
        registro.setClienteMedidor(idMedidor, cliente);
        vm.expectRevert(RegistroEnergia.EnderecoZero.selector);
        registro.proporClienteMedidor(idMedidor, address(0));
        vm.expectRevert(RegistroEnergia.TrocaClienteExigeAviso.selector);
        registro.proporClienteMedidor(idMedidor, cliente);
        vm.prank(estranho);
        vm.expectRevert(RegistroEnergia.ApenasOperador.selector);
        registro.proporClienteMedidor(idMedidor, NOVO_CLIENTE);

        vm.expectRevert(RegistroEnergia.SemTrocaClientePendente.selector);
        registro.cancelarTrocaCliente(idMedidor);
        vm.prank(cliente);
        vm.expectRevert(RegistroEnergia.SemTrocaClientePendente.selector);
        registro.aceitarTrocaCliente(idMedidor, NOVO_CLIENTE);

        registro.proporClienteMedidor(idMedidor, NOVO_CLIENTE);
        vm.prank(estranho);
        vm.expectRevert(RegistroEnergia.ApenasOperador.selector);
        registro.cancelarTrocaCliente(idMedidor);
        registro.cancelarTrocaCliente(idMedidor);
        vm.warp(block.timestamp + registro.AVISO_TROCA_CLIENTE());
        vm.expectRevert(RegistroEnergia.SemTrocaClientePendente.selector);
        registro.aplicarTrocaCliente(idMedidor);
        assertEq(registro.clienteDoMedidor(idMedidor), cliente);
    }
}

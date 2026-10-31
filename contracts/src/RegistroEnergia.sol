// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.13;

/// @title RegistroEnergia
/// @notice Registra as leituras dos medidores, as cobranças dos clientes e quem pode operar o contrato.
/// @dev A assinatura do dispositivo é verificada pelo Oracle, fora daqui. O contrato impõe o estado: sequência e
///      timestamp crescentes, trava de violação, contador de energia que não diminui e aviso antes de trocar o
///      cliente. O owner governa (pausa, Oracles, tarifa, identidade e operadores), os operadores fazem o dia a dia
///      e os Oracles gravam leituras. Todo pagamento vai para o owner.
contract RegistroEnergia {
    /// @notice Quanto o relógio do dispositivo pode estar à frente do bloco.
    uint256 public constant MAX_DESVIO_TIMESTAMP_FUTURO = 5 minutes;
    /// @notice Prazo para a troca de cliente valer sem o aceite do cliente atual.
    uint256 public constant AVISO_TROCA_CLIENTE = 7 days;

    error ApenasOwner();
    /// @notice Chamador não é o owner nem um operador autorizado.
    error ApenasOperador();
    error EnderecoZero();
    error ValorZero();
    /// @notice Medidor inexistente; `getUltimaLeitura` também usa quando o medidor ainda não tem leituras.
    error MedidorInvalido();
    /// @notice O `idDispositivo` já pertence a outro medidor.
    error DispositivoJaRegistrado();
    /// @notice O provisionamento da chave é único por medidor.
    error DispositivoJaProvisionado();
    error ChavePublicaJaRegistrada();
    error MedidorInativo();
    error OracleNaoAutorizado();
    /// @notice Anti-replay: a sequência precisa ser maior que a última aceita.
    error SequenciaNaoCrescente();
    /// @notice Timestamp zero, muito no futuro ou não maior que o último aceito.
    error TimestampInvalido();
    /// @notice Fator de potência acima de 1000 (guardado × 1000).
    error FatorPotenciaInvalido();
    error HashDadosDivergente();
    /// @notice Leitura sem violação depois que a trava foi acionada.
    error ViolacaoJaDetectada();
    error ViolacaoNaoDetectada();
    error MotivoRegularizacaoVazio();
    error ContratoPausado();
    error ClienteNaoAssociado();
    error TarifaNaoDefinida();
    /// @notice Índice inicial maior ou igual ao final, ou final fora do histórico.
    error PeriodoCobrancaInvalido();
    error ContadorEnergiaDiminuiu();
    error ConsumoZero();
    /// @notice O intervalo de leituras já foi cobrado, no todo ou em parte.
    error CobrancaJaExiste();
    error CobrancaInexistente();
    error CobrancaJaPaga();
    error CobrancaJaCancelada();
    error MotivoCancelamentoVazio();
    error NaoClienteDaCobranca();
    error ValorPagamentoIncorreto();
    error TransferenciaPagamentoFalhou();
    /// @notice A cobrança começa antes da entrada do cliente atual, ou seja, cobraria consumo do titular anterior.
    error LeiturasAntesDoCliente();
    /// @notice O vencimento precisa estar no futuro.
    error VencimentoInvalido();
    /// @notice `consumo × tarifa` não cabe em `uint256`.
    error ValorCobrancaExcedido();
    error NaoClienteDoMedidor();
    /// @notice O medidor já tem cliente: trocar exige `proporClienteMedidor` e o aviso.
    error TrocaClienteExigeAviso();
    error SemTrocaClientePendente();
    error AvisoTrocaClienteEmCurso();
    /// @notice A proposta pendente foi substituída depois que o cliente a viu.
    error PropostaAlterada();

    /// @notice Cadastro do medidor e a última leitura aceita, usada nas regras de `registrarLeitura`.
    struct Medidor {
        uint256 id;
        bytes32 idDispositivo;
        bytes32 identidadeDispositivo;
        bytes32 chavePublica; // zero até o Oracle provisionar a chave Ed25519
        bool ativo;
        uint256 registradoEm;
        uint256 versaoFirmware; // só informativa: major * 10000 + minor * 100 + patch
        bool violacaoDetectada;
        uint256 ultimaSequencia;
        uint256 ultimoTimestamp;
        uint256 ultimaEnergiaWh;
    }

    /// @notice Troca de cliente proposta, pública durante `AVISO_TROCA_CLIENTE`. `cliente` zero = nenhuma pendente.
    struct TrocaCliente {
        address cliente;
        uint256 propostaEm;
        uint256 efetivaEm;
    }

    /// @notice Leitura aceita. Inteiros em mV, mA, mW e Wh; `fatorPotencia` × 1000.
    struct Leitura {
        uint256 timestamp;
        uint256 tensaoMv;
        uint256 correnteMa;
        uint256 potenciaAtivaMw;
        uint256 energiaWh;
        uint16 fatorPotencia;
        uint256 sequencia;
        bool violacaoDetectada;
        bytes32 hashDados;
    }

    /// @notice Cobrança entre duas leituras do mesmo medidor, com a tarifa do momento da criação.
    struct Cobranca {
        uint256 id;
        uint256 idMedidor;
        address cliente;
        uint256 inicioPeriodo;
        uint256 fimPeriodo;
        uint256 indiceLeituraInicial;
        uint256 indiceLeituraFinal;
        uint256 consumoWh;
        uint256 tarifaWeiPorWh;
        uint256 valorWei;
        uint256 vencimento;
        bool paga;
        uint256 criadaEm;
        uint256 pagaEm;
        bool cancelada;
    }

    /// @notice Conta da distribuidora: governa o contrato e recebe os pagamentos.
    address public immutable owner;
    /// @notice Bloqueia provisionamento e leituras.
    bool public pausado;
    /// @notice Começa em 1; o id 0 marca medidor inexistente.
    uint256 public proximoIdMedidor = 1;
    /// @notice Começa em 1; o id 0 marca cobrança inexistente.
    uint256 public proximoIdCobranca = 1;
    /// @notice Tarifa vigente, copiada para cada cobrança na criação.
    uint256 public tarifaWeiPorWh;

    mapping(address => bool) public oraclesAutorizados;
    /// @notice Carteira do cliente de cada medidor; zero enquanto não houver cliente.
    mapping(uint256 => address) public clienteDoMedidor;
    mapping(uint256 => Medidor) private medidores;
    mapping(bytes32 => uint256) public medidorDoDispositivo;
    mapping(bytes32 => uint256) public medidorDaChavePublica;
    mapping(uint256 => Leitura[]) private leituras;
    mapping(uint256 => Cobranca) private cobrancas;
    mapping(uint256 => uint256[]) private idsCobrancasDoMedidor;
    mapping(address => uint256[]) private idsCobrancasDoCliente;
    mapping(bytes32 => bool) private periodosCobrados;
    mapping(uint256 => TrocaCliente) private trocasCliente;
    // Maior índice final entre as cobranças não canceladas do medidor. Cobrança que começa nele ou depois não se
    // sobrepõe a nenhuma, então o faturamento normal não precisa varrer as anteriores.
    mapping(uint256 => uint256) private cobradoAteIndice;
    /// @notice Última leitura aceita antes do cliente atual substituir o anterior (0 para o primeiro cliente).
    ///         As cobranças dele começam nesse índice ou depois.
    mapping(uint256 => uint256) public indiceLeituraEntradaCliente;

    // Fica por último porque os testes leem slots privados com vm.load.
    /// @notice Operadores autorizados pelo owner. O owner já é operador e não precisa constar aqui.
    mapping(address => bool) public operadoresAutorizados;

    event MedidorRegistrado(
        uint256 indexed idMedidor, bytes32 indexed idDispositivo, bytes32 identidadeDispositivo, uint256 versaoFirmware
    );
    event MedidorAtivado(uint256 indexed idMedidor);
    /// @notice A partir daqui, leituras e provisionamento do medidor são recusados.
    event MedidorDesativado(uint256 indexed idMedidor);
    event IdentidadeDispositivoAtualizada(uint256 indexed idMedidor, bytes32 identidadeDispositivo);
    event VersaoFirmwareAtualizada(uint256 indexed idMedidor, uint256 versaoFirmware);
    /// @notice Chave Ed25519 do dispositivo gravada pelo Oracle na ativação.
    event DispositivoProvisionado(uint256 indexed idMedidor, bytes32 indexed idDispositivo, bytes32 chavePublica);
    event OracleAutorizado(address indexed oracle);
    /// @notice Emitido mesmo que o endereço não estivesse autorizado.
    event OracleRevogado(address indexed oracle);
    event OperadorAutorizado(address indexed operador);
    /// @notice Emitido mesmo que o endereço não estivesse autorizado.
    event OperadorRevogado(address indexed operador);
    event LeituraRegistrada(
        uint256 indexed idMedidor,
        uint256 indexed sequencia,
        uint256 timestamp,
        bytes32 hashDados,
        bool violacaoDetectada
    );
    /// @notice Delta do contador desde a leitura anterior, em toda leitura aceita (na primeira, energiaAnteriorWh = 0).
    event ResumoEnergiaRegistrado(
        uint256 indexed idMedidor,
        uint256 indexed sequencia,
        uint256 energiaAnteriorWh,
        uint256 energiaWh,
        uint256 consumoWh,
        bool violacaoDetectada
    );
    /// @notice Trava acionada, na primeira vez ou de novo depois de uma regularização.
    event ViolacaoDetectada(uint256 indexed idMedidor, uint256 timestamp);
    /// @notice Trava liberada depois da vistoria. O motivo só fica no evento; as leituras antigas continuam marcadas.
    event ViolacaoRegularizada(uint256 indexed idMedidor, uint256 timestamp, string motivo);
    event ClienteAssociado(uint256 indexed idMedidor, address indexed cliente);
    /// @notice Vale em `efetivaEm`, ou antes se o cliente atual aceitar.
    event TrocaClienteProposta(uint256 indexed idMedidor, address indexed cliente, uint256 efetivaEm);
    event TrocaClienteCancelada(uint256 indexed idMedidor);
    /// @notice Cobranças já criadas mantêm a tarifa anterior.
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
    /// @notice Pagamento em ETH, já repassado ao owner.
    event CobrancaPaga(
        uint256 indexed idCobranca, uint256 indexed idMedidor, address indexed cliente, uint256 valorWei, uint256 pagaEm
    );
    /// @notice O intervalo de leituras volta a poder ser cobrado. Sem estorno: só cobrança não paga é cancelada.
    event CobrancaCancelada(
        uint256 indexed idCobranca,
        uint256 indexed idMedidor,
        address indexed cliente,
        uint256 valorWei,
        uint256 indiceLeituraInicial,
        uint256 indiceLeituraFinal,
        string motivo
    );
    event Pausado(address indexed conta);
    event Retomado(address indexed conta);

    modifier apenasOwner() {
        if (msg.sender != owner) revert ApenasOwner();
        _;
    }

    // Compara o owner primeiro: é imutável e não custa leitura de storage.
    modifier apenasOperador() {
        if (msg.sender != owner && !operadoresAutorizados[msg.sender]) revert ApenasOperador();
        _;
    }

    modifier apenasOracle() {
        if (!oraclesAutorizados[msg.sender]) revert OracleNaoAutorizado();
        _;
    }

    modifier quandoNaoPausado() {
        if (pausado) revert ContratoPausado();
        _;
    }

    constructor() {
        owner = msg.sender;
    }

    /// @notice Pausa o contrato. Sem evento se já estiver pausado.
    function pausar() external apenasOwner {
        if (!pausado) {
            pausado = true;
            emit Pausado(msg.sender);
        }
    }

    /// @notice Retoma o contrato. Sem evento se não estiver pausado.
    function retomar() external apenasOwner {
        if (pausado) {
            pausado = false;
            emit Retomado(msg.sender);
        }
    }

    function autorizarOracle(address oracle) external apenasOwner {
        if (oracle == address(0)) revert EnderecoZero();
        oraclesAutorizados[oracle] = true;
        emit OracleAutorizado(oracle);
    }

    function revogarOracle(address oracle) external apenasOwner {
        if (oracle == address(0)) revert EnderecoZero();
        oraclesAutorizados[oracle] = false;
        emit OracleRevogado(oracle);
    }

    /// @notice Autoriza uma conta (por exemplo, o relayer da API) a fazer o dia a dia da distribuidora.
    /// @dev Só o owner autoriza, então um operador não cria outro. Pausa, Oracles, tarifa e identidade continuam
    ///      com o owner, e o pagamento das cobranças também.
    function autorizarOperador(address operador) external apenasOwner {
        if (operador == address(0)) revert EnderecoZero();
        operadoresAutorizados[operador] = true;
        emit OperadorAutorizado(operador);
    }

    /// @notice A revogação vale da próxima chamada em diante; o que o operador já fez continua.
    function revogarOperador(address operador) external apenasOwner {
        if (operador == address(0)) revert EnderecoZero();
        operadoresAutorizados[operador] = false;
        emit OperadorRevogado(operador);
    }

    /// @notice Registra um medidor ativo, sem chave pública nem cliente.
    /// @param idDispositivo O mesmo do SAN `urn:tcc:dispositivo:<id>` do certificado mTLS.
    /// @param versaoFirmware Só informativa (major * 10000 + minor * 100 + patch); não pode ser zero.
    function registrarMedidor(bytes32 idDispositivo, bytes32 identidadeDispositivo, uint256 versaoFirmware)
        external
        apenasOperador
        returns (uint256 idMedidor)
    {
        if (idDispositivo == bytes32(0) || identidadeDispositivo == bytes32(0) || versaoFirmware == 0) {
            revert ValorZero();
        }
        if (medidorDoDispositivo[idDispositivo] != 0) revert DispositivoJaRegistrado();

        idMedidor = proximoIdMedidor++;
        medidorDoDispositivo[idDispositivo] = idMedidor;
        medidores[idMedidor] = Medidor({
            id: idMedidor,
            idDispositivo: idDispositivo,
            identidadeDispositivo: identidadeDispositivo,
            chavePublica: bytes32(0),
            ativo: true,
            registradoEm: block.timestamp,
            versaoFirmware: versaoFirmware,
            violacaoDetectada: false,
            ultimaSequencia: 0,
            ultimoTimestamp: 0,
            ultimaEnergiaWh: 0
        });

        emit MedidorRegistrado(idMedidor, idDispositivo, identidadeDispositivo, versaoFirmware);
    }

    /// @notice Grava a chave Ed25519 do dispositivo, uma vez por medidor.
    /// @dev O Oracle chama depois de validar o token de ativação, a prova de posse e o CSR. Não existe troca de
    ///      chave: resetar exige um contrato novo.
    function provisionarDispositivo(uint256 idMedidor, bytes32 chavePublica) external apenasOracle quandoNaoPausado {
        Medidor storage medidor = _medidorOuReverte(idMedidor);
        if (!medidor.ativo) revert MedidorInativo();
        if (chavePublica == bytes32(0)) revert ValorZero();
        if (medidor.chavePublica != bytes32(0)) revert DispositivoJaProvisionado();
        if (medidorDaChavePublica[chavePublica] != 0) revert ChavePublicaJaRegistrada();

        medidor.chavePublica = chavePublica;
        medidorDaChavePublica[chavePublica] = idMedidor;
        emit DispositivoProvisionado(idMedidor, medidor.idDispositivo, chavePublica);
    }

    function ativarMedidor(uint256 idMedidor) external apenasOperador {
        _medidorOuReverte(idMedidor).ativo = true;
        emit MedidorAtivado(idMedidor);
    }

    /// @notice Leituras e provisionamento do medidor passam a ser recusados.
    function desativarMedidor(uint256 idMedidor) external apenasOperador {
        _medidorOuReverte(idMedidor).ativo = false;
        emit MedidorDesativado(idMedidor);
    }

    /// @notice Libera a trava de violação depois que a manutenção vistoriou o local.
    /// @dev Não apaga histórico: as leituras gravadas continuam marcadas e os eventos formam a trilha. Nada on-chain
    ///      prova a vistoria, é confiança na distribuidora. Se o dispositivo voltar a acusar violação, a trava volta.
    /// @param motivo Ordem de serviço ou laudo da vistoria; não pode ser vazio e só fica no evento.
    function regularizarViolacao(uint256 idMedidor, string calldata motivo) external apenasOperador {
        Medidor storage medidor = _medidorOuReverte(idMedidor);
        if (!medidor.violacaoDetectada) revert ViolacaoNaoDetectada();
        if (bytes(motivo).length == 0) revert MotivoRegularizacaoVazio();
        medidor.violacaoDetectada = false;
        emit ViolacaoRegularizada(idMedidor, block.timestamp, motivo);
    }

    /// @notice Troca a identidade lógica; `idDispositivo` e a chave pública não mudam.
    function setIdentidadeDispositivo(uint256 idMedidor, bytes32 identidadeDispositivo) external apenasOwner {
        if (identidadeDispositivo == bytes32(0)) revert ValorZero();
        _medidorOuReverte(idMedidor).identidadeDispositivo = identidadeDispositivo;
        emit IdentidadeDispositivoAtualizada(idMedidor, identidadeDispositivo);
    }

    /// @notice Corrige a versão de firmware do cadastro. É só informativa e não afeta as leituras.
    function setVersaoFirmware(uint256 idMedidor, uint256 versaoFirmware) external apenasOperador {
        if (versaoFirmware == 0) revert ValorZero();
        _medidorOuReverte(idMedidor).versaoFirmware = versaoFirmware;
        emit VersaoFirmwareAtualizada(idMedidor, versaoFirmware);
    }

    /// @notice Associa o primeiro cliente do medidor. Repetir o cliente atual não muda nada.
    /// @dev Depois disso a troca passa por `proporClienteMedidor` e pelo aviso, senão a distribuidora poderia
    ///      mandar as cobranças para outra carteira sem o cliente saber.
    function setClienteMedidor(uint256 idMedidor, address cliente) external apenasOperador {
        _medidorOuReverte(idMedidor);
        if (cliente == address(0)) revert EnderecoZero();
        address atual = clienteDoMedidor[idMedidor];
        if (atual != address(0) && atual != cliente) revert TrocaClienteExigeAviso();
        _associarCliente(idMedidor, cliente);
    }

    /// @notice Propõe outro cliente para o medidor, substituindo a proposta pendente se houver.
    /// @dev Vale depois de `AVISO_TROCA_CLIENTE` (`aplicarTrocaCliente`, qualquer conta) ou antes, se o cliente
    ///      atual aceitar (`aceitarTrocaCliente`).
    function proporClienteMedidor(uint256 idMedidor, address cliente) external apenasOperador {
        _medidorOuReverte(idMedidor);
        if (cliente == address(0)) revert EnderecoZero();
        address atual = clienteDoMedidor[idMedidor];
        if (atual == address(0)) revert ClienteNaoAssociado();
        if (cliente == atual) revert TrocaClienteExigeAviso();
        uint256 efetivaEm = block.timestamp + AVISO_TROCA_CLIENTE;
        trocasCliente[idMedidor] = TrocaCliente({cliente: cliente, propostaEm: block.timestamp, efetivaEm: efetivaEm});
        emit TrocaClienteProposta(idMedidor, cliente, efetivaEm);
    }

    /// @notice O cliente atual aceita a troca pendente, que vale na hora.
    /// @param novoCliente A carteira que o cliente viu; se a proposta mudou desde então, reverte.
    function aceitarTrocaCliente(uint256 idMedidor, address novoCliente) external {
        _apenasClienteDoMedidor(idMedidor);
        if (_trocaClientePendente(idMedidor).cliente != novoCliente) revert PropostaAlterada();
        _aplicarTrocaClientePendente(idMedidor);
    }

    /// @notice Aplica a troca pendente depois do aviso. Qualquer conta pode chamar.
    function aplicarTrocaCliente(uint256 idMedidor) external {
        _medidorOuReverte(idMedidor);
        if (block.timestamp < _trocaClientePendente(idMedidor).efetivaEm) revert AvisoTrocaClienteEmCurso();
        _aplicarTrocaClientePendente(idMedidor);
    }

    function cancelarTrocaCliente(uint256 idMedidor) external apenasOperador {
        _medidorOuReverte(idMedidor);
        _trocaClientePendente(idMedidor);
        delete trocasCliente[idMedidor];
        emit TrocaClienteCancelada(idMedidor);
    }

    /// @notice Tarifa das próximas cobranças, em wei por Wh.
    function setTarifa(uint256 weiPorWh) external apenasOwner {
        if (weiPorWh == 0) revert ValorZero();
        tarifaWeiPorWh = weiPorWh;
        emit TarifaAtualizada(weiPorWh);
    }

    /// @notice Cobra o consumo entre duas leituras do medidor: `energiaWh(final) - energiaWh(inicial)`.
    /// @dev O intervalo [inicial, final) não pode se sobrepor a outra cobrança do medidor. Intervalos adjacentes
    ///      ou fora de ordem são aceitos. A tarifa fica congelada na cobrança.
    /// @param vencimento Timestamp no futuro.
    function criarCobranca(
        uint256 idMedidor,
        uint256 indiceLeituraInicial,
        uint256 indiceLeituraFinal,
        uint256 vencimento
    ) external apenasOperador returns (uint256 idCobranca) {
        Cobranca memory cobranca = _montarCobranca(idMedidor, indiceLeituraInicial, indiceLeituraFinal, vencimento);
        bytes32 chavePeriodo = keccak256(abi.encode(idMedidor, indiceLeituraInicial, indiceLeituraFinal));
        if (periodosCobrados[chavePeriodo]) revert CobrancaJaExiste();
        _reverterSePeriodoSobrepoe(idMedidor, indiceLeituraInicial, indiceLeituraFinal);
        if (cobranca.consumoWh > type(uint256).max / cobranca.tarifaWeiPorWh) revert ValorCobrancaExcedido();

        cobranca.id = proximoIdCobranca++;
        cobranca.valorWei = cobranca.consumoWh * cobranca.tarifaWeiPorWh;
        cobranca.criadaEm = block.timestamp;
        idCobranca = cobranca.id;
        cobrancas[idCobranca] = cobranca;
        periodosCobrados[chavePeriodo] = true;
        idsCobrancasDoMedidor[idMedidor].push(idCobranca);
        idsCobrancasDoCliente[cobranca.cliente].push(idCobranca);
        if (indiceLeituraFinal > cobradoAteIndice[idMedidor]) cobradoAteIndice[idMedidor] = indiceLeituraFinal;

        emit CobrancaCriada(
            idCobranca,
            idMedidor,
            cobranca.cliente,
            cobranca.inicioPeriodo,
            cobranca.fimPeriodo,
            cobranca.consumoWh,
            cobranca.tarifaWeiPorWh,
            cobranca.valorWei,
            vencimento
        );
    }

    /// @dev Dois intervalos semiabertos [i, f) se sobrepõem quando inicial < f && i < final; adjacentes só dividem
    ///      a leitura de fronteira. Pagas ou não, as cobranças ativas contam; as canceladas liberaram o intervalo.
    ///      Só quem preenche uma lacuna anterior paga a varredura.
    function _reverterSePeriodoSobrepoe(uint256 idMedidor, uint256 indiceLeituraInicial, uint256 indiceLeituraFinal)
        private
        view
    {
        if (indiceLeituraInicial >= cobradoAteIndice[idMedidor]) return;
        uint256[] storage ids = idsCobrancasDoMedidor[idMedidor];
        // Lido uma vez para não pagar um SLOAD por volta (~100 de gás por cobrança, medido).
        uint256 quantidade = ids.length;
        for (uint256 i = 0; i < quantidade; i++) {
            Cobranca storage existente = cobrancas[ids[i]];
            if (existente.cancelada) continue;
            if (
                indiceLeituraInicial < existente.indiceLeituraFinal
                    && existente.indiceLeituraInicial < indiceLeituraFinal
            ) {
                revert CobrancaJaExiste();
            }
        }
    }

    /// @dev Monta a cobrança a partir das leituras e do estado atual, sem gravar nada.
    function _montarCobranca(
        uint256 idMedidor,
        uint256 indiceLeituraInicial,
        uint256 indiceLeituraFinal,
        uint256 vencimento
    ) private view returns (Cobranca memory cobranca) {
        _medidorOuReverte(idMedidor);
        cobranca.cliente = clienteDoMedidor[idMedidor];
        if (cobranca.cliente == address(0)) revert ClienteNaoAssociado();
        cobranca.tarifaWeiPorWh = tarifaWeiPorWh;
        if (cobranca.tarifaWeiPorWh == 0) revert TarifaNaoDefinida();

        Leitura[] storage leiturasMedidor = leituras[idMedidor];
        if (indiceLeituraInicial >= indiceLeituraFinal || indiceLeituraFinal >= leiturasMedidor.length) {
            revert PeriodoCobrancaInvalido();
        }
        // A cobrança vai para o cliente atual, então não pode pegar consumo de antes da entrada dele.
        if (indiceLeituraInicial < indiceLeituraEntradaCliente[idMedidor]) revert LeiturasAntesDoCliente();
        if (vencimento <= block.timestamp) revert VencimentoInvalido();

        uint256 energiaInicialWh = leiturasMedidor[indiceLeituraInicial].energiaWh;
        uint256 energiaFinalWh = leiturasMedidor[indiceLeituraFinal].energiaWh;
        if (energiaFinalWh < energiaInicialWh) revert ContadorEnergiaDiminuiu();
        cobranca.consumoWh = energiaFinalWh - energiaInicialWh;
        if (cobranca.consumoWh == 0) revert ConsumoZero();

        cobranca.idMedidor = idMedidor;
        cobranca.inicioPeriodo = leiturasMedidor[indiceLeituraInicial].timestamp;
        cobranca.fimPeriodo = leiturasMedidor[indiceLeituraFinal].timestamp;
        cobranca.indiceLeituraInicial = indiceLeituraInicial;
        cobranca.indiceLeituraFinal = indiceLeituraFinal;
        cobranca.vencimento = vencimento;
    }

    /// @notice Paga a cobrança em ETH; o valor vai direto para o owner.
    /// @dev Marca como paga antes da chamada externa (checks-effects-interactions). Se a transferência falhar, o
    ///      revert desfaz tudo.
    function pagarCobranca(uint256 idCobranca) external payable {
        Cobranca storage cobranca = _cobrancaOuReverte(idCobranca);
        if (cobranca.cancelada) revert CobrancaJaCancelada();
        if (cobranca.paga) revert CobrancaJaPaga();
        if (msg.sender != cobranca.cliente) revert NaoClienteDaCobranca();
        if (msg.value != cobranca.valorWei) revert ValorPagamentoIncorreto();

        cobranca.paga = true;
        cobranca.pagaEm = block.timestamp;

        (bool transferiu,) = payable(owner).call{value: msg.value}("");
        if (!transferiu) revert TransferenciaPagamentoFalhou();

        emit CobrancaPaga(idCobranca, cobranca.idMedidor, cobranca.cliente, msg.value, cobranca.pagaEm);
    }

    /// @notice Cancela uma cobrança não paga e libera o intervalo para uma cobrança nova.
    /// @dev Sem estorno: cobrança paga reverte, o ETH já foi para o owner. O registro fica, marcado como cancelado.
    ///      Recalcula `cobradoAteIndice` com as cobranças ativas; a varredura só acontece neste caminho, que é raro.
    /// @param motivo Não pode ser vazio; só fica no evento.
    function cancelarCobranca(uint256 idCobranca, string calldata motivo) external apenasOperador {
        Cobranca storage cobranca = _cobrancaOuReverte(idCobranca);
        if (cobranca.paga) revert CobrancaJaPaga();
        if (cobranca.cancelada) revert CobrancaJaCancelada();
        if (bytes(motivo).length == 0) revert MotivoCancelamentoVazio();

        cobranca.cancelada = true;
        periodosCobrados[
            keccak256(abi.encode(cobranca.idMedidor, cobranca.indiceLeituraInicial, cobranca.indiceLeituraFinal))
        ] = false;

        uint256[] storage ids = idsCobrancasDoMedidor[cobranca.idMedidor];
        uint256 quantidade = ids.length;
        uint256 ativaAte = 0;
        for (uint256 i = 0; i < quantidade; i++) {
            Cobranca storage outra = cobrancas[ids[i]];
            if (!outra.cancelada && outra.indiceLeituraFinal > ativaAte) ativaAte = outra.indiceLeituraFinal;
        }
        cobradoAteIndice[cobranca.idMedidor] = ativaAte;

        emit CobrancaCancelada(
            idCobranca,
            cobranca.idMedidor,
            cobranca.cliente,
            cobranca.valorWei,
            cobranca.indiceLeituraInicial,
            cobranca.indiceLeituraFinal,
            motivo
        );
    }

    /// @notice Grava uma leitura consolidada que o Oracle já validou.
    /// @dev O Oracle confere mTLS e a assinatura Ed25519. Aqui ficam as regras de estado: medidor ativo, sequência
    ///      e timestamp crescentes, fator de potência até 1000, trava de violação, contador que não diminui e
    ///      `hashDados` igual a `calcularHashDados` dos campos.
    /// @param timestamp Segundos Unix, no máximo `MAX_DESVIO_TIMESTAMP_FUTURO` à frente do bloco.
    /// @param energiaWh Contador cumulativo.
    /// @param fatorPotencia × 1000, de 0 a 1000.
    /// @param sequencia Contador persistido no dispositivo.
    /// @param violacaoDetectada Depois de `true`, não volta a `false` sem regularização.
    function registrarLeitura(
        uint256 idMedidor,
        uint256 timestamp,
        uint256 tensaoMv,
        uint256 correnteMa,
        uint256 potenciaAtivaMw,
        uint256 energiaWh,
        uint16 fatorPotencia,
        uint256 sequencia,
        bool violacaoDetectada,
        bytes32 hashDados
    ) external apenasOracle quandoNaoPausado {
        Medidor storage medidor = _medidorOuReverte(idMedidor);
        if (!medidor.ativo) revert MedidorInativo();
        if (sequencia <= medidor.ultimaSequencia) revert SequenciaNaoCrescente();
        if (
            timestamp == 0 || timestamp > block.timestamp + MAX_DESVIO_TIMESTAMP_FUTURO
                || timestamp <= medidor.ultimoTimestamp
        ) {
            revert TimestampInvalido();
        }
        if (fatorPotencia > 1000) revert FatorPotenciaInvalido();
        if (medidor.violacaoDetectada && !violacaoDetectada) revert ViolacaoJaDetectada();
        // Pode repetir (sem consumo), nunca diminuir.
        if (energiaWh < medidor.ultimaEnergiaWh) revert ContadorEnergiaDiminuiu();

        bytes32 hashEsperado = keccak256(
            abi.encode(
                idMedidor,
                timestamp,
                tensaoMv,
                correnteMa,
                potenciaAtivaMw,
                energiaWh,
                fatorPotencia,
                sequencia,
                violacaoDetectada
            )
        );
        if (hashDados != hashEsperado) revert HashDadosDivergente();

        uint256 energiaAnteriorWh = medidor.ultimaEnergiaWh;
        medidor.ultimaSequencia = sequencia;
        medidor.ultimoTimestamp = timestamp;
        medidor.ultimaEnergiaWh = energiaWh;
        if (violacaoDetectada && !medidor.violacaoDetectada) {
            medidor.violacaoDetectada = true;
            emit ViolacaoDetectada(idMedidor, timestamp);
        }

        leituras[idMedidor].push(
            Leitura({
                timestamp: timestamp,
                tensaoMv: tensaoMv,
                correnteMa: correnteMa,
                potenciaAtivaMw: potenciaAtivaMw,
                energiaWh: energiaWh,
                fatorPotencia: fatorPotencia,
                sequencia: sequencia,
                violacaoDetectada: violacaoDetectada,
                hashDados: hashDados
            })
        );

        emit LeituraRegistrada(idMedidor, sequencia, timestamp, hashDados, violacaoDetectada);
        emit ResumoEnergiaRegistrado(
            idMedidor, sequencia, energiaAnteriorWh, energiaWh, energiaWh - energiaAnteriorWh, violacaoDetectada
        );
    }

    function getMedidor(uint256 idMedidor) external view returns (Medidor memory) {
        return _medidorOuReverte(idMedidor);
    }

    /// @notice Troca de cliente pendente; `cliente` zero quando não há.
    function getTrocaCliente(uint256 idMedidor) external view returns (TrocaCliente memory) {
        _medidorOuReverte(idMedidor);
        return trocasCliente[idMedidor];
    }

    function getQuantidadeLeituras(uint256 idMedidor) external view returns (uint256) {
        _medidorOuReverte(idMedidor);
        return leituras[idMedidor].length;
    }

    /// @notice Leitura pelo índice (0 = primeira). Índice fora do histórico reverte com panic 0x32.
    function getLeitura(uint256 idMedidor, uint256 indice) external view returns (Leitura memory) {
        _medidorOuReverte(idMedidor);
        return leituras[idMedidor][indice];
    }

    /// @notice Reverte com `MedidorInvalido` também quando o medidor ainda não tem leituras.
    function getUltimaLeitura(uint256 idMedidor) external view returns (Leitura memory) {
        _medidorOuReverte(idMedidor);
        uint256 quantidade = leituras[idMedidor].length;
        if (quantidade == 0) revert MedidorInvalido();
        return leituras[idMedidor][quantidade - 1];
    }

    /// @notice Última sequência aceita (0 antes da primeira leitura).
    function getUltimaSequencia(uint256 idMedidor) external view returns (uint256) {
        return _medidorOuReverte(idMedidor).ultimaSequencia;
    }

    function getCobranca(uint256 idCobranca) external view returns (Cobranca memory) {
        return _cobrancaOuReverte(idCobranca);
    }

    /// @notice Na ordem de criação.
    function getIdsCobrancasDoMedidor(uint256 idMedidor) external view returns (uint256[] memory) {
        _medidorOuReverte(idMedidor);
        return idsCobrancasDoMedidor[idMedidor];
    }

    /// @notice Na ordem de criação.
    function getIdsCobrancasDoCliente(address cliente) external view returns (uint256[] memory) {
        return idsCobrancasDoCliente[cliente];
    }

    /// @notice O `hashDados` que `registrarLeitura` espera.
    /// @dev Não é o SHA-256 do texto canônico que o dispositivo assina (`docs/protocol/esp32-oracle.md`). A ordem
    ///      dos campos tem que ser a mesma da transação do Oracle.
    function calcularHashDados(
        uint256 idMedidor,
        uint256 timestamp,
        uint256 tensaoMv,
        uint256 correnteMa,
        uint256 potenciaAtivaMw,
        uint256 energiaWh,
        uint16 fatorPotencia,
        uint256 sequencia,
        bool violacaoDetectada
    ) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                idMedidor,
                timestamp,
                tensaoMv,
                correnteMa,
                potenciaAtivaMw,
                energiaWh,
                fatorPotencia,
                sequencia,
                violacaoDetectada
            )
        );
    }

    /// @dev O id 0 marca medidor inexistente.
    function _medidorOuReverte(uint256 idMedidor) internal view returns (Medidor storage medidor) {
        medidor = medidores[idMedidor];
        if (medidor.id == 0) revert MedidorInvalido();
    }

    function _cobrancaOuReverte(uint256 idCobranca) internal view returns (Cobranca storage cobranca) {
        cobranca = cobrancas[idCobranca];
        if (cobranca.id == 0) revert CobrancaInexistente();
    }

    function _apenasClienteDoMedidor(uint256 idMedidor) internal view {
        _medidorOuReverte(idMedidor);
        if (msg.sender != clienteDoMedidor[idMedidor] || msg.sender == address(0)) revert NaoClienteDoMedidor();
    }

    function _trocaClientePendente(uint256 idMedidor) internal view returns (TrocaCliente storage troca) {
        troca = trocasCliente[idMedidor];
        if (troca.cliente == address(0)) revert SemTrocaClientePendente();
    }

    function _aplicarTrocaClientePendente(uint256 idMedidor) internal {
        address cliente = _trocaClientePendente(idMedidor).cliente;
        delete trocasCliente[idMedidor];
        _associarCliente(idMedidor, cliente);
    }

    /// @dev Quando um cliente substitui outro, a última leitura aceita vira a leitura de entrada do novo: o consumo
    ///      de antes é do titular anterior. O primeiro cliente fica com as leituras da instalação (índice 0).
    function _associarCliente(uint256 idMedidor, address cliente) internal {
        address anterior = clienteDoMedidor[idMedidor];
        if (cliente != anterior && anterior != address(0)) {
            uint256 quantidade = leituras[idMedidor].length;
            indiceLeituraEntradaCliente[idMedidor] = quantidade == 0 ? 0 : quantidade - 1;
        }
        clienteDoMedidor[idMedidor] = cliente;
        emit ClienteAssociado(idMedidor, cliente);
    }
}

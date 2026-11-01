# Contrato inteligente `RegistroEnergia`: o que faz, o que armazena e como flui

Revisão do estado **implementado** de `contracts/src/RegistroEnergia.sol` (`v0.28.0`: regras da `v0.24.0` mais o papel de operador, com os nomes em pt-BR da ADR 0012; 782 linhas, 13.475 bytes de runtime, abaixo do limite de 24.576 do EIP-170). Para a concepção original veja `docs/tcc/arquitetura_foundry.md`; para comandos e deploy, `contracts/README.md`. Em caso de divergência, vale o código.

## 1. Papel no sistema

O contrato é a **autoridade final de estado**: registra medidores (com a versão informativa do firmware), identidades, leituras, cobranças e pagamentos, e impõe as regras que o Oracle e os dApps só pré-validam. Ele **não** verifica a assinatura Ed25519 nem o mTLS do dispositivo (o Oracle faz isso fora da cadeia) e não prova nada sobre a medição física.

```text
ESP32 ─(mTLS + Ed25519)─▶ Oracle ─(registrarLeitura / provisionarDispositivo)─▶ RegistroEnergia
                                                         ▲                   ▲
   Distributor ─ API (operador) ─ cadastro, cobranças; carteira do owner ─ tarifa, operadores ┘    │
                          Client (carteira do cliente) ─ aceita transferência, paga cobranças ──┘
```

## 2. Papéis e quem pode chamar o quê

| Papel | Quem é | Como é definido | Pode |
|---|---|---|---|
| **Owner** | Carteira da distribuidora | `immutable`, implantador do contrato (sem transferência) | Governança: pausa, Oracles, **operadores**, `setIdentidadeDispositivo`, tarifa. É operador implícito (pode tudo o que o operador pode). Recebe os pagamentos |
| **Operador** | Conta de serviço (o relayer da API) | `autorizarOperador` / `revogarOperador` (só owner) | `registrarMedidor`, `ativarMedidor`, `desativarMedidor`, `setVersaoFirmware`, `setClienteMedidor`, `proporClienteMedidor`, `cancelarTrocaCliente`, `regularizarViolacao`, `criarCobranca`, `cancelarCobranca`. **Não** pausa, não autoriza Oracles nem operadores, não muda a tarifa |
| **Oracle** | Conta(s) do serviço `services/oracle` | `autorizarOracle` / `revogarOracle` | `provisionarDispositivo`, `registrarLeitura` |
| **Cliente** | Carteira em `clienteDoMedidor[idMedidor]` | `setClienteMedidor` ou troca com aviso | Aceitar a troca de titular do seu medidor, pagar as próprias cobranças |
| **Qualquer conta** | — | — | Ler tudo; `aplicarTrocaCliente` depois do aviso de 7 dias |

Não há outros papéis, upgrade (proxy) nem `selfdestruct`. Perder a chave do owner congela a administração para sempre.

## 3. O que é armazenado

### 3.1 Variáveis e constantes globais

| Item | Tipo | Significado |
|---|---|---|
| `owner` | `address immutable` | Distribuidora |
| `pausado` | `bool` | Bloqueia só `provisionarDispositivo` e `registrarLeitura` |
| `proximoIdMedidor`, `proximoIdCobranca` | `uint256` | Contadores; começam em 1 (0 = inexistente) |
| `tarifaWeiPorWh` | `uint256` | Tarifa vigente; copiada (congelada) em cada cobrança |
| `MAX_DESVIO_TIMESTAMP_FUTURO` | 5 min | Tolerância de relógio do dispositivo à frente do bloco |
| `AVISO_TROCA_CLIENTE` | 7 dias | Aviso antes de trocar o titular sem a anuência dele |

### 3.2 Estruturas

| Struct | Campos | Observações |
|---|---|---|
| `Medidor` | `id`, `idDispositivo`, `identidadeDispositivo`, `chavePublica`, `ativo`, `registradoEm`, `versaoFirmware` (informativa), `violacaoDetectada`, `ultimaSequencia`, `ultimoTimestamp`, `ultimaEnergiaWh` | `chavePublica == 0` = não provisionado. Os três `last*` sustentam a monotonicidade |
| `TrocaCliente` | `cliente`, `propostaEm`, `efetivaEm` | `cliente == 0` = sem troca pendente |
| `Leitura` | `timestamp`, `tensaoMv`, `correnteMa`, `potenciaAtivaMw`, `energiaWh`, `fatorPotencia` (×1000, `uint16`), `sequencia`, `violacaoDetectada`, `hashDados` | Leitura consolidada; inteiros em mili-unidades, sem ponto flutuante |
| `Cobranca` | `id`, `idMedidor`, `cliente`, `inicioPeriodo`, `fimPeriodo`, `indiceLeituraInicial`, `indiceLeituraFinal`, `consumoWh`, `tarifaWeiPorWh`, `valorWei`, `vencimento`, `paga`, `criadaEm`, `pagaEm`, `cancelada` | Tarifa e cliente congelados na criação; `cancelada` só muda por `cancelarCobranca` |

### 3.3 Mapeamentos

| Mapeamento | Chave → valor | Visibilidade |
|---|---|---|
| `oraclesAutorizados` | conta → bool | pública |
| `operadoresAutorizados` | conta → bool (declarado **por último** para não deslocar os *slots* existentes) | pública |
| `meters` | idMedidor → `Medidor` | privada (`getMedidor`) |
| `medidorDoDispositivo` | idDispositivo → idMedidor | pública |
| `medidorDaChavePublica` | chave Ed25519 → idMedidor | pública |
| `clienteDoMedidor` | idMedidor → carteira | pública |
| `indiceLeituraEntradaCliente` | idMedidor → índice da leitura de entrada do titular atual | pública |
| `trocasCliente` | idMedidor → `TrocaCliente` | privada (`getTrocaCliente`) |
| `leituras` | idMedidor → `Leitura[]` (só cresce) | privada (`getLeitura`, `getUltimaLeitura`, `getQuantidadeLeituras`) |
| `bills` | idCobranca → `Cobranca` | privada (`getCobranca`) |
| `idsCobrancasDoMedidor` / `idsCobrancasDoCliente` | idMedidor / carteira → billIds | privada (getters) |
| `periodosCobrados` | `keccak256(idMedidor, início, fim)` → bool (só cobranças ativas; o cancelamento limpa a chave) | privada |
| `cobradoAteIndice` | idMedidor → maior índice final entre as cobranças ativas (recalculado no cancelamento) | privada (otimiza a checagem de sobreposição) |

**Não é armazenado:** firmware (nem binário, nem hash, nem catálogo de versões), dados pessoais (nome, endereço físico, CPF), certificados mTLS, tokens de ativação, leituras brutas de 10 s (só a consolidada por período). Nada é apagado: leituras e cobranças (inclusive as canceladas) ficam para sempre; só a troca de titular pendente é removida ao ser aplicada/cancelada.

## 4. Ciclo de vida e fluxos

### 4.1 Implantação e configuração (owner)

1. `constructor` → `owner = msg.sender`.
2. `autorizarOracle(oracle)`.
3. `autorizarOperador(relayer)`: a conta de serviço da API (`services/api`). O DadosIniciais só faz isso se `ENDERECO_RELAYER` for informado.
4. `setTarifa(weiPorWh)`.

`DadosIniciais.s.sol` monta esse cenário na demonstração.

### 4.2 Medidor: cadastro, provisionamento e instalação

```mermaid
stateDiagram-v2
    [*] --> Registrado: registrarMedidor (owner ou operador)
    Registrado --> Provisionado: provisionarDispositivo (Oracle, chave Ed25519 única, uma vez)
    Registrado --> Registrado: setVersaoFirmware (owner ou operador, corrige a versão informativa)
    Provisionado --> ComCliente: setClienteMedidor (owner ou operador, primeiro cliente)
    ComCliente --> ComCliente: troca de titular só por proposta + aviso de 7 dias
    Registrado --> Inativo: desativarMedidor
    Provisionado --> Inativo: desativarMedidor
    ComCliente --> Inativo: desativarMedidor
    Inativo --> Registrado: ativarMedidor
```

- `registrarMedidor(idDispositivo, identidadeDispositivo, versaoFirmware)`: `idDispositivo` único (é o mesmo do SAN `urn:tcc:dispositivo:<idDispositivo>`); `versaoFirmware` ≠ 0 (versão gravada no dispositivo, `major*10000 + minor*100 + patch`, só informativa); nasce ativo, sem chave nem cliente.
- `provisionarDispositivo(idMedidor, chavePublica)` (Oracle, não pausado): medidor ativo, chave não nula, ainda não provisionado e não usada por outro medidor. **Não existe troca de chave**: reset = contrato novo + limpar a NVS do ESP32.
- `setVersaoFirmware(idMedidor, versão)` (owner ou operador, versão ≠ 0) corrige a versão informada, com ou sem cliente, e emite `VersaoFirmwareAtualizada`. Não há catálogo, hash nem consentimento: a versão nunca condiciona leituras.
- `ativarMedidor`/`desativarMedidor` alternam `ativo` (aparece como "Inativo" no diagrama, mas é só um flag: chave, versão e cliente são mantidos). `setIdentidadeDispositivo` altera só a identidade lógica.
- `regularizarViolacao(idMedidor, motivo)` (owner ou operador): regulariza um medidor com violação registrada depois da vistoria em campo. Exige `violacaoDetectada = true` (`ViolacaoNaoDetectada`) e motivo não vazio (`MotivoRegularizacaoVazio`), zera a trava e emite `ViolacaoRegularizada(idMedidor, timestamp, motivo)`. As leituras já gravadas mantêm `violacaoDetectada = true`; uma nova leitura com `true` aciona a trava de novo.

### 4.3 Leitura consolidada (`registrarLeitura`)

Uma transação por medidor por período (24 h por padrão) mais uma extra imediata em caso de violação. Checagens, nesta ordem:

| # | Regra | Erro |
|---|---|---|
| 1 | Chamador é Oracle autorizado e contrato não pausado | `OracleNaoAutorizado` / `ContratoPausado` |
| 2 | Medidor existe e está ativo | `MedidorInvalido` / `MedidorInativo` |
| 3 | `sequence > ultimaSequencia` (anti-replay) | `SequenciaNaoCrescente` |
| 4 | `0 < timestamp ≤ bloco + 5 min` e `timestamp > ultimoTimestamp` | `TimestampInvalido` |
| 5 | `fatorPotencia ≤ 1000` | `FatorPotenciaInvalido` |
| 6 | Trava de violação: depois de `true`, `false` é rejeitado até o owner regularizar (`regularizarViolacao`) | `ViolacaoJaDetectada` |
| 7 | `energiaWh ≥ ultimaEnergiaWh` (contador cumulativo) | `ContadorEnergiaDiminuiu` |
| 8 | `hashDados == keccak256(abi.encode(idMedidor, timestamp, tensaoMv, correnteMa, potenciaAtivaMw, energiaWh, fatorPotencia, sequence, violacaoDetectada))` | `HashDadosDivergente` |

Se tudo passar: atualiza os `ultima*`/`ultimo*`, aciona a trava (emitindo `ViolacaoDetectada` quando ela passa de `false` para `true`), adiciona a `Leitura` e emite `LeituraRegistrada` + `ResumoEnergiaRegistrado` (com o delta de consumo desde a leitura anterior).

O `hashDados` (keccak256 ABI) é **diferente** do SHA-256 do texto canônico que o ESP32 assina (`docs/protocol/esp32-oracle.md`). O segundo prova a origem para o Oracle; o primeiro só garante que os campos gravados são os que o Oracle enviou.

### 4.4 Versão do firmware (informativa)

O firmware de cada ESP32 é gravado e certificado antes da instalação, e o contrato não controla atualização: não há catálogo, hash, proposta, aprovação, anti-rollback nem relato de código em execução. A versão do cadastro é uma declaração da distribuidora, usada só para consulta e filtros nos dApps; nada garante que o dispositivo realmente a execute (sem atestação do firmware, isso fica fora do que o contrato consegue provar).

O intervalo de envio da leitura consolidada também não está no contrato: é fixo no firmware (`INTERVALO_ENVIO_MS`, 24 h).

### 4.5 Titularidade (cliente do medidor)

```mermaid
flowchart LR
    S[sem cliente] -- setClienteMedidor --> C1[cliente A]
    C1 -- proporClienteMedidor B --> P[troca pendente<br/>efetivaEm = agora + 7 dias]
    P -- A: aceitarTrocaCliente --> C2[cliente B]
    P -- após 7 dias, qualquer conta: aplicarTrocaCliente --> C2
    P -- owner ou operador: cancelarTrocaCliente --> C1
```

- `setClienteMedidor` só define o **primeiro** cliente (ou reafirma o mesmo). Trocar exige aviso público: sem ele, a distribuidora poderia redirecionar as cobranças do medidor para outra carteira sem que o cliente soubesse.
- Ao trocar de titular, `indiceLeituraEntradaCliente` passa a apontar para a última leitura aceita (a "leitura de entrada"). Cobranças do novo titular não podem começar antes dela (`LeiturasAntesDoCliente`).
- Cobranças antigas continuam com o `cliente` original: o titular anterior ainda é quem pode pagá-las.

### 4.6 Tarifa, cobrança e pagamento

```mermaid
sequenceDiagram
    participant D as Distribuidora (owner ou operador)
    participant R as RegistroEnergia
    participant C as Cliente
    D->>R: setTarifa(weiPorWh)
    D->>R: criarCobranca(idMedidor, iInício, iFim, vencimento)
    Note over R: consumo = energiaWh[iFim] − energiaWh[iInício]<br/>valor = consumo × tarifa (congelada)
    R-->>C: CobrancaCriada
    C->>R: pagarCobranca(idCobranca) com msg.value = valorWei
    R->>D: repassa o ETH na mesma transação
    R-->>C: CobrancaPaga
```

`criarCobranca` (owner ou operador) exige:
- medidor com cliente e tarifa definida;
- `iInício < iFim < quantidade de leituras`;
- `iInício ≥ indiceLeituraEntradaCliente`;
- vencimento no futuro;
- consumo > 0;
- intervalo `[iInício, iFim)` sem sobreposição com cobranças ativas do medidor (pagas ou não; canceladas não contam). Intervalos adjacentes, que só compartilham a leitura de fronteira, são aceitos, e lacunas antigas podem ser preenchidas depois;
- `consumo × tarifa` sem overflow.

Caminho comum (cobrar depois do último índice cobrado) tem custo constante; só o preenchimento de lacuna percorre as cobranças do medidor.

`pagarCobranca`: só o `cliente` da cobrança, valor exato, uma vez, e nunca uma cobrança cancelada (`CobrancaJaCancelada`). Marca como paga **antes** de transferir (checks-effects-interactions); se o repasse ao owner falhar, tudo reverte.

**Cancelamento (`cancelarCobranca(idCobranca, motivo)`, owner ou operador).** Corrige uma cobrança criada errada (tarifa, intervalo, vencimento) **antes** do pagamento:
- reverte com `ApenasOwner`, `CobrancaInexistente`, `CobrancaJaPaga` (paga não cancela), `CobrancaJaCancelada` ou `MotivoCancelamentoVazio`;
- marca `Cobranca.cancelada = true` e mantém todo o resto do registro (histórico);
- libera o intervalo: limpa a chave exata em `periodosCobrados`, a varredura de sobreposição passa a ignorar a cobrança e `cobradoAteIndice` é recalculado só com as cobranças ativas (uma leitura por cobrança do medidor, num caminho administrativo raro; em teste Foundry, ~754 mil de gás com 100 cobranças, armazenamento quente). O faturamento normal continua sem varredura;
- emite `CobrancaCancelada(idCobranca, idMedidor, cliente, valorWei, indiceLeituraInicial, indiceLeituraFinal, motivo)`; o motivo fica só no evento.

Depois, o owner cria uma cobrança nova para o mesmo intervalo (novo `idCobranca`, tarifa e vencimento atuais). **Não é estorno:** cobrança paga não pode ser cancelada, porque o ETH já foi repassado ao owner e o contrato não guarda saldo para devolver. Corrigir cobrança paga, restituir valores e contestação pelo cliente ficam fora do escopo (§9).

### 4.7 Pausa, Oracles e operadores

`pause`/`unpause` são idempotentes. A pausa congela só a entrada de dados vindos do campo (provisionamento e leituras). Administração, aceite de transferência, cobrança e pagamento **continuam funcionando**. `revogarOracle` emite evento mesmo para conta que não era Oracle.

`autorizarOperador`/`revogarOperador` (só owner) recusam o endereço zero (`EnderecoZero`) e emitem `OperadorAutorizado`/`OperadorRevogado`; a pausa **não** impede os operadores de trabalhar (cadastro, cobrança e pagamento continuam). Um Oracle não é operador e um operador não é Oracle.

## 5. Funções de leitura (views)

`getMedidor`, `getTrocaCliente`, `getQuantidadeLeituras`, `getLeitura` (índice fora do intervalo → panic `0x32`), `getUltimaLeitura` (sem leituras → `MedidorInvalido`), `getUltimaSequencia`, `getCobranca`, `getIdsCobrancasDoMedidor`, `getIdsCobrancasDoCliente`, `calcularHashDados` (pure), mais os getters automáticos dos itens públicos da §3.

Os dApps não têm backend: montam todas as telas a partir dessas views e dos eventos.

## 6. Eventos (trilha de auditoria)

| Domínio | Eventos |
|---|---|
| Administração | `Pausado`, `Retomado`, `OracleAutorizado`, `OracleRevogado`, `OperadorAutorizado`, `OperadorRevogado`, `TarifaAtualizada` |
| Medidor e identidade | `MedidorRegistrado` (com a versão informativa), `VersaoFirmwareAtualizada`, `MedidorAtivado`, `MedidorDesativado`, `IdentidadeDispositivoAtualizada`, `DispositivoProvisionado` |
| Titularidade | `ClienteAssociado`, `TrocaClienteProposta`, `TrocaClienteCancelada` |
| Leituras | `LeituraRegistrada`, `ResumoEnergiaRegistrado`, `ViolacaoDetectada`, `ViolacaoRegularizada` |
| Cobrança | `CobrancaCriada`, `CobrancaPaga`, `CobrancaCancelada` |

Toda mudança de estado relevante emite evento. O histórico de trocas de titular (propostas, aceites, cancelamentos) existe **só** nos eventos, porque a troca pendente é apagada ao ser aplicada ou cancelada.

## 7. Erros customizados

São 40, todos documentados com NatSpec no contrato. Os mais relevantes por fluxo:

- Acesso: `ApenasOwner`, `ApenasOperador`, `OracleNaoAutorizado`, `NaoClienteDoMedidor`, `NaoClienteDaCobranca`.
- Leitura: `SequenciaNaoCrescente`, `TimestampInvalido`, `ViolacaoJaDetectada` (regularização: `ViolacaoNaoDetectada`, `MotivoRegularizacaoVazio`), `ContadorEnergiaDiminuiu`, `HashDadosDivergente`, `MedidorInativo`, `ContratoPausado`.
- Troca de titular: `TrocaClienteExigeAviso`, `SemTrocaClientePendente`, `AvisoTrocaClienteEmCurso`, `PropostaAlterada`.
- Cobrança: `PeriodoCobrancaInvalido`, `CobrancaJaExiste`, `LeiturasAntesDoCliente`, `ConsumoZero`, `ValorPagamentoIncorreto`, `CobrancaJaPaga`, `CobrancaJaCancelada`, `MotivoCancelamentoVazio`.

O erro `MeterAlreadyRegistered`, que nunca era lançado, saiu da ABI na `v0.28.0`.

## 8. Invariantes garantidas pelo contrato

1. `sequencia` e `timestamp` de cada medidor são estritamente crescentes.
2. `energiaWh` nunca diminui; o consumo de uma cobrança é sempre ≥ 1 Wh.
3. Violação, uma vez `true`, só volta a `false` por `regularizarViolacao` do owner ou de um operador, com motivo registrado em evento; leituras já gravadas nunca perdem a marcação.
4. Cada `idDispositivo` e cada chave Ed25519 pertencem a no máximo um medidor; a chave é definida uma única vez.
5. Com cliente, a carteira só muda após 7 dias de aviso público, ou antes, com o aceite do cliente atual.
6. Nenhum trecho de consumo é cobrado por duas cobranças ativas, e o novo titular não paga consumo do anterior. Cobrança cancelada não pode ser paga e não reserva o intervalo.
7. Tarifa e cliente de uma cobrança não mudam depois de criada; pagamento é exato, único e repassado na mesma transação.
8. Só o owner ou um operador autorizado executa as 10 funções operacionais; só o owner autoriza ou revoga operadores e Oracles, pausa e muda a tarifa. Um operador revogado perde o acesso na chamada seguinte.

Cobertura: `contracts/test/RegistroEnergia.t.sol` (59 testes, positivos e negativos por regra, incluindo fuzz de criar/cancelar/pagar contra um modelo das cobranças ativas), `contracts/test/PapelOperador.t.sol` (20: owner/operador/estranho em cada função delegada, funções só-owner recusam operador, operador não autoriza operador nem age como Oracle, revogação vale na chamada seguinte, `pagarCobranca` ao owner, medição de gás e 3 fuzz) e `contracts/test/CenarioDemonstracao.t.sol` (10). Total: 89. `forge coverage` em `RegistroEnergia.sol`: 99,61% das linhas, 89,55% dos ramos. Rodar: `cd contracts && forge test -vvv`.

## 9. Limitações e observações da revisão

**Confiança e escopo (já conhecidas e documentadas):**
- **Oracle é ponto de confiança.** O contrato não verifica Ed25519 (a EVM não tem precompile para isso). Um Oracle autorizado e comprometido pode gravar leituras falsas que passam em todas as regras de estado, desde que coerentes (sequência, timestamp e energia crescentes).
- **Medição física não é provada:** calibração só de bancada (não metrológica), violação simulada, e versão do firmware apenas informada no cadastro (sem atestação do que o dispositivo executa).
- **Rede controlada pelo operador:** no Anvil, o owner também controla a cadeia (inclusive o tempo e a reorganização). "Imutável" aqui significa "auditável pelo histórico do nó", não consenso descentralizado.
- **Owner imutável e único:** sem transferência, multisig ou recuperação de chave.
- **Operador comprometido:** a chave do relayer é uma chave quente. Ela pode cadastrar, ativar/desativar, associar clientes, criar/cancelar cobranças e **regularizar a violação** (`regularizarViolacao`) até o owner revogá-la. Mitigação: motivo obrigatório em evento público, revogação imediata on-chain, trilha em `operacoes_chain` (`docs/carteiras-e-relayer.md`, `docs/seguranca-portal.md`). Custo de gás: +2.181 por chamada de operador em relação ao owner (`PapelOperador.t.sol::test_ChecagemDeOperadorCustaCercaDeUmaLeituraFria`: 27.662 contra 29.843 em `ativarMedidor`).

**Comportamentos que vale saber (não são bugs, mas afetam a operação):**
- **Cancelamento só de cobrança não paga, sem estorno.** O owner cancela e refatura (§4.6), mas uma cobrança **paga** errada não tem correção on-chain: não há estorno, crédito nem restituição, e o cliente não tem como contestar pelo contrato. O cancelamento é decisão unilateral do owner (o motivo fica no evento, sem aceite do cliente).
- **Vencimento é informativo:** `pagarCobranca` aceita pagamento depois do `vencimento`; não há multa, juros nem bloqueio.
- **`criarCobranca` não exige medidor ativo:** é possível faturar um medidor desativado pelo consumo já registrado.
- **Leituras com violação continuam aceitas:** a trava marca o medidor, mas não bloqueia leituras nem cobranças. A decisão sobre o que fazer fica fora do contrato.
- **Regularização de violação é confiança no owner:** `regularizarViolacao` não prova on-chain que a vistoria aconteceu; o motivo no evento é só a trilha de auditoria. Os dApps exibem a marcação: medidor (Distributor e Client), aviso "Violação registrada" na cobrança individual e em lote, e badge "Violação" na lista de cobranças e na segunda via quando a leitura final do período tem `violacaoDetectada = true`.
- **Datas do período da cobrança vêm do relógio do dispositivo** (`Leitura.timestamp`), limitado a 5 min no futuro e crescente, não do bloco.
- **Armazenamento cresce sem limite** (`leituras`, listas de cobranças). Com 1 leitura/dia por medidor é aceitável para o protótipo. Em escala, o histórico deveria ficar em eventos ou num indexador.
- **`setClienteMedidor` com o mesmo cliente** reemite `ClienteAssociado` sem mudar nada.

Para o roadmap de segurança (proteção das chaves, atestação), veja `docs/seguranca.md`.

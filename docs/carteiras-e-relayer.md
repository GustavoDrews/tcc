# Carteiras de operador, relayer e custódia de chaves

Como o portal passou a operar o contrato **sem que a chave do owner esteja na API, no PostgreSQL, no frontend ou no repositório**. Estado implementado em `contracts/src/RegistroEnergia.sol`, `services/api/src/tcc_api/chain/` e `apps/distributor/src/operations/`.

## 1. Por que o contrato mudou

Antes, o `owner` era `immutable` e **16 funções eram `apenasOwner`**: nenhuma outra conta conseguia cadastrar medidor, associar cliente, faturar ou cancelar. Para o servidor operar, só havia duas saídas: dar a chave do owner à API (poder total: pausar, autorizar Oracles, mudar tarifa) ou criar um papel delegável. Escolhemos o papel de **operador**, de efeito limitado e revogável on-chain.

## 2. O papel de operador no contrato

`mapping(address => bool) public operadoresAutorizados`, declarado **por último** entre as variáveis de estado (não desloca os *slots* existentes), e o modificador:

```solidity
modifier apenasOperador() {
    if (msg.sender != owner && !operadoresAutorizados[msg.sender]) revert ApenasOperador();
    _;
}
```

O owner é **operador implícito**: DadosIniciais, testes antigos e o fluxo antigo continuam funcionando. Só o owner autoriza/revoga operadores (`autorizarOperador`/`revogarOperador`, eventos `OperadorAutorizado`/`OperadorRevogado`, endereço zero recusado): um operador não cria operadores.

### Função a função

| Função | Antes | Agora | Motivo |
|---|---|---|---|
| `pause`, `unpause` | owner | **owner** | Para toda a entrada de dados; delegada, viraria negação de serviço |
| `autorizarOracle`, `revogarOracle` | owner | **owner** | Define quem pode gravar leituras (confiança na medição) |
| `autorizarOperador`, `revogarOperador` (novas) | — | **owner** | Escalada de privilégio: operador não cria operador |
| `setIdentidadeDispositivo` | owner | **owner** | Nenhum fluxo atual a usa; menor privilégio |
| `setTarifa` | owner | **owner** | Parâmetro econômico: com a chave do relayer vazada, o preço não muda |
| `registrarMedidor`, `ativarMedidor`, `desativarMedidor`, `setVersaoFirmware` | owner | **operador** | Fluxo operacional; efeito limitado e reversível pelo owner |
| `setClienteMedidor`, `proporClienteMedidor`, `cancelarTrocaCliente` | owner | **operador** | Titularidade e aviso de 7 dias continuam impostos pelo contrato |
| `criarCobranca`, `cancelarCobranca` | owner | **operador** | Sobreposição, leitura de entrada e tarifa congelada seguem no contrato; só cancela cobrança não paga |
| `regularizarViolacao` | owner | **operador** | Regularização após vistoria. Risco assumido (§6): relayer comprometido poderia limpar a trava; o motivo fica em evento público |
| `aplicarTrocaCliente`, `aceitarTrocaCliente`, `pagarCobranca` | sem restrição de owner | inalterado | `pagarCobranca` continua repassando o valor ao `owner` (teste de regressão) |

Custo: o owner compara com um `immutable` (sem leitura de armazenamento); o operador paga uma leitura a frio de armazenamento. Medido com `forge test` (`contracts/test/PapelOperador.t.sol`, `test_ChecagemDeOperadorCustaCercaDeUmaLeituraFria`): `ativarMedidor` **27.662 gás pelo owner e 29.843 pelo operador (+2.181, uma leitura fria de armazenamento)**. Runtime: 12.687 → 13.489 bytes (limite do EIP-170: 24.576).

## 3. Quem assina o quê

| Chave | Onde fica | Pode |
|---|---|---|
| **Owner** | Carteira externa do titular. **Nunca** na API, no banco, no frontend ou no repositório | Governança (`setTarifa`, autorizar/revogar operador, pausa, Oracles); recebe os pagamentos |
| **Relayer** (conta operacional) | Arquivo de segredo `API_CHAVE_PRIVADA_RELAYER_ARQUIVO` (0400, montado como segredo), só em memória; saldo só para gás | As 10 funções de operador, sob o RBAC da API |
| **Oracle** | Serviço Oracle (inalterado) | `provisionarDispositivo`, `registrarLeitura` |
| Desenvolvimento local | Contas públicas do Anvil (#4 = relayer, #0 = owner/Oracle) | Só desenvolvimento |

Controles do relayer (`chain/cliente.py`, `chain/relayer.py`, `chain/chaves.py`):

- **Assina localmente** e envia **somente** `eth_sendRawTransaction`. Um `ProvedorHttpProtegido` só deixa passar a lista de métodos de leitura mais `eth_sendRawTransaction` (subconjunto da *allowlist* do RPC Gateway) e **recusa lotes**; nunca `eth_sendTransaction`, `eth_accounts` ou personificação (teste verifica as chamadas feitas).
- **Recusa subir** e `readyz` falha se o endereço do relayer for igual a `owner()`: separa as chaves por construção.
- **Simula** com `eth_call` antes de gastar gás; o erro do contrato é decodificado pelo ABI e vira 404/409/422 (ou 503 para `ApenasOperador`/`ContratoPausado`).
- **Um lock consultivo do PostgreSQL** serializa *simular → nonce → assinar → gravar → enviar* (a espera do receipt fica **fora** do lock). O nonce vem de `pending`. A transação assinada (nonce, hash e bytes) é gravada **antes** do envio: reenviar os mesmos bytes é seguro; reassinar duplicaria.
- **Timeout do receipt → `desconhecida`, sem reenvio automático com outra assinatura.** A reconciliação (ao consultar a operação) confere o receipt, reenvia os mesmos bytes ou dá a operação como perdida (`docs/api.md` §3).
- **Chave só por arquivo em produção.** A variável `API_CHAVE_PRIVADA_RELAYER` só vale em desenvolvimento; a API recusa subir em produção com ela.
- **Rede.** Na VPS, `API_URL_RPC` aponta para o **RPC Gateway** (a *allowlist* bloqueia contas desbloqueadas), nunca para o Anvil. No compose local, a API não entra na rede do Anvil: só alcança o gateway e o PostgreSQL, por redes internas.

### Rotação do relayer

1. Gerar a chave nova e colocar o **endereço** novo em uma carteira de operador (tela **Carteiras**).
2. O owner autoriza o endereço novo (assinatura no navegador) e registra a transação.
3. Trocar o arquivo de segredo e reiniciar a API (`readyz` mostra `relayer: ok`).
4. O owner revoga o endereço antigo.

## 4. Gestão de carteiras: o cadastro não autoriza

A tela **Carteiras** (`carteiras.gerenciar`, só Administrador) mostra a conta operacional da API (endereço, se está autorizada no contrato, owner, pausa) e a lista de carteiras cadastradas **com o estado lido do contrato a cada consulta**. A tabela `carteiras` guarda só endereço, rótulo e autor; **autorizar ou revogar é uma transação do owner**.

```mermaid
sequenceDiagram
    participant Adm as Administrador (sessão)
    participant W as Carteira do owner (navegador)
    participant R as RegistroEnergia
    participant A as API
    Adm->>W: Autorizar 0xABC (autorizarOperador)
    W->>R: transação assinada pelo owner (a API nunca vê a chave)
    R-->>W: receipt
    W->>A: POST /governanca/transacoes {hashTransacao}
    A->>R: receipt ok? from == owner()? to == contrato? seletor e argumentos?
    A->>A: operacoes_chain (confirmed, solicitado_por = administrador) + eventos_auditoria
    A-->>Adm: 201
```

A API valida, antes de registrar: transação **minerada com sucesso**, `to` = o contrato, `from` = `owner()`, seletor entre `setTarifa`/`autorizarOperador`/`revogarOperador` e o **evento esperado** (com o mesmo argumento) no receipt; `hash_transacao` único (repetir devolve `200`). Transação de outra conta ou chamada a outra função: `422`.

No navegador (`operations/governanca.ts`): o dApp detecta a carteira, confere a rede e o `owner()`, **avisa se a conta conectada não é o owner**, envia pelo `enviarEscritaRegistro` (simula antes) e só então informa o hash à API. Se a transação foi minerada mas o registro falhou (API fora do ar), o portal mostra um aviso com **Registrar agora**, e a tela Carteiras tem o campo **Registrar transação do owner** para o mesmo fim.

### Rastreabilidade

Cada operação liga **funcionário → pedido → transação**: `operacoes_chain.solicitado_por`, `tipo`, `parametros`, `hash_transacao`, `numero_bloco`, estado e erro, mais um evento de auditoria por transição. Para as transações do owner, o registro prova **quem informou o hash**, não quem controla a chave do owner. O histórico fica na tela **Operações** (Administrador e Gerente veem todas; o Funcionário, só as próprias).

## 5. O que muda para o fluxo de cadastro de medidor e cliente

Nada na regra de negócio. O wizard, o lote de cobranças, as páginas e o dApp do Cliente são os mesmos; mudou só **quem assina e quem autoriza**: o navegador pede à API (`apps/distributor/src/operations/relay.ts`), a API assina como operador, e o dApp confere o receipt no RPC público e devolve o mesmo `ResultadoEscrita` ao wizard. A associação de carteira do cliente continua sendo `setClienteMedidor` (primeiro cliente) ou `proporClienteMedidor` (troca, com aviso de 7 dias), feita pela distribuidora; o dApp do Cliente descobre os medidores lendo o contrato.

## 6. Riscos aceitos e limites

| Risco | Tratamento | Resíduo |
|---|---|---|
| A chave do relayer é uma chave **quente** no servidor | Operador revogável on-chain, sem poder de governança, segredo em arquivo, recusa se igual ao owner, rotação documentada | Quem a roubar opera o contrato até a revogação (inclusive `regularizarViolacao`); todas as ações ficam em eventos públicos |
| Uma carteira autorizada que não é o relayer opera fora da API | A tela avisa; documentação recomenda autorizar só o relayer (e uma reserva) | Depende de disciplina do administrador |
| **A chave do owner já está na VPS** por desenho do protótipo | Esta entrega não a coloca na API nem no banco, mas **não a remove da VPS** | Veja o §7 |
| `pause` continua sendo ferramenta externa do owner | Sem tela nem rota | Resposta a incidente depende de acesso à carteira do owner |

## 7. Divergência registrada: o owner na VPS

Hoje, na VPS, a conta #0 derivada de `ANVIL_MNEMONICO` é **ao mesmo tempo owner, chave do Oracle e conta de deploy** (`docker/scripts/implantar-contrato.sh`, `vps-decidir.sh`). Logo, "owner fora da VPS" **só passa a valer depois de uma migração** em que o deploy seja feito pela carteira do titular (via RPC Gateway), `vps-decidir.sh` conheça um `OWNER_ADDRESS` e o Oracle e o relayer sejam autorizados pelo owner. Esses passos estão descritos em `docs/implantacao-e-migracao.md` e **não foram aplicados**: os scripts de deploy da VPS não foram alterados nesta entrega. O que esta entrega garante: a API, o PostgreSQL, o frontend e o relayer **não têm** a chave do owner e **não alcançam** o Anvil.

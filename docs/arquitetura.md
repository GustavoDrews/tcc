# Arquitetura implementada

Descreve os fluxos **como estão no código** da `v0.28.0` (comportamento da `v0.24.0`, com nomes em pt-BR desde a ADR 0012), depois da remoção da atualização remota de firmware (OTA) por orientação do orientador (2026-10-28): cada ESP32 sai com um firmware gravado e certificado, a versão fica só como campo informativo do cadastro e o intervalo de envio é fixo (24 h). Regras do contrato (aviso de troca de cliente, cobrança só do período do titular, não sobreposição de cobranças) estão em [`contrato-inteligente.md`](contrato-inteligente.md). A proposta original do TCC está em [`tcc/arquitetura_foundry.md`](tcc/arquitetura_foundry.md) e não reflete necessariamente o estado atual. Legenda de estado usada abaixo:

- **Implementado:** existe no código e é coberto por testes automatizados.
- **Validado em hardware:** além disso, exercitado na ESP32 real (com data e método registrados).
- **Pendente:** planejado, não implementado.

## 1. Camadas e responsabilidades

```mermaid
flowchart TB
  subgraph Campo
    S[Sensores ZMPT101B / ZMCT103C] --> F[Firmware ESP32<br/>mede, acumula, assina]
  end
  subgraph Servidor
    O[Oracle<br/>valida e publica]
    A[API do portal<br/>autentica e opera]
    P[(PostgreSQL)]
  end
  subgraph Cadeia
    C[RegistroEnergia<br/>registra e impõe regras]
  end
  subgraph Usuários
    D[Distributor<br/>owner]
    K[Client<br/>cliente]
  end
  F -- leitura assinada, mTLS --> O
  O -- transações --> C
  D -- leituras: JSON-RPC --> C
  D -- login, operações --> A
  A --> P
  A -- transações de operador --> C
  D -- tarifa e operadores: carteira do owner --> C
  K -- leituras e escritas pela carteira --> C
```

| Camada | Faz | Não faz |
|---|---|---|
| Firmware | Mede (ou simula), acumula energia, persiste estado na NVS, assina com Ed25519, autentica por mTLS, consulta a trava de violação | Não se atualiza pela rede; não envia em modo `REAL` sem calibração |
| Oracle | Autentica (mTLS + Ed25519), valida payload, lê a identidade no contrato, calcula `hashDados`, envia transações idempotentes | Não guarda registro off-chain de dispositivos; não emite certificados (assinatura offline) |
| Contrato | Impõe permissões, monotonicidade, trava de violação, aviso público na troca de titular, cobrança e pagamento | Não verifica Ed25519 nem a origem física do dado |
| API do portal | Autentica funcionários (senha, sessão), aplica os perfis, simula e assina as operações do dia a dia com a chave de **operador**, grava operações e auditoria, confere a evidência das transações do owner | Não tem a chave do owner; não espelha medidores, clientes nem cobranças; não é o Oracle |
| dApp Client | Lê o contrato e monta transações assinadas pela carteira do cliente | Não tem backend; verificações de UI não são autorização |
| dApp Distributor | Login, telas por perfil, leitura do contrato pelo RPC; pede as escritas à API; tarifa e operadores na carteira do owner | Não decide permissão: a API e o contrato decidem |

## 2. Ativação do dispositivo

Estado: **implementado** (testes de integração do Oracle; firmware em `test_ativacao`). A ativação completa foi refeita no ESP32-001 ao cadastrá-lo na VPS (2026-10-21 e 2026-10-27; ver [`seguranca.md` §4](seguranca.md#4-estado-da-vps)), mas não há roteiro de validação em hardware registrado no repositório.

```mermaid
sequenceDiagram
  autonumber
  actor Op as Operador
  participant CLI as Oracle CLI
  participant E as ESP32
  participant O as Oracle :3002
  participant C as RegistroEnergia
  participant CA as Client CA (offline)
  Op->>CLI: npm run ativacao:criar -- --id-medidor N
  CLI->>C: getMedidor(N) (ativo, sem chave)
  CLI-->>Op: token de uso único (só o SHA-256 fica gravado)
  Op->>E: serial e:<token>
  E->>E: gera/carrega Ed25519 e P-256; CSR (CN e URI SAN do idDispositivo)
  E->>O: POST /ativacao {idDispositivo, idMedidor, chavePublica, tokenAtivacao, prova, csrTls}
  O->>O: token válido? prova Ed25519 sobre tcc-ativacao-v1 (inclui SHA-256 do CSR); openssl req -verify; SAN
  O->>C: getMedidor(N) e idDispositivo coincide
  O->>C: provisionarDispositivo(N, chavePublica)
  O-->>E: 201 provisionado
  E->>E: estado PROVISIONADO na NVS
  Op->>CA: assinar-csr-cliente.sh (fora do Oracle)
  Op->>E: serial c:<certificado base64>
  E->>E: confere chave e CN; estado TLS_PROVISIONADO
```

Renovação só do certificado: `--apenas-tls` gera um token para um medidor já provisionado; o Oracle exige a mesma chave pública e não chama `provisionarDispositivo` de novo.

## 3. Leitura periódica

Estado: **implementado** (Foundry, Vitest unitário e de integração, `test_agendador`). **Validado em hardware**: o ESP32-001 (medidor 4 na VPS) enviou leituras em modo `REAL` em 2026-10-27 ([`seguranca.md` §4](seguranca.md#4-estado-da-vps)).

```mermaid
sequenceDiagram
  autonumber
  participant E as ESP32
  participant O as Oracle :3001 (mTLS)
  participant C as RegistroEnergia
  loop a cada 5 s
    E->>E: mede, soma energia (checkpoint NVS a cada 5 min)
  end
  Note over E: período venceu (24 h padrão) ou violação nova
  E->>E: reserva sequência na NVS, texto canônico, SHA-256, assinatura Ed25519
  E->>O: POST /leituras (certificado de cliente)
  O->>O: idDispositivo do URI SAN = JSON; lock por dispositivo
  O->>C: medidorDoDispositivo / getMedidor (ativo, provisionado)
  O->>O: verifica Ed25519 com a chave on-chain
  O->>C: reconcilia: sequência já confirmada com o mesmo hashDados?
  alt já registrada
    O-->>E: 200 ja-registrada
  else nova
    O->>C: simula + registrarLeitura(..., hashDados) [bloco pending]
    C->>C: regras: Oracle, ativo, sequência/timestamp, FP, trava, energia, hashDados
    C-->>O: receipt (LeituraRegistrada, ResumoEnergiaRegistrado)
    O-->>E: 201 registrada
  end
  Note over E,O: 502/504 → ESP32 reenvia o mesmo payload; 409/422 → descarta
```

Detalhes de serialização e códigos: [`protocol/esp32-oracle.md`](protocol/esp32-oracle.md).

## 4. Consulta da trava de violação

Estado: **implementado** (integração do Oracle, `test_agendador`).

```mermaid
sequenceDiagram
  autonumber
  actor Dist as Distribuidora
  participant C as RegistroEnergia
  participant E as ESP32
  participant O as Oracle :3001
  Dist->>C: regularizarViolacao(idMedidor, motivo) após vistoria
  loop a cada 5 min (ou comando serial o)
    E->>O: POST /config-dispositivo {} (mTLS; o corpo é descartado)
    O->>C: getMedidor
    O-->>E: 200 {idMedidor, violacaoDetectada}
  end
  Note over E: violacaoDetectada = false e trava local confirmada → o ESP32 limpa a trava e volta a relatar o sensor
```

O endpoint só lê o contrato: não há versão alvo, hash de firmware nem período de envio. Firmwares anteriores à `2.0.0` usam as rotas e os campos em inglês do protocolo 1 e não falam com este Oracle (ADR 0012).

## 5. Cobrança e pagamento

Estado: **implementado** (Foundry, testes dos dApps e integração com Anvil).

```mermaid
sequenceDiagram
  autonumber
  actor Dist as Distribuidora (owner)
  actor Cli as Cliente
  participant C as RegistroEnergia
  Dist->>C: setTarifa(weiPorWh)
  Dist->>C: criarCobranca(idMedidor, início, fim, vencimento)
  C->>C: consumo = energiaWh(fim) − energiaWh(início); tarifa congelada
  C-->>Dist: CobrancaCriada
  Cli->>C: pagarCobranca(idCobranca) com msg.value = valorWei
  C->>C: marca paga e transfere ao owner (revert desfaz tudo)
  C-->>Cli: CobrancaPaga
```

Antes do pagamento, o owner pode cancelar uma cobrança errada com `cancelarCobranca(idCobranca, motivo)` (ação "Cancelar" na página de cobranças do Distributor). O registro fica marcado como cancelado, `pagarCobranca` passa a reverter e o mesmo intervalo de leituras pode receber uma cobrança nova. Cobrança paga não é cancelável: não há estorno (detalhes em [`contrato-inteligente.md`](contrato-inteligente.md) §4.6).

```mermaid
stateDiagram-v2
  [*] --> EmAberto: criarCobranca
  EmAberto --> Paga: pagarCobranca (cliente, valor exato)
  EmAberto --> Cancelada: cancelarCobranca (owner, motivo no evento)
  Paga --> [*]
  Cancelada --> [*]
```

"Vencida" é só exibição nos dApps (`vencimento` passado); on-chain a cobrança continua em aberto e pagável.

A cotação ETH/BRL exibida nos dApps é só informativa e não participa do cálculo.

## 6. Máquinas de estados

### Medidor (on-chain)

```mermaid
stateDiagram-v2
  [*] --> Registrado: registrarMedidor (com a versão informativa do firmware; ativo, sem chave)
  Registrado --> Provisionado: provisionarDispositivo (Oracle, uma vez)
  Provisionado --> ComCliente: setClienteMedidor
  ComCliente --> ComCliente: troca de titular (proposta + aviso de 7 dias)
  Registrado --> Inativo: desativarMedidor
  Provisionado --> Inativo: desativarMedidor
  ComCliente --> Inativo: desativarMedidor
  Inativo --> [*]: ativarMedidor devolve ao estado anterior
```

Leituras só são aceitas com medidor ativo e chave provisionada (a versão do firmware, informada no `registrarMedidor`, não entra na decisão). O diagrama é uma simplificação: `ativo`, `chavePublica` e `clienteDoMedidor` são campos independentes, e a ordem acima é a do fluxo normal (DadosIniciais e dApp).

### Violação (trava)

```mermaid
stateDiagram-v2
  [*] --> Normal
  Normal --> Detectada: leitura com violacaoDetectada = true (evento ViolacaoDetectada)
  Detectada --> Detectada: leituras seguintes precisam manter true
  Detectada --> Normal: regularizarViolacao(idMedidor, motivo) pelo owner após vistoria (evento ViolacaoRegularizada)
  note right of Detectada: false depois de true reverte ViolacaoJaDetectada
```

Regularização: a distribuidora vistoria o medidor e chama `regularizarViolacao` no dApp (motivo obrigatório, gravado no evento). O ESP32 vê `violacaoDetectada: false` no próximo `/config-dispositivo` (até 5 min; o reboot antecipa) e limpa a trava local da NVS; se o sensor ainda indicar violação, uma nova leitura com `true` trava o medidor de novo. Leituras antigas mantêm a marcação.

Hoje a detecção vem de um simulador acionado pela serial (`t`); não há sensor físico (**pendente**).

### Provisionamento no firmware (NVS)

```mermaid
stateDiagram-v2
  [*] --> NAO_PROVISIONADO
  NAO_PROVISIONADO --> PROVISIONADO: 201 em POST /ativacao
  PROVISIONADO --> TLS_PROVISIONADO: certificado importado (c:...)
  TLS_PROVISIONADO --> TLS_PROVISIONADO: boots seguintes
```

Leituras e a consulta da trava de violação só ocorrem em `TLS_PROVISIONADO`.

### Troca de titular (on-chain)

```mermaid
stateDiagram-v2
  [*] --> Pendente: proporClienteMedidor (owner)
  Pendente --> Aplicada: aceitarTrocaCliente (cliente atual)
  Pendente --> Aplicada: aplicarTrocaCliente (após 7 dias, qualquer conta)
  Pendente --> Cancelada: cancelarTrocaCliente (owner)
  Pendente --> Pendente: nova proposta substitui a anterior (aceite da antiga reverte com PropostaAlterada)
```

## 6.1 Portal da distribuidora: login e operação pelo relayer

Estado **implementado** na branch `feat/autenticacao-distribuidora` (não mesclada nem implantada). Detalhes: `docs/autenticacao-rbac.md`, `docs/api.md`, `docs/carteiras-e-relayer.md`.

```mermaid
sequenceDiagram
    participant U as Funcionário (navegador)
    participant A as API
    participant D as PostgreSQL
    participant G as RPC Gateway
    participant R as RegistroEnergia
    U->>A: POST /autenticacao/entrar {usuário, senha}
    A->>D: limite de tentativas; busca; Argon2id (hash fictício se o usuário não existe)
    A->>D: cria a sessão (só o SHA-256 do token)
    A-->>U: cookie HttpOnly + permissões + tokenCsrf
    U->>A: POST /medidores (cookie, X-CSRF-Token, Origin, Idempotency-Key)
    A->>D: sessão válida? permissão medidores.registrar? operacoes_chain = pendente
    A->>G: eth_call (simulação)
    G->>R: simula registrarMedidor
    A->>A: assina com a chave do operador (nonce de pending; trava consultiva)
    A->>D: grava nonce, hash e bytes assinados
    A->>G: eth_sendRawTransaction
    G->>R: registrarMedidor (msg.sender = operador autorizado)
    A->>G: receipt
    A->>D: confirmada + evento de auditoria
    A-->>U: 201 {hashTransacao, resultado.idMedidor}
    U->>G: confere o receipt (RPC público) e segue o fluxo do wizard
```

Falha parcial: se o receipt não chega a tempo, a operação fica `desconhecida` (202) e **nunca** é reassinada; `GET /operacoes/{id}` confere o receipt ou reenvia os mesmos bytes. A governança (tarifa, autorizar/revogar operador) é assinada na carteira do owner e a API só confere a evidência (`POST /governanca/transacoes`).

Máquina de estados de uma operação:

```mermaid
stateDiagram-v2
  [*] --> pendente: pedido aceito
  pendente --> falhou: simulação recusada (erroContrato)
  pendente --> enviada: assinada e enviada
  enviada --> confirmada: receipt com sucesso
  enviada --> falhou: revertida / perdida (descartada, chain_reiniciada)
  enviada --> desconhecida: sem receipt a tempo
  desconhecida --> confirmada: reconciliação encontra o receipt
  desconhecida --> falhou: perdida
```

**Fora do escopo desta entrega (futuro, sem especificação):** configuração de Wi-Fi dos medidores pelo cliente. O mecanismo atual (rede compilada no firmware) não mudou, e o dApp Client também não.

## 7. Persistência

| Onde | O quê |
|---|---|
| Contrato | Medidores (com a versão informativa do firmware), chaves públicas, Oracles e operadores, troca de titular pendente, leituras, cobranças (histórico nunca apagado) |
| PostgreSQL (API) | Usuários (hash Argon2id), sessões (SHA-256 do token), rótulos de carteiras, operações pedidas (`operacoes_chain`) e auditoria *append-only*; **não** espelha dados do contrato |
| NVS `identidade` | Par Ed25519 e estado de provisionamento |
| NVS `identidadetls` | Chave P-256 (PEM) e certificado de cliente |
| NVS `energia` | Sequência, checkpoint do contador (mWh), último envio, notificação de violação |
| Oracle (`data/`) | Hashes dos tokens de ativação e CSRs recebidos; nenhum dado de leitura |
| Anvil (volume) | Estado da chain na VPS (`anvil-state/`); recriado a cada `subir.sh` local |

Os nomes de namespaces e chaves NVS são estado de dispositivos já gravados: renomeá-los faz o dispositivo perder chaves e contadores. A `2.0.0` renomeou todos (ADR 0012) e por isso exige apagar a flash e refazer a ativação.

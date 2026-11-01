# Testes: estratégia, comandos, resultados e adaptações

Registro dos testes da entrega "autenticação, perfis, API e relayer". Todos os números abaixo vêm de execuções reais em **2026-10-29** (máquina local, Anvil e PostgreSQL efêmeros). O que **não** foi executado está dito em §8. A §11 registra a execução da `v0.28.0` (nomes em pt-BR, 2026-11-01). As §4 a §10 são registros de execuções anteriores: os nomes de arquivos e identificadores que apontam para código vivo foram atualizados, mas números, resultados e textos de log são os daquela execução (correspondência na [ADR 0012](adr/0012-identificadores-em-portugues.md)).

## 1. Estratégia

| Nível | O que cobre | Onde |
|---|---|---|
| Unitário | Regras puras: Argon2id, sessão/CSRF/origem, matriz RBAC, configuração *fail-fast*, validação de entradas, redação de logs, evidência de governança, *guarda* do provedor RPC | `services/api/tests/unit`, Vitest do dApp |
| Integração | PostgreSQL **real** e Anvil **real**: migrações, login e sessão, usuários, matriz de rotas × atores, relayer, idempotência, governança, `readyz` | `services/api/tests/integration`, `*.integration.test.*` dos dApps e do Oracle |
| Contrato | Regras on-chain, positivas e negativas, fuzz | `contracts/test` (Foundry) |
| Regressão | Cliente, Oracle, RPC Gateway e testes antigos do Distributor (wizard, lote, cancelamento, violação, cotação) rodam **sem alteração de código** | suítes existentes |
| Documentação | A matriz RBAC e o OpenAPI versionados não podem divergir do código | `tests/unit/test_docs_sincronia.py`, `test_dados_dapp.py` |
| Manual ponta a ponta | Pilha Docker real (nginx, API, PostgreSQL, gateway, Anvil) | §6 |

Regras: nenhum teste foi apagado para esconder falha; toda remoção ou adaptação está justificada em §7. Não há testes de OTA nem de Wi-Fi (fora do escopo).

## 2. Isolamento (para não encostar em dados reais)

- **Banco:** `TESTE_URL_BANCO` é obrigatório, **sem valor padrão**; o nome do banco precisa terminar em `_test`, o host ser local e o driver `postgresql+psycopg` (`tests/suporte.py`). Os testes **nunca** leem `API_URL_BANCO`. Cada teste ganha um banco novo, clonado de um modelo já migrado, e removido no fim. Sem a variável, a suíte **falha** (nunca aparece como "pulada").
- **Cadeia:** `TESTE_URL_RPC_ANVIL` é obrigatório e **rejeita a porta 8545** (a do nó de desenvolvimento). Cada suíte usa um Anvil efêmero em outra porta e implanta o próprio contrato a partir de `contracts/out`.
- Dois testes antigos caem em `http://127.0.0.1:8545` se a variável de RPC faltar: `apps/client/src/blockchain/anvil.integration.test.ts:23` e `apps/distributor/src/blockchain/anvil.integration.test.ts:16`; rode **sempre** com a variável explícita. Correção sugerida, separada: falhar em vez de usar 8545. O do Oracle (`services/oracle/test/integracao.test.ts`) já falha sem `ORACLE_URL_RPC` desde a `v0.28.0`.

## 3. Comandos

```sh
# Contratos
cd contracts && forge fmt --check && forge build --sizes && forge test -vvv
cd contracts && forge coverage --report summary

# API (PostgreSQL efêmero e Anvil fora da 8545)
PG_PASS="$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')"   # senha descartável, só desta execução
docker run -d --rm --name tcc-api-test-pg -e POSTGRES_PASSWORD="$PG_PASS" -e POSTGRES_DB=tcc_api_test -p 127.0.0.1:55432:5432 postgres:18
anvil --port 18545 --silent &
cd services/api && uv sync --frozen
uv run ruff check . && uv run ruff format --check . && uv run mypy src
uv run pytest tests/unit -q                               # sem banco nem cadeia
TESTE_URL_BANCO="postgresql+psycopg://postgres:$PG_PASS@127.0.0.1:55432/tcc_api_test" \
TESTE_URL_RPC_ANVIL=http://127.0.0.1:18545 \
  uv run pytest -q --cov=tcc_api --cov-report=term-missing

# Distributor / Client (unitários; integração contra um Anvil efêmero com implantação + dados iniciais)
cd apps/distributor && npm test && npx tsc --noEmit && npm run build
cd contracts && URL_RPC=http://127.0.0.1:18546 ARQUIVO_SAIDA=/tmp/r.env sh ../docker/scripts/implantar-contrato.sh
cd apps/distributor && VITE_URL_RPC_ANVIL=http://127.0.0.1:18546 VITE_ENDERECO_REGISTRO_ENERGIA=<endereço implantado> npm run test:integracao

# Oracle e RPC Gateway
cd services/oracle && npm run typecheck && npm test && ORACLE_URL_RPC=http://127.0.0.1:18548 npm run test:integracao
cd docker/rpc-gateway && npm test

# Compose (sem subir nada)
docker compose -f compose.yaml -f compose.api.yaml config -q
docker build -f services/api/Dockerfile -t tcc-api:local . && docker run --rm tcc-api:local python -c "import tcc_api.main"
```

O CI roda a API no job `api` (PostgreSQL como *service container* e Anvil na 18545) e valida o overlay e a imagem no job `docker`.

## 4. Resultados

| Suíte | Antes (baseline, antes de qualquer mudança) | Depois |
|---|---|---|
| Contratos (Foundry) | 68 passaram (RegistroEnergia 59 + DemoScenario 9) | **89 passaram** (RegistroEnergia 59 + DemoScenario 10 + OperatorRole 20); `forge fmt --check` ok |
| API Python | — (componente novo) | **499 passaram** (175 unitários + 324 de integração); ruff, `ruff format --check` e `mypy --strict` limpos |
| Distributor, unitários | 18 arquivos, 199 testes | **28 arquivos, 294 testes**; `tsc --noEmit` e `npm run build` ok |
| Distributor, integração (Anvil) | 6 arquivos, 15 testes | 6 arquivos, 15 testes (iguais) |
| Cliente, unitários + build | 20 arquivos, 148 testes | 20 arquivos, 148 testes (iguais) |
| Cliente, integração (Anvil) | 7 arquivos, 17 testes | 7 arquivos, 17 testes (iguais) |
| Oracle, unitários | 8 arquivos, 44 testes | 8 arquivos, 44 testes (iguais) |
| Oracle, integração (Anvil) | 26 testes | 26 testes (iguais) |
| RPC Gateway | 9 testes | 9 testes (iguais) |
| Firmware | não executado | **não executado** (nenhum arquivo de `firmware/` foi alterado) |

Na etapa de autenticação, `git diff --stat -- apps/client services/oracle/src firmware` estava **vazio**: o dApp do Cliente, o Oracle e o firmware não mudaram (o redesenho posterior alterou o Cliente; ver §9).

Detalhes dos testes novos do Distributor (+95): `App.test.tsx` reescrito (26), `Usuarios` (10), `Carteiras` (10), `Operacoes` (5), `Auditoria` (5), `permissoes` (7), `relay` (22), `erros` (4), `registro` (1, movido) e as 31 do login/sessão (`api.test.ts`, `sessao.test.tsx`, `Login.test.tsx`), menos os removidos de §7.

## 5. Cobertura (medida onde há ferramenta)

| Componente | Resultado | Método |
|---|---|---|
| API Python | **96%** das instruções (2.009 instruções, 88 não cobertas) | `pytest --cov=tcc_api` sobre unitários + integração. Menores: `services/governanca.py` 80%, `services/operacoes.py` 84% (ramos de reconciliação por tempo e de falha de rede do RPC), `chain/abi.py` 82% |
| `RegistroEnergia.sol` | 99,61% das linhas (255/256), 97,64% das instruções, **89,55% dos ramos (60/67)**, 100% das funções (47/47) | `forge coverage --report summary` (o `forge coverage` desliga o otimizador e pode divergir levemente do build normal) |
| Distributor / Client | **não medida** | O Vitest do repositório não tem o plugin de cobertura instalado; não foi adicionado nesta entrega. Não há número |

Cobertura alta não prova ausência de erro: ela diz o que foi executado, não o que foi afirmado.

## 6. Verificação manual ponta a ponta (pilha Docker real)

Executada em um projeto Compose **isolado** (`tcc-e2e`, sem portas de host além de uma para o nginx; o Anvil nativo da 8545 e o projeto `tcc` do desenvolvedor não foram tocados), com o mesmo `compose.yaml` + `compose.api.yaml` do `subir.sh`: Anvil, PostgreSQL 18, implantação + dados iniciais (com o relayer autorizado), migração como job, API, RPC Gateway e o nginx do distributor. O administrador foi criado pelo CLI real, em um pseudoterminal. Resultados observados:

| Verificação | Resultado |
|---|---|
| Papéis do banco criados pelo script de inicialização; migração rodada pelo papel **não** superusuário | `tcc_migrator` e `tcc_app` sem superusuário; 6 tabelas + `alembic_version` pertencem ao migrador; revisão `0001` |
| `readyz` da API no container | `200`: banco, migrações, papel, RPC (via gateway), contrato e relayer `ok` |
| Portal pelo nginx; `/api/v1/auth/me` anônimo | `200` (página) e `401` |
| Login com `Origin` exato; `X-Forwarded-For` forjado (`1.2.3.4`) | `200`; cookie `HttpOnly`; **o IP gravado na auditoria foi o do socket (`172.19.0.1`)**, não o forjado |
| Escrita anônima / sem CSRF / `Origin` de outro site | `401` / `403` / `403` |
| `POST /medidores` pelo relayer, repetido com a mesma `Idempotency-Key` | `201` e depois `200`, **mesma operação e mesmo hash**; `proximoIdMedidor` 4 → 5 (uma transação só); `enderecoAssinante` = relayer |
| Rede da API | Não resolve o nome `anvil`; pelo gateway, `eth_chainId` responde, `eth_accounts` e `eth_sendTransaction` são bloqueados |
| Owner (chave pública de desenvolvimento) revoga o relayer on-chain | A próxima operação responde `503 relayer_nao_autorizado` (`erroContrato: ApenasOperador`); `readyz` passa a `503` com `relayer: nao_autorizado` |
| `POST /governanca/transacoes` com o hash da revogação e da reautorização | `201` cada; repetir o hash: `200` (sem duplicar) |
| Transação de uma conta que não é o owner | `422 transacao_nao_suportada` |
| Relayer reautorizado | Volta a operar (`201`) |

**Limites desta verificação:** foi feita por `curl`, não por um navegador; a interface foi coberta pelos testes de componente (jsdom). O E2E não roda no CI. A construção do frontend contra um Anvil real (wizard com a API) não foi exercitada num navegador.

Um **defeito real foi encontrado** por esta verificação e corrigido: dentro da imagem Docker, `config.py` calculava o caminho padrão do ABI com `parents[4]`, que não existe em `/app/src/tcc_api`, e o processo caía no *import*. Agora o cálculo é tolerante (`caminho_abi_padrao`) e há teste unitário e uma verificação no CI (`docker run … python -c "import tcc_api.main"`).

## 7. Testes adaptados e removidos (com justificativa)

| Arquivo / teste | Ação | Motivo | Substituição / impacto |
|---|---|---|---|
| `apps/distributor/src/App.test.tsx` (21 testes) | **Reescrito** (26 testes) | O portal deixou de ser liberado pela carteira conectada (decisão aprovada): login e senha, perfis e escritas pela API | Grupos de **acesso** viraram sessão e perfis; **rotas**, **filtros** e a **lâmpada de tema** foram mantidos; novos: escritas pela API, governança pela carteira do owner |
| `App.test.tsx`: "respostas atrasadas" (6) e "transações durante troca de conta" (2) | **Removidos** | Cobriam troca de conta/rede da carteira e o `owner()` como porta de entrada, que não existem mais no fluxo principal | A corrida que ainda existe (cargas concorrentes do contrato, inclusive o duplo *effect* do StrictMode; logout durante a carga) tem testes próprios. A troca de conta aparece só na governança, onde a conta é lida na hora de assinar (`App.test.tsx`, "carteira que não é a do owner...") |
| `blockchain/access.test.ts` (5) | **Removido**; o caso de `verificarAcessoAdministrador` foi **movido** para `blockchain/registro.test.ts` | `resolveAccess`/`accessKey`/`ownerCheck` só existiam para a máquina de estados do portal por carteira | Sem comportamento descoberto: a checagem de rede/contrato permanece e continua testada |
| `blockchain/carteira.test.ts`: "acompanha accountsChanged..." | **Substituído** por "reconhece o owner só na rede esperada..." | `aplicarContasAlteradas` só servia ao portal por carteira | `isCarteiraOwner` (usado na governança) segue testado |
| `components/AccessGate.tsx` e `SubmittedTransactions.tsx` | Código removido (sem testes próprios) | Telas do portal por carteira e acompanhamento de transações de outra conta | Cobertos pelos grupos acima, que também foram removidos |
| `billing/cancelamento.integration.test.tsx`, `meters/cadastro.integration.test.ts`, `meters/violacao.integration.test.ts` | **Adaptados** (`ApenasOwner` → `ApenasOperador` e a mensagem correspondente) | O contrato passou a recusar a conta sem permissão com `ApenasOperador` nas 10 funções de operador | Mesmo cenário, nova regra; o erro `ApenasOwner` continua nas funções só-owner |
| `contracts/test/RegistroEnergia.t.sol` (8 expectativas) e `CenarioDemonstracao.t.sol` (3) | **Adaptados** (`ApenasOwner` → `ApenasOperador`) nas funções delegadas | Idem | `ApenasOwner` permanece em `setTarifa` e nas demais só-owner; 20 testes novos em `PapelOperador.t.sol` |

Nenhum teste foi removido sem substituição de cobertura equivalente ou sem a funcionalidade correspondente ter sido removida.

## 9. Redesign dos dApps (acabamento visual, responsividade e textos)

Escopo: só apresentação e acessibilidade (tokens, motion, responsividade, textos, teclado/foco), nos dois dApps e no `@tcc/ui`; nenhuma regra de negócio, chamada ao contrato ou à API foi alterada. Esta seção também corrige o §4: nesta branch o dApp do Cliente **foi** alterado (pedido explícito do redesenho).

| Verificação | Resultado (execução real nesta branch) |
|---|---|
| Distributor, unitários + `tsc` + build | 30 arquivos, **358 testes** passaram (294 antes + 60 da guarda de contraste + 4 de acabamento); build ok |
| Cliente, unitários + `tsc` + build | 22 arquivos, **212 testes** passaram (148 antes + os mesmos 64); build ok |
| Cliente, integração (Anvil efêmero, porta 18546) | 7 arquivos, 17 testes passaram |
| Distributor, integração (Anvil efêmero, porta 18546, recém-semeado) | 6 arquivos, 15 testes passaram. Numa primeira execução, depois da suíte do Cliente no mesmo Anvil semeado, 1 teste falhou por contagem de cobranças (13 em vez de 12): efeito do estado compartilhado entre suítes, não do código; com o Anvil recém-semeado passou |
| Contraste (WCAG 2.1) | `packages/ui/src/contraste.test.ts`: 30 pares de tokens × 2 temas (texto ≥ 4,5:1; bordas de controle, gráfico e foco ≥ 3:1) |
| Verificação visual | Chromium headless contra o Vite: Cliente (boas-vindas, 390 e 1280 px) e Distributor (login e portal com **API simulada por um stub descartável**, 390/768/1280 px, tema claro e escuro, menu em gaveta aberto). Sem rolagem horizontal da página nas capturas feitas |

**Mudanças de testes:** só asserts de texto atualizados junto com os textos reescritos (plurais sem `(s)`, "Confirmar transferência", "Operações que o portal vai registrar", "3 dias e 2 h", "Use o formato 1.2.3", "Leitura inicial/final" no CSV de consumo, "Nº" no lugar de "Seq."). Nenhum teste foi removido.

**Limites:** o Cliente conectado a uma carteira (Início, Consumo, Cobranças, Medidor, Registros, Segunda via) **não** foi capturado num navegador, porque não há extensão de carteira no Chromium headless; foi coberto por testes de componente e leitura do CSS. As telas autenticadas do Distributor foram vistas com API simulada, não com a API real. Não houve medição de leitor de tela, zoom de 200 % nem gravação de movimento em câmera lenta.

## 10. Dicas contextuais (`Dica`)

Escopo: só interface. Componente novo `Dica` no `@tcc/ui` (prop `info` em `Campo`, `Metrica`, `Secao`, `ListaChaveValor` e colunas do `TabelaDados`), dicas nos dois dApps e rótulos/hints mais curtos. Nenhuma regra de negócio, permissão, chamada à API ou ao contrato foi alterada.

| Verificação | Resultado (execução real nesta branch) |
|---|---|
| `packages/ui/src/dica.test.tsx` (roda nos dois apps) | 9 testes: posição (acima, vira para baixo, limite da tela), mouse com atraso, teclado (foco, Esc, saída do foco), toque (alterna, toque fora), uma dica por vez, Esc dentro de `Dialogo` fecha só a dica, nome acessível de campo/título preservado |
| Distributor, unitários + `tsc` + build | 31 arquivos, **369 testes** passaram (358 + 9 do `Dica` + 1 do cadastro de medidor + 1 de perfis: funcionário não vê dicas de regularização, troca de cliente nem correção de versão; gerente vê); build ok |
| Cliente, unitários + `tsc` + build | 23 arquivos, **221 testes** passaram (212 + 9 do `Dica`; `MeusMedidores.test.tsx` também abre a dica da versão); build ok |
| Cliente, integração (Anvil efêmero, porta 18546) | 7 arquivos, 17 testes passaram |
| Distributor, integração (Anvil efêmero, porta 18546, recém-semeado) | 6 arquivos, 15 testes passaram. Rodando logo depois da suíte do Cliente no mesmo Anvil, 1 falhou pelo estado compartilhado (mesmo caso do §9) |

**Testes ajustados:** asserts de texto que acompanharam rótulos novos ("(opcional)" → "opcional", "Versão do software (informada no cadastro)" → "Versão do software", busca da "Nova carteira do cliente" sem diferenciar maiúsculas, mês do lote conferido pelo seletor em vez da frase removida). Nenhum teste removido.

**Limites:** as dicas não foram vistas num navegador real nem com leitor de tela; posição e interações foram verificadas no jsdom (sem layout real: a posição é testada pela função `posicionarDica`). No celular, o cartão do `TabelaDados` mostra o rótulo da coluna pelo CSS e fica sem o ícone de dica.

## 11. Migração dos nomes para pt-BR (`v0.28.0`, 2026-11-01)

Escopo: identificadores, ABI, protocolo ESP32 ↔ Oracle (versão 2), API, banco, variáveis de ambiente e logs em pt-BR (ADR 0012). Nenhuma regra de negócio mudou. Execução local com Anvil efêmeros nas portas 18545 a 18550 e PostgreSQL 18 efêmero na 55432 (nunca o nó de desenvolvimento da 8545).

| Suíte | Resultado |
|---|---|
| Contratos (Foundry) | **89 passaram** (`RegistroEnergia.t.sol` 59, `PapelOperador.t.sol` 20, `CenarioDemonstracao.t.sol` 10); `forge fmt --check` e `forge build --sizes` ok (13.475 bytes de runtime) |
| ABI versionada | `npm run generate --prefix packages/abi` sem diferença no `packages/abi/RegistroEnergia.json` |
| Oracle, unitários + `tsc` + build | 8 arquivos, **45 testes** |
| Oracle, integração (Anvil) | **26 testes** |
| API Python | **499 passaram**, cobertura de **96%** (2.009 instruções, 90 não cobertas); ruff, `ruff format --check` e `mypy` limpos |
| Distributor, unitários + `tsc` + build | 31 arquivos, **369 testes** |
| Distributor, integração (Anvil, `implantar-contrato.sh`) | 6 arquivos, **15 testes** |
| Cliente, unitários + `tsc` + build | 23 arquivos, **221 testes** |
| Cliente, integração (Anvil, `implantar-contrato.sh`) | 7 arquivos, **17 testes** |
| RPC Gateway | **9 testes** |
| Firmware | `pio test -e native`: **41 testes**; `pio run -e esp32dev` ok (RAM 24,0 %, flash 73,3 %) |
| `testar-vps-decidir.sh` | 9 verificações, inclusive o caso novo `implantar:abi-antiga` |
| Job `docker` do CI | `compose config -q` nas 6 combinações, `caddy validate`, hash da CSP dos dois `index.html`, build das imagens `client`, `distributor`, `oracle`, `rpc-gateway` e `api`, e `import tcc_api.main` na imagem |
| Papéis do banco | `init-roles.sh` num PostgreSQL 18 limpo + `alembic upgrade head` como `tcc_migrador`: 6 tabelas e `alembic_version` do migrador, revisão `ptbr0001` |
| Calibração | `scripts/calibrar.py` sobre os logs históricos de `firmware/esp32/calibracao/` reproduz `0.551036` e `0.00063108`; `--autoteste` ok |
| Estudo de famílias | `simular-mes.cjs` com a ABI nova roda até o fim (209 transações); diferença de gás em `docs/estudo-consumo-familias.md` |

**Defeitos encontrados e corrigidos nesta verificação:** a integração do Oracle lia `ORACLE_RPC_URL` (nome antigo) e caía na 8545 (passou a exigir `ORACLE_URL_RPC`); `compose.api.yaml` e `compose.vps.yaml` conectavam o job de migração como `tcc_migrator`, papel que o `init-roles.sh` não cria mais; o smoke test do `deploy-vps.yml` chamava `/api/v1/auth/me`, rota que não existe mais; uma linha longa em `test_protecao_chain.py` reprovava o `ruff`.

**Não executado:** a pilha local completa (`subir.sh`) e a ponta a ponta com o ESP32 físico (firmware `2.0.0` gravado, ativação e leitura on-chain), porque o `subir.sh` recria o Anvil e o volume do PostgreSQL do ambiente de desenvolvimento em uso; o CI no GitHub roda depois do *push*.

## 8. O que não foi feito

- Firmware: não executado na entrega do portal (nenhum arquivo alterado); na `v0.28.0`, ver §11.
- Teste de navegador real (Playwright/Cypress) do fluxo completo do portal.
- Cobertura do front-end (sem ferramenta instalada).
- Teste de carga do relayer e de restauração de backup.
- Rodada no CI: o job `api` e os novos passos do job `docker` foram escritos e validados na sintaxe, mas só rodam no GitHub depois do *push*.

# dApp da distribuidora — Portal da Distribuidora

SPA React + TypeScript + Vite + viem e CSS puro para consultar e administrar `RegistroEnergia`. O funcionário **entra com usuário e senha** (API `services/api`, ver `docs/autenticacao-rbac.md`); os dados do contrato são lidos direto por JSON-RPC (chain ID `31337`), sem carteira. As operações do dia a dia (cadastro de medidor, associação de cliente, cobranças, correções) são pedidas à API, que as executa com uma conta de **operador** autorizada no contrato; só a governança (tarifa e lista de operadores) é assinada na carteira do **owner**, no navegador. Desenvolvimento local usa Anvil; o build de demonstração pode usar o RPC Gateway da VPS.

## Dependências

- Node.js e npm;
- Foundry (`forge` e `anvil`);
- a API rodando (`docs/desenvolvimento.md`): o Vite repassa `/api` para ela;
- MetaMask ou outra carteira injetada **apenas** para a governança do Administrador (tarifa e operadores), com a conta do owner.

Instale as dependências da aplicação:

```sh
npm install
```

## Configuração

Crie o `.env.local` a partir do exemplo:

```sh
cp .env.example .env.local
```

Configure:

```dotenv
VITE_URL_RPC_ANVIL=http://127.0.0.1:8545
VITE_ENDERECO_REGISTRO_ENERGIA=0x...
VITE_URL_BASE_API=/api
```

`VITE_ENDERECO_REGISTRO_ENERGIA` é o endereço retornado pelo deploy local. `VITE_URL_BASE_API` é a base da API na **mesma origem** (padrão `/api`); em desenvolvimento o Vite faz proxy para `http://127.0.0.1:8000` (`API_DESTINO_PROXY` muda o destino). Não configure private keys ou seed phrases no Vite, no código ou em arquivos `.env`.

## Anvil, deploy e dados locais

Terminal 1:

```sh
anvil --chain-id 31337
```

## Como montar o ambiente de demonstração local

Dados fictícios, somente no Anvil. Contas padrão públicas do Anvil: conta 0 = distribuidora/owner, contas 1, 2 e 3 = clientes A, B e C. Nenhuma private key é usada pelo repositório ou pelo app.

1. Iniciar Anvil (terminal 1): `anvil`
2. Fazer deploy (terminal 2, raiz do repositório):

```sh
cd contracts
ANVIL_ADMIN_ADDRESS=$(cast wallet address --mnemonic "test test test test test test test test test test test junk")
forge script script/Implantacao.s.sol:ImplantacaoScript --rpc-url http://127.0.0.1:8545 \
  --sender "$ANVIL_ADMIN_ADDRESS" --unlocked --slow --broadcast
```

3. Executar `DadosIniciais.s.sol` com o endereço impresso no deploy (em um Anvil novo, o primeiro deploy é `0x5FbDB2315678afecb367f032d93F642f64180aa3`):

```sh
ENDERECO_REGISTRO_ENERGIA=0x... forge script script/DadosIniciais.s.sol:DadosIniciaisScript \
  --rpc-url http://127.0.0.1:8545 --sender "$ANVIL_ADMIN_ADDRESS" --unlocked --slow --broadcast
```

O DadosIniciais cria 3 medidores (clientes A, B, C), leituras mensais com consumo residencial (medidor 1: … 1702 → 1880 → 2038 → 2222 kWh; medidor 2: … 5259 → 5470 → 5688 kWh; medidor 3: … 2078 → 2215 → 2356 kWh), 12 cobranças históricas na tarifa 81×10⁹ wei/Wh (~R$ 0,98/kWh) já pagas pelos clientes (#1–#4 medidor 1, #5–#8 medidor 2, #9–#12 medidor 3) e três cobranças pendentes: #13 = 158 kWh × 81×10⁹ = 0,012798 ETH; com a tarifa reajustada para 86×10⁹ wei/Wh (~R$ 1,04/kWh), #14 = 184 kWh = 0,015824 ETH e #15 = 218 kWh = 0,018748 ETH. O último período do medidor 3 (141 kWh) fica sem cobrança, para demonstrar o lote. A referência em R$ usa o ETH a ~R$ 12.100 (out/2026). Nas pagas, `criadaEm`/`pagaEm`/`vencimento` são do momento do seed (o contrato usa `block.timestamp`); só o período é histórico. Endereços de cliente podem ser trocados com `ENDERECO_CLIENTE_DEMO_A`, `ENDERECO_CLIENTE_DEMO_B` e `ENDERECO_CLIENTE_DEMO_C`. O seed autoriza o owner como Oracle apenas no contrato local. Não executar em rede pública.

4. Copiar o endereço do RegistroEnergia: `cp .env.example .env` em `apps/distributor` e preencher `VITE_ENDERECO_REGISTRO_ENERGIA`.
5. Subir e migrar a API e criar o primeiro administrador (`docs/desenvolvimento.md` §3). Com o Docker, `./docker/scripts/subir.sh` faz tudo (inclusive autorizar o operador de desenvolvimento no DadosIniciais).
6. Iniciar o Vite: `npm run dev` em `apps/distributor` e abrir `http://127.0.0.1:5173` (no Compose local, `http://127.0.0.1:5174`).
7. Entrar com o administrador, criar um Gerente e um Funcionário na tela **Usuários** e entrar como cada um para ver a diferença de telas e ações.
8. Para a governança (tarifa, autorizar/revogar operador), configure a MetaMask na rede "Anvil local" (RPC `http://127.0.0.1:8545`, Chain ID `31337`, moeda `ETH`) e importe a conta 0 pela private key pública de desenvolvimento exibida pelo próprio Anvil na inicialização (nunca em arquivos do repositório). Para o teste do dApp do Cliente, importe a conta 1 (Cliente A).
9. Navegar: Visão geral (3 medidores ativos, cobranças pendentes, total pendente 80500 wei), Medidores, Consumo (130/270/180/250 Wh), Cobranças, Dispositivos, Operações e, para o Administrador, Carteiras, Usuários e Auditoria.

## Entrar no portal

Na pasta `apps/distributor`: `npm run dev` (com a API no ar). **Nada do portal é montado nem carregado antes de haver sessão** (`src/auth/GuardaSessao.tsx`):

1. Sem sessão: só a tela de login (`src/pages/Login.tsx`). Sem carteira, sem MetaMask, sem endereço de owner na tela.
2. Com senha provisória (`precisaTrocarSenha`): só a tela "Defina a sua senha" (`TrocarSenha.tsx`); o resto do portal fica bloqueado também na API (`403 troca_senha_obrigatoria`).
3. Com sessão: o portal lê o contrato pelo RPC (`verificarAcessoAdministrador` confere a rede e o contrato na primeira carga) e mostra as telas e ações **do perfil**. A lista de permissões vem de `GET /api/v1/autenticacao/eu`; a interface só a consome. Sessão encerrada ou revogada no servidor (401) volta ao login com aviso.

| Perfil | Vê e faz |
|---|---|
| Funcionário | Medidores (cadastrar, associar o primeiro cliente), Cobranças (individual e em lote), Operações (só as próprias). Abre direto em Medidores |
| Gerente | Tudo do Funcionário mais Visão geral, Consumo, Dispositivos, todas as Operações e as ações corretivas (cancelar cobrança, ativar/desativar, regularizar violação, trocar cliente, corrigir a versão informativa) |
| Administrador | Tudo do Gerente mais tarifa, **Carteiras**, **Usuários** e **Auditoria** |

O controle é de interface: quem autoriza é a API (HTTP) e, por baixo, o contrato. Os dados on-chain continuam públicos pelo RPC. "Desativar medidor" só bloqueia leituras; não corta energia.

### Governança com a carteira do owner

Tarifa e autorização de operadores abrem a carteira (MetaMask) **na hora de assinar**: o portal detecta a conta, confere a rede e o `owner()` e **avisa se a conta conectada não é o owner**; envia (simulando antes); e informa o hash à API, que confere a evidência na cadeia e registra (`src/operations/governanca.ts`). Se a transação minerou mas o registro falhou, aparece "Registrar agora". Detalhes: `docs/carteiras-e-relayer.md`.

## Funcionalidades

- **Visão geral**: medidores operacionais, pendências, cobranças em aberto/vencidas e tarifa, tudo lido do contrato.
- **Status operacional** (`src/meters/estadoMedidor.ts`): um medidor só é "Operacional" quando está ativo e tem a chave pública provisionada (ativação). Espelha `registrarLeitura` (`MedidorInativo`) e a exigência do Oracle. A versão do firmware é só informativa e não entra nessa decisão. Os estados são Operacional, Aguardando ativação, Inativo e Violação detectada.
- **Regularizar violação** (detalhe do medidor): medidor com violação mostra o aviso e, depois da vistoria em campo, "Regularizar após vistoria" com motivo obrigatório (ex.: nº da ordem de serviço) e confirmação; só então envia `regularizarViolacao(idMedidor, motivo)`. O motivo fica no evento `ViolacaoRegularizada`; as leituras e cobranças já marcadas continuam marcadas. O medidor limpa o própria trava na próxima consulta de `/config-dispositivo` (até 5 min; reiniciar antecipa).
- **Operações, Carteiras, Usuários e Auditoria** (novas): *Operações* lista quem pediu cada operação, o estado e a transação (e permite "Conferir na rede" quando o resultado é desconhecido); *Carteiras* mostra a conta operacional da API, o estado de cada carteira **lido do contrato** e as ações Autorizar/Revogar (assinadas pelo owner); *Usuários* cria (senha provisória mostrada uma vez), edita, desativa, redefine senha e revoga sessões; *Auditoria* mostra a trilha com filtros e paginação.
- **Escritas pela API** (`src/operations/relay.ts`): o wizard, o lote e as páginas continuam chamando `escritaRelay(dependencias, acao, onFase)`; o adaptador traduz cada ação para a rota da API com `Idempotency-Key` (reaproveitada enquanto a falha for de rede), espera a operação ficar `confirmada`, confere o receipt no RPC público e devolve o mesmo resultado de antes. `202` (resultado desconhecido) vira "Operação enviada, mas a confirmação não pôde ser verificada. Confira antes de repetir.". Os erros do contrato devolvidos pela API usam as mesmas mensagens da simulação na carteira.
- **Cadastro de medidor** (wizard: Identificação → Cliente → Revisão). ID do dispositivo e identidade são validados em bytes UTF-8 (≤ 32, igual ao `bytes32` do contrato) e contra IDs já registrados, e a **versão do firmware gravado no dispositivo** (`1.2.3`) é informada na mesma etapa. É só informativa: vai como terceiro argumento de `registrarMedidor` e pode ser corrigida depois nos detalhes do medidor (`setVersaoFirmware`, "Corrigir versão"). A execução envia `registrarMedidor` → `setClienteMedidor` (opcional), uma transação por etapa, **não atômicas**. O `idMedidor` vem do evento `MedidorRegistrado`. Se a associação do cliente falhar, o medidor continua registrado, e "Tentar novamente" (ou "Associar" nos detalhes) retoma sem repetir `registrarMedidor` (`src/meters/cadastro.ts`). Não há catálogo, hash nem atualização remota de firmware (removidos na `v0.24.0`).
- **Mês de referência** (`Ref. MM/AAAA`): é o mês, no fuso `America/Sao_Paulo`, da leitura atual (final) da cobrança. Tabelas, lote e cobrança individual mostram a referência no lugar do intervalo de datas (as datas ficam no `title`). Lote e cobrança individual pedem o mês: cada medidor é cobrado do `indiceLeituraFinal` da última cobrança (ou da leitura 0) até a **última leitura dentro do mês**; sem leitura no mês, "Sem leitura no mês". O lote sugere o mês mais recente com algum período elegível. A cobrança individual mostra o resumo no formato de fatura: leitura anterior, leitura atual, nº de dias, consumo e valor estimado. Não há "próxima leitura", porque a emissão é manual.
- **Cobranças em lote** (`src/billing/lote.ts`): para cada medidor, o próximo período não faturado vai do `indiceLeituraFinal` da última cobrança (ou da leitura 0) até a última leitura do mês de referência. Medidores inelegíveis (sem cliente, sem tarifa, sem leitura nova, consumo zero, período já cobrado) não podem ser selecionados. Inativo e "Violação registrada" (leitura final do período com `violacaoDetectada = true`, regra de `cobrancaComViolacao`) geram aviso, porque o contrato aceita; o mesmo aviso aparece na cobrança individual, e a lista de cobranças marca com "Violação" as cobranças cujo período termina numa leitura com violação. Uma `criarCobranca` por medidor, em série, com resultado individual. Falhas recuperáveis (carteira recusou, rede, resultado desconhecido após conferir o hash) podem ser repetidas, e a repetição reavalia a elegibilidade com dados novos. `CobrancaJaExiste` vira "já faturado". O valor da prévia é uma estimativa; o oficial é o gravado pelo contrato.
- **Cancelar cobrança**: cobranças em aberto (inclusive vencidas) têm a ação "Cancelar". O diálogo mostra medidor, cliente, período, consumo e valor, avisa que a ação é administrativa e **não faz reembolso**, exige um motivo e só envia `cancelarCobranca` em "Confirmar cancelamento". O motivo vai para o evento `CobrancaCancelada`. Cobranças pagas não têm a ação (o contrato também rejeitaria). A cancelada continua na tabela como "Cancelada" (filtro próprio), fica fora de "em aberto", "vencidas", "recebido" e do total do recorte, e o período volta a aparecer como elegível no lote e na cobrança individual.
- **Cobrança individual** e **tarifa** (com confirmação) continuam disponíveis. A tarifa vigente aparece no topo de Cobranças; "Alterar tarifa" abre um diálogo com o assistente. Abrir, cancelar ou fechar não envia nada; só "Salvar tarifa" + "Confirmar" chama `setTarifa`, uma vez.
- **Filtros e exportação** (locais, sobre o snapshot já carregado; nenhuma consulta nova ao contrato e nenhuma transação): Cobranças (status, medidor, referência, cliente, vencimento em 7/30 dias, com totais do recorte); Dispositivos (status, ativação, versão do firmware informada); Medidores (status, com/sem cliente, versão). Cobranças, Dispositivos e Medidores têm "Exportar para Excel" (CSV das linhas filtradas).
- **Troca de cliente**: com cliente atual, o botão vira "Propor troca" e pede confirmação (a troca fica em aviso público por 7 dias, ou vale antes se o cliente atual aceitar no dApp Client) antes de chamar `proporClienteMedidor`; cancelar não envia nada. Sem cliente, associa direto (`setClienteMedidor`).
- **Assistente de tarifa em R$/kWh**: o campo "Referência em R$/kWh" (padrão 0,98) converte pela cotação ETH/BRL **atualizada** e preenche o campo em wei/Wh: `wei/Wh = R$/kWh ÷ R$/ETH × 10^18 ÷ 1000`, arredondado half-up. Nada é enviado até "Salvar tarifa" + confirmação (`setTarifa`). Com cotação desatualizada ou ausente, a conversão fica desabilitada. A tarifa vigente aparece em R$/kWh na tela de tarifa e no lote. O contrato continua guardando wei/Wh e cada cobrança fica fixa em wei ao ser emitida; mudar a cotação depois não altera tarifa nem cobranças.
- **Equivalente em R$**: visão geral, tabela de cobranças, cobrança individual e total/prévia do lote mostram o equivalente aproximado em reais abaixo do ETH, calculado com a cotação disponível no momento da visualização. Uma cotação nova muda só o R$, nunca o `valorWei`. Política e limites: [`packages/ui/README.md`](../../packages/ui/README.md#cotação-ethbrl-equivalente-informativo).
- **Transações**: estados preparada (simulação) → aguardando carteira → enviada → confirmando → confirmada | revertida | erro. Enquanto há uma transação em andamento, todas as ações de escrita ficam bloqueadas.

## Rotas

| Caminho | Tela | Quem vê |
|---|---|---|
| `/` | Visão geral | Gerente, Administrador (o Funcionário cai na primeira tela permitida) |
| `/medidores` | Medidores | todos |
| `/cobrancas` | Cobranças | todos |
| `/consumo`, `/dispositivos` | Consumo, Dispositivos | Gerente, Administrador |
| `/operacoes` | Operações | todos (o Funcionário vê só as próprias) |
| `/carteiras`, `/usuarios`, `/auditoria` | Carteiras, Usuários, Auditoria | Administrador |

Cada tela tem um caminho próprio (`useRotaCaminho` de `@tcc/ui`, History API, sem roteador): o link pode ser aberto direto, atualizado (F5) e navegado com voltar/avançar. O caminho só escolhe a tela **depois** do login; não autoriza nada e não carrega IDs ou endereços. Tela fora do perfil mostra "Sem permissão para esta tela" (e **não** chama a API dela); caminho desconhecido mostra "Página não encontrada". Em produção, `docker/nginx/default.conf` devolve o `index.html` para qualquer caminho fora de `/assets/` (que responde 404 real); no compose local, `docker/nginx/distributor.conf` acrescenta o proxy `/api/`.

## Testar

```sh
npm test
npm run build
```

`npm test` roda só os unitários: lógica de domínio (`src/**/*.test.ts`), componentes com Testing Library + jsdom (`*.test.tsx`) e os testes de `packages/ui`.

A integração (`*.integration.test.ts`) precisa de um Anvil próprio (não o da stack) com implantação + dados iniciais e de `forge build` em `contracts/`:
- `src/App.test.tsx` (unitário, API simulada em `src/test/apiFalsa.ts` e contrato simulado) cobre o acesso por sessão (login, senha provisória, logout, sessão revogada, telas por perfil), as cargas do contrato (erro e nova tentativa, respostas atrasadas, logout durante a carga), as escritas pela API (CSRF, idempotência, erro de contrato, conta operacional sem autorização, resultado desconhecido) e a governança pela carteira do owner. `src/pages/{Usuarios,Carteiras,Operacoes,Auditoria,permissoes}.test.tsx`, `src/operations/relay.test.ts` e `src/auth/*.test.ts` cobrem as telas novas, o adaptador e o cliente HTTP. `src/blockchain/registro.test.ts` cobre `verificarAcessoAdministrador`. A cópia das permissões por perfil (`src/test/permissoesPerfis.json`) é conferida contra a API.
- `src/blockchain/anvil.integration.test.ts` usa o cenário do DadosIniciais (consulta, criação de cobrança, rejeição de carteira sem permissão). Ela cria uma cobrança, então refaça o DadosIniciais depois.
- `src/meters/cadastro.integration.test.ts` e `src/billing/lote.integration.test.ts` implantam **o próprio** `RegistroEnergia` (`src/test/anvil.ts`, a partir de `contracts/out`) e cobrem o cadastro com a versão informativa, a falha parcial e a retomada, a correção da versão, lote com falha isolada, repetição sem duplicar e transação revertida com hash.
- `src/billing/cancelamento.integration.test.tsx` implanta o próprio contrato e cobre o cancelamento: intervalo reservado, conta sem permissão rejeitada, evento com motivo, pagamento da cancelada rejeitado, refaturamento do mesmo intervalo (pelo planejador do lote), paga não cancelável e o fluxo pela tela.
- `src/billing/cotacao.integration.test.tsx` também implanta o próprio contrato e usa um provedor de cotação HTTP local (`src/test/servidorCotacao.ts`, sem Internet): conversão na tabela e no lote, troca de cotação sem alterar a chain e lote criado com o provedor fora do ar.

Os arquivos rodam em série (`fileParallelism: false`). A integração falha se o nó não estiver acessível:

```sh
VITE_URL_RPC_ANVIL=http://127.0.0.1:18547 \
VITE_ENDERECO_REGISTRO_ENERGIA=0x... \
npm run test:integracao
```

Validação manual: iniciar Anvil, implantar o contrato, executar o DadosIniciais, iniciar o app e conferir visão geral, cadastro (com a versão informativa do firmware), lote, tarifa e cobranças. As transações exibem hash e estado de confirmação. O pagamento é feito no dApp do Cliente. Registrar/autorizar/revogar firmware (`registerFirmware`, `authorizeFirmware`, `revokeFirmware`) não está nesta interface (OTA removido na `v0.24.0`).

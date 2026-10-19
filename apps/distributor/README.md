# dApp da distribuidora

SPA React + TypeScript + Vite + viem e CSS puro para consultar e administrar `EnergyRegistry`. O app não tem backend nem banco de dados; lê e envia transações por JSON-RPC na chain ID `31337`. Desenvolvimento local usa Anvil; o build de demonstração pode usar o RPC Gateway da VPS.

## Dependências

- Node.js e npm;
- Foundry (`forge` e `anvil`);
- MetaMask ou outra carteira injetada no navegador.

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
VITE_ANVIL_RPC_URL=http://127.0.0.1:8545
VITE_ENERGY_REGISTRY_ADDRESS=0x...
```

`VITE_ENERGY_REGISTRY_ADDRESS` é o endereço retornado pelo deploy local. Não configure private keys ou seed phrases no Vite, no código ou em arquivos `.env`.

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
forge script script/Deploy.s.sol:DeployScript --rpc-url http://127.0.0.1:8545 \
  --sender "$ANVIL_ADMIN_ADDRESS" --unlocked --slow --broadcast
```

3. Executar `Seed.s.sol` com o endereço impresso no deploy (em um Anvil novo, o primeiro deploy é `0x5FbDB2315678afecb367f032d93F642f64180aa3`):

```sh
ENERGY_REGISTRY_ADDRESS=0x... forge script script/Seed.s.sol:SeedScript \
  --rpc-url http://127.0.0.1:8545 --sender "$ANVIL_ADMIN_ADDRESS" --unlocked --slow --broadcast
```

O seed cria 3 medidores (clientes A, B, C), 4 leituras históricas mensais por medidor seguidas das recentes (medidor 1: … 9120 → 10000 → 10130 → 10400 Wh; medidor 2: … 49040 → 50000 → 50180 Wh; medidor 3: … 19210 → 20000 → 20250 Wh), 12 cobranças históricas a 100 wei/Wh já pagas pelos clientes (#1–#4 medidor 1, #5–#8 medidor 2, #9–#12 medidor 3) e, com tarifa 100 e depois 150 wei/Wh, três cobranças pendentes: #13 = 13000 wei, #14 = 40500 wei, #15 = 27000 wei. O último período do medidor 3 fica sem cobrança. Nas pagas, `createdAt`/`paidAt`/`dueDate` são do momento do seed (o contrato usa `block.timestamp`); só o período é histórico. Endereços de cliente podem ser trocados com `DEMO_CLIENT_A_ADDRESS`, `DEMO_CLIENT_B_ADDRESS` e `DEMO_CLIENT_C_ADDRESS`. O seed autoriza o owner como Oracle apenas no contrato local. Não executar em rede pública.

4. Copiar o endereço do EnergyRegistry: `cp .env.example .env` em `apps/distributor` e preencher `VITE_ENERGY_REGISTRY_ADDRESS`.
5. Iniciar o Vite: `npm run dev` em `apps/distributor`.
6. Configurar MetaMask: rede "Anvil local", RPC `http://127.0.0.1:8545`, Chain ID `31337`, moeda `ETH`.
7. Importar conta de teste: na MetaMask, importe a conta 0 pela private key pública de desenvolvimento exibida pelo próprio Anvil na inicialização (nunca em arquivos do repositório). Para o teste de cliente, importe a conta 1 (Cliente A).
8. Abrir `http://localhost:5173` ao executar Vite diretamente; no Compose local, usar `http://127.0.0.1:5174`. No ambiente de demonstração, usar a URL configurada para a aplicação.
9. Navegar: Dashboard (3 medidores ativos, cobranças pendentes, total pendente 80500 wei), Medidores, Consumo (130/270/180/250 Wh), Cobranças e Dispositivos. Com a conta de Cliente A, o app indica carteira diferente do owner e bloqueia ações administrativas; o contrato também as rejeitaria.

## Iniciar e conectar carteira

Na pasta `apps/distributor`:

```sh
npm run dev
```

Adicione a rede à carteira:

- Nome: Anvil local
- RPC: `http://127.0.0.1:8545`
- Chain ID: `31337`
- Moeda: `ETH`

Conecte a conta que implantou o contrato para habilitar as ações administrativas. O app identifica o `owner` on-chain e não troca a rede automaticamente. Para outra rede ou conta, a interface informa o estado e bloqueia transações administrativas.

## Funcionalidades

- **Visão geral**: medidores operacionais, pendências, cobranças em aberto/vencidas e tarifa, tudo lido do contrato.
- **Status operacional** (`src/meters/meterStatus.ts`): um medidor só é "Operacional" quando está ativo, tem firmware **autorizado** atribuído e chave pública provisionada (enrollment). Espelha `recordReading` (`MeterInactive`, `FirmwareNotAuthorized`) e a exigência do Oracle. Sem firmware ou com firmware revogado ele aparece como "Pendente de configuração".
- **Cadastro de medidor** (wizard: Identificação → Firmware → Cliente → Revisão). Device ID e identidade são validados em bytes UTF-8 (≤ 32, igual ao `bytes32` do contrato) e contra IDs já registrados. A etapa de firmware lista só versões autorizadas (`getFirmwareVersions` + `getFirmware`) e é obrigatória: sem versão autorizada on-chain o cadastro fica bloqueado. A execução envia `registerMeter` → `setMeterFirmware` → `setMeterCustomer` (opcional), uma transação por etapa, **não atômicas**. O `meterId` vem do evento `MeterRegistered`. Se uma etapa falhar, as confirmadas permanecem e "Tentar novamente"/"Concluir configuração" retoma sem repetir `registerMeter` (`src/meters/registration.ts`).
- **Cobranças em lote** (`src/billing/batch.ts`): para cada medidor, o próximo período não faturado vai do `endReadingIndex` da última cobrança (ou da leitura 0) até a última leitura. Medidores inelegíveis (sem cliente, sem tarifa, sem leitura nova, consumo zero, período já cobrado) não podem ser selecionados. Inativo/tamper geram aviso, porque o contrato aceita. Uma `createBill` por medidor, em série, com resultado individual. Falhas recuperáveis (carteira recusou, rede, resultado desconhecido após conferir o hash) podem ser repetidas, e a repetição reavalia a elegibilidade com dados novos. `BillAlreadyExists` vira "já faturado". O valor da prévia é uma estimativa; o oficial é o gravado pelo contrato.
- **Cobrança individual** e **tarifa** (com confirmação) continuam disponíveis.
- **Transações**: estados preparada (simulação) → aguardando carteira → enviada → confirmando → confirmada | revertida | erro. Enquanto há uma transação em andamento, todas as ações de escrita ficam bloqueadas.

## Testar

```sh
npm test
npm run build
```

`npm test` roda só os unitários: lógica de domínio (`src/**/*.test.ts`), componentes com Testing Library + jsdom (`*.test.tsx`) e os testes de `packages/ui`.

A integração (`*.integration.test.ts`) precisa de um Anvil próprio (não o da stack) com Deploy + Seed e de `forge build` em `contracts/`:
- `src/blockchain/anvil.integration.test.ts` usa o cenário do Seed (consulta, criação de cobrança, rejeição de carteira sem permissão). Ela cria uma cobrança, então refaça o seed depois.
- `src/meters/firmware.integration.test.ts` e `src/billing/batch.integration.test.ts` implantam **o próprio** `EnergyRegistry` (`src/test/anvil.ts`, a partir de `contracts/out`) e cobrem catálogo de firmware, cadastro com falha parcial e retomada, lote com falha isolada, repetição sem duplicar e transação revertida com hash.

Os arquivos rodam em série (`fileParallelism: false`). A integração falha se o nó não estiver acessível:

```sh
VITE_ANVIL_RPC_URL=http://127.0.0.1:18547 \
VITE_ENERGY_REGISTRY_ADDRESS=0x... \
npm run test:integration
```

Validação manual: iniciar Anvil, implantar o contrato, executar o seed, iniciar o app e conferir visão geral, cadastro (com firmware), lote, tarifa e cobranças. As transações exibem hash e estado de confirmação. O pagamento é feito no dApp do Cliente. Registrar/autorizar/revogar firmware (`registerFirmware`, `authorizeFirmware`, `revokeFirmware`) não está nesta interface.

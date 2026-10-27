# dApp da distribuidora — Portal da Distribuidora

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

O seed cria 3 medidores (clientes A, B, C), leituras mensais com consumo residencial (medidor 1: … 1702 → 1880 → 2038 → 2222 kWh; medidor 2: … 5259 → 5470 → 5688 kWh; medidor 3: … 2078 → 2215 → 2356 kWh), 12 cobranças históricas na tarifa 81×10⁹ wei/Wh (~R$ 0,98/kWh) já pagas pelos clientes (#1–#4 medidor 1, #5–#8 medidor 2, #9–#12 medidor 3) e três cobranças pendentes: #13 = 158 kWh × 81×10⁹ = 0,012798 ETH; com a tarifa reajustada para 86×10⁹ wei/Wh (~R$ 1,04/kWh), #14 = 184 kWh = 0,015824 ETH e #15 = 218 kWh = 0,018748 ETH. O último período do medidor 3 (141 kWh) fica sem cobrança, para demonstrar o lote. A referência em R$ usa o ETH a ~R$ 12.100 (out/2026). Nas pagas, `createdAt`/`paidAt`/`dueDate` são do momento do seed (o contrato usa `block.timestamp`); só o período é histórico. Endereços de cliente podem ser trocados com `DEMO_CLIENT_A_ADDRESS`, `DEMO_CLIENT_B_ADDRESS` e `DEMO_CLIENT_C_ADDRESS`. O seed autoriza o owner como Oracle apenas no contrato local. Não executar em rede pública.

4. Copiar o endereço do EnergyRegistry: `cp .env.example .env` em `apps/distributor` e preencher `VITE_ENERGY_REGISTRY_ADDRESS`.
5. Iniciar o Vite: `npm run dev` em `apps/distributor`.
6. Configurar MetaMask: rede "Anvil local", RPC `http://127.0.0.1:8545`, Chain ID `31337`, moeda `ETH`.
7. Importar conta de teste: na MetaMask, importe a conta 0 pela private key pública de desenvolvimento exibida pelo próprio Anvil na inicialização (nunca em arquivos do repositório). Para o teste de cliente, importe a conta 1 (Cliente A).
8. Abrir `http://localhost:5173` ao executar Vite diretamente; no Compose local, usar `http://127.0.0.1:5174`. No ambiente de demonstração, usar a URL configurada para a aplicação.
9. Navegar: Dashboard (3 medidores ativos, cobranças pendentes, total pendente 80500 wei), Medidores, Consumo (130/270/180/250 Wh), Cobranças e Dispositivos. Com a conta de Cliente A, o app mostra a tela de acesso não autorizado e não abre o painel; o contrato também rejeitaria as escritas.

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

Conecte a conta que implantou o contrato. **Nada do painel administrativo é exibido nem carregado antes da verificação de acesso** (`src/blockchain/access.ts`, `src/components/AccessGate.tsx`):

1. Sem carteira: só a identificação do portal e "Conectar carteira".
2. Com carteira: confere a rede da carteira (`31337`), a rede do RPC configurado, se há contrato no endereço configurado e se `owner()` é a conta conectada (`verifyAdminAccess` em `src/blockchain/registry.ts`).
3. Só então o snapshot é carregado e o painel aparece. Conta sem permissão vê "Esta carteira não é a administradora do registro", com "Trocar conta", e o endereço do owner não é exibido.

Trocar de conta ou de rede, ou desconectar, fecha o painel na hora e descarta verificações e snapshots em andamento: cada resposta é amarrada à conta + rede que a pediu, e respostas atrasadas são ignoradas. Uma operação ainda não enviada é marcada como interrompida; uma transação já enviada (com hash) continua acompanhada até o recibo, inclusive fora do painel.

O controle é de interface: os dados on-chain continuam públicos pelo RPC, e quem autoriza cada escrita é o contrato (`onlyOwner`). O app não troca a rede automaticamente.

## Funcionalidades

- **Visão geral**: medidores operacionais, pendências, cobranças em aberto/vencidas e tarifa, tudo lido do contrato.
- **Status operacional** (`src/meters/meterStatus.ts`): um medidor só é "Operacional" quando está ativo, tem firmware **autorizado** atribuído, chave pública provisionada (enrollment) e código em execução sem divergência. Espelha `recordReading` (`MeterInactive`, `FirmwareNotAuthorized`, `RunningFirmwareMismatch`) e a exigência do Oracle. Sem firmware ou com firmware revogado ele aparece como "Pendente de configuração".
  - Quando o SHA-256 da imagem informado pelo medidor diverge do registrado para a versão (`isRunningFirmwareDivergent`), o status é "Software divergente". Esse status aparece em Medidores, Dispositivos e no "Requer atenção", e as leituras ficam recusadas até um relato que confira.
  - O diálogo do medidor mostra o código informado.
  - A página Firmware marca "código diverge" e o histórico indica o resultado de cada relato.
- **Regularizar violação** (detalhe do medidor): medidor com violação mostra o aviso e, depois da vistoria em campo, "Regularizar após vistoria" com motivo obrigatório (ex.: nº da ordem de serviço) e confirmação; só então envia `clearTamper(meterId, motivo)`. O motivo fica no evento `TamperCleared`; as leituras e cobranças já marcadas continuam marcadas. O medidor limpa o próprio latch na próxima consulta de `/device-config` (até 5 min; reiniciar antecipa).
- **Cadastro de medidor** (wizard: Identificação → Firmware → Cliente → Revisão). Device ID e identidade são validados em bytes UTF-8 (≤ 32, igual ao `bytes32` do contrato) e contra IDs já registrados. A etapa de firmware lista só versões autorizadas (`getFirmwareVersions` + `getFirmware`) e é obrigatória: sem versão autorizada on-chain o cadastro fica bloqueado. A execução envia `registerMeter` → `setMeterFirmware` → `setMeterCustomer` (opcional), uma transação por etapa, **não atômicas**. O `meterId` vem do evento `MeterRegistered`. Se uma etapa falhar, as confirmadas permanecem e "Tentar novamente"/"Concluir configuração" retoma sem repetir `registerMeter` (`src/meters/registration.ts`).
- **Firmware dos medidores** (`src/pages/Firmware.tsx`, `src/meters/firmware.ts`):
  - **Catálogo:** versão `major.minor.patch` (on-chain `major*10000 + minor*100 + patch`) com notas públicas (até 160 bytes) e nível de segurança. Registro em dois passos (formulário → "Confira antes de assinar"). A impressão digital SHA-256 do `.bin` é calculada no navegador com `crypto.subtle`, sem enviar o arquivo. Liberar e suspender (com confirmação).
  - **Medidores sem cliente** (instalação): **Definir versão/intervalo** aplica direto (`setMeterFirmware`, `setMeterReportInterval`).
  - **Medidores com cliente:** **Enviar proposta** (`proposeMeterFirmware`, `proposeMeterReportInterval`). O valor vigente só muda quando o cliente aprova no dApp Client. Versões de nível maior são atualizações de segurança: o cliente não pode recusar, e "Aplicar agora" (`enforceMeterFirmware`) aparece ao fim do aviso de 7 dias. "Cancelar propostas" retira as pendentes.
  - Situação por medidor (Aguardando aprovação do cliente, Atualização de segurança em aviso/liberada, Atualização em andamento, Atualizado), versão vigente × em execução (informada pelo medidor) e histórico on-chain por medidor.
  - Cada operação mostra mensagens próprias de andamento e conclusão. Erros do contrato aparecem em linguagem de usuário (`src/blockchain/errors.ts`). Fluxo: [`docs/ota-remoto.md`](../../docs/ota-remoto.md).
- **Mês de referência** (`Ref. MM/AAAA`): é o mês, no fuso `America/Sao_Paulo`, da leitura atual (final) da cobrança. Tabelas, lote e cobrança individual mostram a referência no lugar do intervalo de datas (as datas ficam no `title`). Lote e cobrança individual pedem o mês: cada medidor é cobrado do `endReadingIndex` da última cobrança (ou da leitura 0) até a **última leitura dentro do mês**; sem leitura no mês, "Sem leitura no mês". O lote sugere o mês mais recente com algum período elegível. A cobrança individual mostra o resumo no formato de fatura: leitura anterior, leitura atual, nº de dias, consumo e valor estimado. Não há "próxima leitura", porque a emissão é manual.
- **Cobranças em lote** (`src/billing/batch.ts`): para cada medidor, o próximo período não faturado vai do `endReadingIndex` da última cobrança (ou da leitura 0) até a última leitura do mês de referência. Medidores inelegíveis (sem cliente, sem tarifa, sem leitura nova, consumo zero, período já cobrado) não podem ser selecionados. Inativo e "Violação registrada" (leitura final do período com `tamperDetected = true`, regra de `billTampered`) geram aviso, porque o contrato aceita; o mesmo aviso aparece na cobrança individual, e a lista de cobranças marca com "Violação" as cobranças cujo período termina numa leitura com tamper. Uma `createBill` por medidor, em série, com resultado individual. Falhas recuperáveis (carteira recusou, rede, resultado desconhecido após conferir o hash) podem ser repetidas, e a repetição reavalia a elegibilidade com dados novos. `BillAlreadyExists` vira "já faturado". O valor da prévia é uma estimativa; o oficial é o gravado pelo contrato.
- **Cancelar cobrança**: cobranças em aberto (inclusive vencidas) têm a ação "Cancelar". O diálogo mostra medidor, cliente, período, consumo e valor, avisa que a ação é administrativa e **não faz reembolso**, exige um motivo e só envia `cancelBill` em "Confirmar cancelamento". O motivo vai para o evento `BillCancelled`. Cobranças pagas não têm a ação (o contrato também rejeitaria). A cancelada continua na tabela como "Cancelada" (filtro próprio), fica fora de "em aberto", "vencidas", "recebido" e do total do recorte, e o período volta a aparecer como elegível no lote e na cobrança individual.
- **Cobrança individual** e **tarifa** (com confirmação) continuam disponíveis. A tarifa vigente aparece no topo de Cobranças; "Alterar tarifa" abre um diálogo com o assistente. Abrir, cancelar ou fechar não envia nada; só "Salvar tarifa" + "Confirmar" chama `setTariff`, uma vez.
- **Filtros e exportação** (locais, sobre o snapshot já carregado; nenhuma consulta nova ao contrato e nenhuma transação): Cobranças (status, medidor, referência, cliente, vencimento em 7/30 dias, com totais do recorte); Dispositivos (status, ativação, versão vigente, firmware em execução igual/diferente/não informado); Medidores (status, com/sem cliente, versão); Firmware (disponibilidade da versão; situação e proposta pendente por medidor). Cobranças, Dispositivos, Medidores e Firmware por medidor têm "Exportar para Excel" (CSV das linhas filtradas); o catálogo de versões não tem exportação.
- **Troca de cliente**: com cliente atual, "Associar" pede confirmação ("propostas pendentes de firmware e de período serão canceladas") antes de chamar `setMeterCustomer`; cancelar não envia nada. Sem cliente, associa direto, como antes.
- **Assistente de tarifa em R$/kWh**: o campo "Referência em R$/kWh" (padrão 0,98) converte pela cotação ETH/BRL **atualizada** e preenche o campo em wei/Wh: `wei/Wh = R$/kWh ÷ R$/ETH × 10^18 ÷ 1000`, arredondado half-up. Nada é enviado até "Salvar tarifa" + confirmação (`setTariff`). Com cotação desatualizada ou ausente, a conversão fica desabilitada. A tarifa vigente aparece em R$/kWh na tela de tarifa e no lote. O contrato continua guardando wei/Wh e cada cobrança fica fixa em wei ao ser emitida; mudar a cotação depois não altera tarifa nem cobranças.
- **Equivalente em R$**: visão geral, tabela de cobranças, cobrança individual e total/prévia do lote mostram o equivalente aproximado em reais abaixo do ETH, calculado com a cotação disponível no momento da visualização. Uma cotação nova muda só o R$, nunca o `amountWei`. Política e limites: [`packages/ui/README.md`](../../packages/ui/README.md#cotação-ethbrl-equivalente-informativo).
- **Transações**: estados preparada (simulação) → aguardando carteira → enviada → confirmando → confirmada | revertida | erro. Enquanto há uma transação em andamento, todas as ações de escrita ficam bloqueadas.

## Rotas

| Caminho | Tela |
|---|---|
| `/` | Visão geral |
| `/medidores` | Medidores |
| `/cobrancas` | Cobranças |
| `/consumo` | Consumo |
| `/dispositivos` | Dispositivos |
| `/firmware` | Firmware |

Cada tela tem um caminho próprio (`usePathRoute` de `@tcc/ui`, History API, sem roteador): o link pode ser aberto direto, atualizado (F5) e navegado com voltar/avançar. O caminho só escolhe a tela **depois** do bloqueio de acesso (carteira = `owner()`); não autoriza nada (as regras são do contrato) e não carrega IDs ou endereços. Caminho desconhecido mostra "Página não encontrada". Em produção, `docker/nginx/default.conf` devolve o `index.html` para qualquer caminho fora de `/assets/` (que responde 404 real); o Caddy só repassa o subdomínio e não precisou mudar.

## Testar

```sh
npm test
npm run build
```

`npm test` roda só os unitários: lógica de domínio (`src/**/*.test.ts`), componentes com Testing Library + jsdom (`*.test.tsx`) e os testes de `packages/ui`.

A integração (`*.integration.test.ts`) precisa de um Anvil próprio (não o da stack) com Deploy + Seed e de `forge build` em `contracts/`:
- `src/App.test.tsx` (unitário, carteira e registro simulados) cobre o acesso: sem carteira, rede errada, conta sem permissão, erro de verificação, troca e desconexão, respostas atrasadas de `owner()` e do snapshot, e transações enviadas ou interrompidas durante a troca de conta. `src/blockchain/access.test.ts` cobre a máquina de estados e `verifyAdminAccess`.
- `src/blockchain/anvil.integration.test.ts` usa o cenário do Seed (consulta, criação de cobrança, rejeição de carteira sem permissão). Ela cria uma cobrança, então refaça o seed depois.
- `src/meters/firmware.integration.test.ts` e `src/billing/batch.integration.test.ts` implantam **o próprio** `EnergyRegistry` (`src/test/anvil.ts`, a partir de `contracts/out`) e cobrem catálogo de firmware, cadastro com falha parcial e retomada, lote com falha isolada, repetição sem duplicar e transação revertida com hash.
- `src/billing/cancel.integration.test.tsx` implanta o próprio contrato e cobre o cancelamento: intervalo reservado, conta sem permissão rejeitada, evento com motivo, pagamento da cancelada rejeitado, refaturamento do mesmo intervalo (pelo planejador do lote), paga não cancelável e o fluxo pela tela.
- `src/billing/quote.integration.test.tsx` também implanta o próprio contrato e usa um provedor de cotação HTTP local (`src/test/quoteServer.ts`, sem Internet): conversão na tabela e no lote, troca de cotação sem alterar a chain e lote criado com o provedor fora do ar.

Os arquivos rodam em série (`fileParallelism: false`). A integração falha se o nó não estiver acessível:

```sh
VITE_ANVIL_RPC_URL=http://127.0.0.1:18547 \
VITE_ENERGY_REGISTRY_ADDRESS=0x... \
npm run test:integration
```

Validação manual: iniciar Anvil, implantar o contrato, executar o seed, iniciar o app e conferir visão geral, cadastro (com firmware), lote, tarifa e cobranças. As transações exibem hash e estado de confirmação. O pagamento é feito no dApp do Cliente. Registrar/autorizar/revogar firmware (`registerFirmware`, `authorizeFirmware`, `revokeFirmware`) não está nesta interface.

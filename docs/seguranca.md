# Segurança: postura atual, achados e pendências

> **Atualização (`v0.24.0`, 2026-10-28).** Por orientação do orientador, a atualização remota de firmware (OTA) foi removida: o firmware vem gravado e certificado, a versão é só um campo informativo do cadastro, e o intervalo de envio é fixo. Saíram junto o catálogo e o hash de firmware on-chain, o código em execução, o rollback e o piso de `securityVersion`. Os achados B3, B7 e B9 (OTA e Oracle/OTA) ficam registrados como **componente removido**, e o B4 perdeu o objeto (não há mais propostas). O restante deste documento descreve a revisão feita em 2026-10-20 sobre a `v0.20.0`; as referências a OTA nas seções de 2026-10-20 a 2026-10-27 são históricas.

> **Nota (`v0.28.0`).** Os identificadores das seções 1 a 3 foram atualizados para os nomes em pt-BR (ADR 0012). A §4 é um registro do que foi executado na VPS e mantém os nomes da época (`EnergyRegistry`, `recordReading`, `vps-up.sh --fresh`...); a correspondência está na [ADR 0012](adr/0012-identificadores-em-portugues.md).

Revisão estática e documental feita em 2026-10-20 sobre a `v0.20.0`. Este documento **não** declara o sistema seguro ou pronto para produção: ele registra o que está protegido, o que não está e os defeitos encontrados, com a correção proposta. Nenhum dos defeitos abaixo foi corrigido na revisão inicial. Cada correção muda comportamento, e algumas mudam a interface ou exigem reimplantar o contrato, então dependem de aprovação explícita. Depois da revisão foram corrigidos B1, B2, B4, B5, B6, B7, B8 e B9, um defeito novo (B10) foi achado e corrigido durante o reprovisionamento do ESP32 (§4), e outro (B11) foi achado e corrigido na revisão de segurança da entrada pública, em 2026-10-22. O B3 foi aceito como está. Nenhum achado da auditoria segue aberto; as limitações estruturais continuam na tabela abaixo e na §3.

## 1. Postura atual

| Protegido hoje | Pendente (roadmap) |
|---|---|
| mTLS (P-256) + assinatura Ed25519 por leitura | Calibração metrológica (hoje só de bancada) |
| Anti-replay (`sequencia` persistente e estritamente crescente, imposta on-chain) | Sensor físico de violação |
| Vínculo on-chain `idDispositivo` ↔ `idMedidor` ↔ chave pública; o URI SAN do certificado precisa coincidir | |
| Ativação com token de uso único (só o hash é gravado) + prova de posse + CSR | Integridade do firmware instalado: sem OTA, depende da certificação e da gravação física; nada on-chain verifica o software em execução |
| Regras e trava de violação impostas pelo contrato | Atestação da versão do firmware (a versão do cadastro é só informativa e pode ser corrigida pelo owner) |
| Troca de titular com aviso público de 7 dias (ou aceite do cliente atual) | Proteção contra extração física das chaves (NVS não é secure element) |
| Reenvio idempotente (timeout não duplica transação) | RPC Gateway sem autenticação (há limite por IP desde 2026-10-22) |
| **Portal da distribuidora (branch `feat/autenticacao-distribuidora`):** login e senha (Argon2id), sessão por cookie opaco com CSRF e origem exata, perfis aplicados na API, auditoria só de acréscimo, operações on-chain por um operador revogável (`docs/seguranca-portal.md`) | MFA e recuperação de senha por e-mail; chave do relayer é quente; **a chave do owner ainda está na VPS** por desenho do protótipo; portal e API não implantados na VPS (`docs/implantacao-e-migracao.md`) |

**Ressalva (SC-2 da auditoria integral):** o aviso vale contra terceiros e impede trocas instantâneas, mas não vincula a distribuidora. A distribuidora (owner ou um operador autorizado, como a conta de serviço da API) controla o cadastro de clientes: com 7 dias de aviso público pode trocar o titular sem veto do cliente atual, e as cobranças passam a ser emitidas para a nova carteira. O abuso fica visível (`TrocaClienteProposta`, `ClienteAssociado`), não impedido.

Pontos verificados no código e considerados adequados:

- **Firmware:** nenhum uso de `setInsecure()`; CA fixada para o Oracle; o exemplo de CA vazio faz a conexão falhar em vez de cair para modo inseguro. Nenhuma chave privada é impressa.
- **Oracle:**
  - O listener de leituras usa `requestCert: true` e `rejectUnauthorized: true` (`services/oracle/src/servidor.ts`).
  - Tokens são comparados com `timingSafeEqual` e gravados com permissão `0600`.
  - O corpo das requisições é limitado a 32 KiB, e a chave privada do Oracle nunca é logada.
- **Contrato:** `pagarCobranca` segue checks-effects-interactions, e um revert na transferência desfaz o estado "pago". Não há `assembly`.
- **RPC Gateway:** a allowlist exclui métodos de conta desbloqueada e administrativos; há limites de corpo, lote e timeout, e um limite por IP de 1200 chamadas/min (429). Na VPS o IP vem do `X-Forwarded-For` definido pelo Caddy, que descarta o valor enviado pelo cliente. Em produção, 6 de 6 tentativas com cabeçalho forjado foram bloqueadas.
- **Entrada pública (Caddy, desde 2026-10-22):** só TLS 1.2/1.3 e certificados Let's Encrypt. Nas respostas: HSTS (sem `includeSubDomains`, por causa da CA própria de `oracle`), `nosniff` e `Referrer-Policy`, sem `Server`/`Via`. Nos dApps também `X-Frame-Options: DENY`, `Permissions-Policy` e CSP com `script-src 'self'` e o hash do script de tema inline. O CI confere o hash. No Chromium, os dApps carregaram sem violação de CSP, e uma página de controle com CSP quebrada registrou a violação, o que mostra que o teste detecta bloqueios.
- **Repositório:** o CI verifica arquivos sensíveis versionados e valores com cara de segredo; `.gitignore` cobre `.env`, chaves, certificados e `segredos.h`.

## 2. Achados da auditoria

Gravidade: **Alta** = afeta dinheiro ou dados registrados; **Média** = perda de dados ou disponibilidade em condição realista; **Baixa** = defesa em profundidade ou cenário improvável; **Info** = observação.

### B1 — Cobranças sobrepostas (Alta) — corrigido e implantado na VPS (2026-10-21)

- **Onde:** `contracts/src/RegistroEnergia.sol`, `_montarCobranca`.
- **Problema (original):** a deduplicação usava só a chave `keccak256(idMedidor, início, fim)`. Intervalos diferentes que se sobrepõem, por exemplo `(0, 2)` e `(1, 3)` ou `(0, 1)` e `(0, 2)`, eram aceitos, e o mesmo consumo podia ser cobrado duas vezes.
- **Correção aplicada:** a nova função privada `_reverterSePeriodoSobrepoe` percorre `idsCobrancasDoMedidor[idMedidor]` antes de qualquer escrita e reverte com o erro já existente `CobrancaJaExiste` quando `start < existente.end && existente.start < end`. Uma cobrança cobre os segmentos de consumo entre as leituras de início e fim, ou seja, o intervalo semiaberto `[início, fim)`. Por isso continuam aceitos os intervalos adjacentes, como `(0, 2)` seguido de `(2, 4)`, e o faturamento fora de ordem. O escopo é por medidor; troca de cliente ou de tarifa não libera consumo já cobrado. A deduplicação exata (`periodosCobrados`) foi mantida.
- **Testes:** 10 testes e 1 fuzz em `contracts/test/RegistroEnergia.t.sol` (seção "Não sobreposição de cobranças"), cobrindo duplicado, sobreposição parcial, pelo início, pelo fim, abrangente e contido, adjacência e fora de ordem, medidores distintos, troca de tarifa/cliente e estado inalterado após o revert. Os casos de sobreposição falhavam na implementação anterior ("next call did not revert").
- **Compatibilidade:** ABI inalterada (sem erro novo). Uma variável privada nova no fim do armazenamento, `cobradoAteIndice` (slot 20); os 20 slots anteriores não mudam. O bytecode muda e, como o contrato não é atualizável, a correção só vale num contrato novo.
- **Custo:** `cobradoAteIndice[idMedidor]` guarda o maior índice já cobrado. Uma cobrança que começa nele ou depois (o faturamento normal e em lote) não pode sobrepor nada e dispensa a varredura: custo constante de ~403 mil de gás de execução, medido em Foundry (solc 0.8.35, otimizador 200 runs, armazenamento frio) com 1, 10, 50, 100 e 500 cobranças anteriores (403.229 a 403.283), contra ~398 mil antes da correção. Só o preenchimento de uma lacuna anterior e a rejeição de uma sobreposição dentro do trecho já cobrado ainda percorrem as cobranças do medidor (~6,7 mil por cobrança; 1.054.871 com 100 e 3.726.084 com 500). Pagas ou não, todas as cobranças contam: ignorar as pagas permitiria cobrar de novo consumo já pago.
- **Se lacunas antigas ficarem frequentes:** a próxima etapa seria uma lista ordenada por início com dica do chamador (custo constante também nas lacunas; exige parâmetro novo em `criarCobranca`, ou seja, mudança de ABI).
- **Implantação:** o contrato não é atualizável. O ambiente local recebe a correção no próximo `./docker/scripts/subir.sh`. A VPS recebeu a correção na reimplantação autorizada de 2026-10-21 (`vps-subir.sh --do-zero`; ver §4).

### B2 — Falha transitória de RPC tratada como rejeição definitiva (Baixa) — corrigido

- **Onde:** `services/oracle/src/blockchain.ts`, `getEstadoMedidor` e `getEstadoMedidorPorDispositivo`.
- **Problema (original):** qualquer erro de RPC ao ler o medidor virava `ErroBlockchain(..., 422)`. Pelo contrato HTTP com o dispositivo, 422 significa "descartar o payload". A ESP32 descarta o payload e só tenta de novo após 5 min (`intervaloReenvioRecusadoMs`), com nova `sequencia`, em vez de reenviar o mesmo payload a cada 10 s. Nada se perde: o período só avança com 2xx e a notificação de violação continua pendente. O efeito é a classificação errada da falha, atraso e uma `sequencia` consumida a cada tentativa enquanto o nó estiver fora.
- **Correção aplicada:** a função `codigoFalhaIdentidade` classifica a falha: revert do contrato (por exemplo `MedidorInvalido` em medidor inexistente) continua 422, e qualquer outra falha (RPC, rede) passa a 502. Dispositivo não registrado (`medidorDoDispositivo == 0`) continua 422.
- **Onde aparecia:** em `/leituras` só numa falha entre chamadas, porque `garantirOracleAutorizado` roda antes e já respondia 502 com o nó fora; em `/config-dispositivo` e `/ativacao`, sempre que o nó estava fora, porque a leitura do medidor é a primeira chamada ao RPC.
- **Testes:** dois casos novos em `test/reconciliacao.test.ts`: falha de RPC em `getMedidor`/`medidorDoDispositivo` → 502 sem simular transação; revert `MedidorInvalido` e dispositivo não registrado → 422. O primeiro falhava no código anterior (422 em vez de 502). A integração com Anvil confirma 422 para medidor inexistente com o revert real.
- **Compatibilidade:** muda só o código HTTP nesse caso de falha. O firmware trata 502 como transitório nas leituras (reenvia o mesmo payload) e, em `/config-dispositivo` e `/ativacao`, trata qualquer código diferente do sucesso como nova tentativa; o protocolo (`docs/protocol/esp32-oracle.md`, onde 502 já significa "RPC indisponível") não muda. Contrato, ABI e firmware não mudam.

### B3 — Lock do dispositivo retido enquanto aguarda recibo em `/config-dispositivo` (Baixa) — componente removido na `v0.24.0`

- **Situação:** o defeito estava em `syncRunningFirmware`, que esperava o recibo de `reportRunningFirmware` dentro de `comTravaDispositivo`. Com a remoção do relato de firmware em execução, `/config-dispositivo` não envia transação nem usa o lock: só lê o contrato. O achado deixou de existir.

### B4 — Propostas pendentes sobrevivem à troca de cliente (Baixa) — obsoleto na `v0.24.0`

- **Situação:** o achado tratava das propostas de firmware e de intervalo pendentes, que continuavam valendo para o cliente novo (corrigido e implantado na VPS em 2026-10-21, 7 testes Foundry). Com a remoção do OTA e do intervalo ajustável, não existem mais propostas desse tipo; a troca de cliente só afeta as cobranças futuras (`indiceLeituraEntradaCliente`). Os testes da seção B4 foram removidos junto com a funcionalidade.

### B5 — Mensagens internas devolvidas ao cliente HTTP (Baixa) — corrigido e implantado na VPS (2026-10-21)

- **Onde:** `services/oracle/src/servidor.ts` (bloco `catch` de `criarHandlerOracle`).
- **Problema (original):** `error.message` voltava no corpo da resposta, inclusive o texto do viem, que pode conter a URL do RPC (e uma chave de API embutida nela), e mensagens de erros inesperados, que podem conter caminhos de arquivo.
- **Correção aplicada:** a função `mensagemErroPublica` decide o texto do corpo. `ErroValidacao`, `ErroAtivacao` e `ErroBlockchain` 4xx têm texto fixo escrito pelo Oracle e voltam como estão; o 504 de confirmação também (só traz o hash público e "reenvie a mesma leitura"). `ErroBlockchain` 502 vira `blockchain indisponível, tente de novo mais tarde`, 500 vira `erro interno do Oracle`, e qualquer outro erro vira `erro inesperado na requisição`. O log do servidor continua com a mensagem completa.
- **Testes:** `test/resposta-erro.test.ts` cobre as mensagens preservadas e a ocultação de URL de RPC, chave de API e caminho de arquivo. As asserções existentes de texto (`sequence conflict`, `behind`, `energy counter decreased`, `retry the same reading`, motivos de revert) continuam passando na integração com Anvil (27/27).
- **Compatibilidade:** códigos HTTP inalterados; o ESP32 decide pelo status, não pelo texto. Um erro inesperado continua respondendo 400.

### B6 — `idDispositivo` aceito na ativação, mas recusado nas leituras (Baixa) — corrigido e implantado na VPS (2026-10-21)

- **Onde:** `validacao.ts` (`codificarIdDispositivo`) e `servidor.ts` (`getIdDispositivoAutenticado`), no Oracle; `cadastro.ts`, no Distributor.
- **Problema (original):** a ativação aceitava qualquer `idDispositivo` UTF-8 de até 32 bytes, mas o listener de leituras só aceita `[A-Za-z0-9._-]`, começando por letra ou dígito. Reproduzido com o Anvil: um medidor registrado como `-ESP-001` concluía a ativação com 201, provisionando a chave, e nunca conseguiria enviar leituras.
- **Correção aplicada:** `PADRAO_ID_DISPOSITIVO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/`, exportado de `validacao.ts`, vale para ativação, corpo das leituras e URI SAN (a expressão duplicada em `servidor.ts` foi removida). O Distributor aplica o mesmo formato no cadastro, com mensagem em pt-BR, depois das verificações existentes de vazio e de tamanho.
- **Testes:**
  - Unitários no Oracle e no Distributor com a mesma lista de IDs válidos (`ESP32-001`, `a.b_c-1`, 32 caracteres) e inválidos (vazio, 33 caracteres, espaço, acento, `-`/`.`/`_` iniciais).
  - Integração com rotas reais: ativação de `-ESP-001` → 422, chave on-chain continua zero, nonce do Oracle inalterado e token ainda válido; vazio e 33 caracteres → 422; leitura com `idDispositivo` fora do formato → 422, sem transação e sem leitura nova.
  - Os casos de formato e a ativação de `-ESP-001` falhavam no código anterior.
- **Compatibilidade:** contrato, ABI e firmware não mudam; todos os IDs em uso (`DEMO-00x`, `ESP-00x`, `ESP32-001`) seguem o formato.
- **Alinhamento futuro:** `isIdDispositivoValido` no firmware (`identidade_tls.cpp`) aceita `.`, `_` ou `-` no primeiro caractere, mais que o Oracle. Sem risco hoje, porque o ID compilado é `ESP32-001`.

### B7 — Novo download a cada consulta após falha de rede ou de gravação (Baixa) — componente removido na `v0.24.0`

- **Situação:** era o cliente OTA do firmware (`installFirmware`, espera progressiva de 10 min a 6 h, namespace NVS `ota`), corrigido e validado em bancada em 2026-10-21. O OTA foi removido; o defeito deixou de existir com ele.

### B9 — Log do OTA sem escape de caracteres de controle (Info) — componente removido na `v0.24.0`

- **Situação:** o servidor OTA (`services/ota/server.py`) foi removido junto com o OTA. O achado (injeção de sequências de terminal no log pelo caminho requisitado) deixou de existir com ele.

### B10 — Ativação sempre recusada no Oracle em container (Média) — corrigido e implantado na VPS (2026-10-21)

- **Onde:** `services/oracle/Dockerfile` (imagem `node:24-alpine`) e `src/ativacao-csr.ts`.
- **Problema (original):** `verificarCsrAtivacao` chama o binário `openssl req -verify`, que não existe na imagem. O `ENOENT` caía no mesmo `catch` de CSR inválido, e toda ativação respondia 422 `csrTls signature or format is invalid`, sem consumir o token. Achado ao provisionar o ESP32-001 na VPS; o teste de bancada anterior (documentado em `docs/ota-remoto.md`, removido na `v0.24.0`; está no histórico do Git) usou um Oracle rodando no host, que tem `openssl`.
- **Correção aplicada:** `apk add --no-cache openssl` no estágio de runtime da imagem (PR #8). O `docker/README.md` passou a indicar `node dist/src/ativacao-cli.js` para gerar o token no container, já que a imagem não tem `tsx`.
- **Validação:** `openssl version` dentro da imagem; na VPS, ativação 201, certificado emitido, leitura 201 e `/config-dispositivo` 200.
- **Pendente:** nenhum teste automatizado exercita a ativação dentro da imagem Docker; o CI só constrói a imagem.

### B11 — Cabeçalhos de segurança do nginx dos dApps nunca enviados (Baixa) — corrigido e implantado na VPS (2026-10-22)

- **Onde:** `docker/nginx/default.conf`.
- **Defeito:** `X-Content-Type-Options` e `X-Frame-Options DENY` estavam no bloco `server`, mas os dois `location` têm `add_header Cache-Control`. No nginx, um `add_header` no `location` anula os herdados do `server`, então nenhuma resposta levava os dois cabeçalhos. Sem `X-Frame-Options`, outro site podia abrir o dApp num `iframe` e induzir o usuário a assinar uma transação (clickjacking).
- **Correção:** os dois cabeçalhos repetidos em cada `location` e `server_tokens off`. Na VPS, o Caddy também aplica os cabeçalhos (§1).
- **Verificação:** `nginx -t` e cabeçalhos conferidos em produção, na página e nos assets.

## 3. Outras observações (sem defeito funcional confirmado)

- **Oracle:**
  - `provisionarDispositivo` aguarda o recibo sem timeout explícito (usa o padrão do viem) e com o lock do medidor retido.
  - `execFileSync("openssl")` bloqueia o event loop durante a verificação do CSR; só ocorre após token válido.
  - A verificação do SAN do CSR usa expressão regular sobre a saída `-text` do OpenSSL. O certificado final é emitido por `assinar-csr-cliente.sh`, que fixa o SAN.
  - Escritas concorrentes do arquivo de tokens pela CLI e pelo servidor não são coordenadas (a última vence).
  - O lock por dispositivo vale dentro de um processo; o desenho pressupõe uma única instância do Oracle.
  - Não há revogação (CRL) de certificados de cliente.
- **Contrato:** `revogarOracle` emite evento mesmo para endereço não autorizado; `getLeitura` com índice inválido reverte com panic `0x32`; `getUltimaLeitura` sem leituras reverte com `MedidorInvalido`.
- **Tipos:** `fatorPotencia` é `number` em `@tcc/types`, contrariando a regra de `bigint` para valores on-chain (o valor cabe com folga em `number`, de 0 a 1000).
- **Lint do Foundry:** `forge build` emite avisos `block-timestamp` e `missing-events-access-control`. Os de timestamp são esperados (prazos e tolerância de relógio dependem do bloco). Os de controle de acesso são falso-positivos: as funções emitem `OracleAutorizado`/`OracleRevogado`/`ClienteAssociado`.

## 4. Estado da VPS

Em 2026-10-21, com autorização do autor, a chain da VPS foi recriada com `./docker/scripts/vps-up.sh --fresh` sobre o commit `3036935` (B1, B2, B4, B6 e B9). O histórico de demonstração anterior foi descartado sem arquivamento, e o Seed recriou o cenário de demonstração (medidores 1 a 3). O contrato ficou no mesmo endereço `0x934355951De44913941732BE0fA27a29edc9f749` (mesmo deployer, nonce 0 numa chain nova). O B10 entrou no deploy seguinte (`dcba441`), que manteve a chain.

O ESP32-001 foi cadastrado pela primeira vez na VPS como **medidor 4** (o Seed ocupa 1 a 3), pelo dApp Distributor, com firmware 1.0.0 e sem cliente. O dispositivo teve a flash apagada e foi regravado com `METER_ID 4` e hosts/CAs da VPS em `secrets.h`, `tls_ca.h` e `tls_ota_ca.h` (ignorados pelo Git), e refez o enrollment completo. Verificado: chave pública on-chain, leitura `sequence = 1` aceita e `/device-config` com versão em execução e alvo 10000.

Em 2026-10-22 a VPS foi migrada para a `v0.23.0` (correções SC-1 a SC-4 da auditoria integral, que mudam a interface do contrato) com `vps-up.sh --fresh`, autorizado pelo autor.
- **Backup:** a chain anterior foi guardada antes da migração em `~/backups/tcc-v0.22-20261022-231428/` na VPS (`anvil.json` e `vps.env`, permissões 700/600).
- **Seed:** recriou os medidores 1 a 3 no mesmo endereço `0x934355951De44913941732BE0fA27a29edc9f749`.
- **ESP32-001:** era o medidor 4 e **não** foi recriado. Ele precisa ser cadastrado de novo pelo Distributor e refazer o enrollment (apagar a NVS, token novo).
- **Verificação das correções:** num fork descartável da chain da VPS, 19 de 19 verificações passaram.

No mesmo dia, Client, Distributor e RPC passaram a sair pelo Caddy com registros DNS-only, por causa do incidente de rede descrito em `docker/README.md` §9.

Em 2026-10-23 (verificado por SSH e RPC público):
- **Deploy:** os deploys de #22 e #23 falharam porque o túnel Cloudflare foi apagado no dashboard (`Unauthorized: Tunnel not found`) e o `cloudflared` unhealthy fazia o `up --wait` abortar antes da recarga do Caddyfile e dos smoke tests. Os contêineres novos tinham subido. O #24 tornou o `cloudflared` opcional (profile `tunnel`), e o `Deploy VPS` de `1a4c6c4` passou.
- **Chain:** contrato `0x9343…f749` com o bytecode atual (17.186 bytes), só os medidores 1 a 3 do Seed (`nextMeterId = 4`). **O ESP32-001 continua sem recadastro**, então nenhum dispositivo real envia leituras à VPS.

Em 2026-10-27 (verificado por SSH e RPC público), com autorização do autor:
- **Chain:** contrato `0x9343…f749`, só os medidores 1 a 3 do Seed. A chain não foi recriada.
- **ESP32-001:** flash apagada e regravada com o firmware `1.3.0` em `REAL` (calibração de bancada). Na chain, com a conta owner (#0) do Anvil via `cast send --unlocked` dentro do contêiner: `registerFirmware(10300, 0x415b…4dd8, 1, …)`, `authorizeFirmware`, `registerMeter` (`ESP32-001` → medidor 4) e `setMeterFirmware(4, 10300)`. Binário copiado para `services/ota/firmware/10300.bin`. Enrollment com token novo; CSR assinado com uma cópia temporária da Client CA (volume `tcc_client-ca` montado só leitura). Verificado: leituras `sequence` 1 a 4 aceitas (~221 V, 0,180 A, ~39 W), `isRunningFirmwareDivergent(4) = false`. O intervalo de envio ficou em 60 s durante o teste e voltou ao padrão (24 h).
- **Caso de demonstração (mesmo dia):** firmware `1.4.0` (`10400`, aquisição a cada 5 s, SHA-256 `0x4243…8703`) registrado, liberado e entregue por OTA ao medidor 4 (instalado, verificado no Oracle, rollback cancelado). Intervalo de envio de 300 s. Cliente novo `0x5848…088C` (carteira criada para a demonstração, com 100 ETH de teste via `anvil_setBalance`) associado ao medidor 4 com `setMeterCustomer`. Daqui em diante, firmware e intervalo do medidor 4 só mudam com aprovação desse cliente.

**Pendente de implantação** (resolvido com a migração de 2026-11-01, abaixo): duas mudanças de interface do contrato ainda não chegaram à VPS. O cancelamento de cobrança (`cancelBill`, `v0.23.0`, SC-5 parcial da auditoria integral) muda a ABI (função, evento, erros e o campo `Bill.cancelled`). A remoção do OTA (`v0.24.0`) muda `registerMeter` (recebe a versão informativa do firmware), `MeterRegistered` e retira as funções de firmware e de intervalo. Pela regra do `vps-decide.sh`, um merge não reimplanta o contrato: até uma migração deliberada com `vps-up.sh --fresh` (autorizada pelo autor, com backup como em 2026-10-22; uma única migração cobre as duas e também o papel de operador da branch `feat/autenticacao-distribuidora`, que ainda exige API e PostgreSQL na VPS: `docs/implantacao-e-migracao.md`), os dApps novos na VPS não decodificam o `getBill` do contrato antigo e não conseguem cadastrar medidores (`registerMeter` com três argumentos). Depois da migração, o ESP32-001 precisa ser cadastrado de novo (versão informativa do firmware, cliente) e refazer o enrollment; o firmware `1.4.0` já gravado continua compatível com o Oracle novo. O serviço `ota` e a porta 3443 deixam de existir (o deploy usa `--remove-orphans`).

Em 2026-11-01, com autorização do autor, a VPS foi migrada para a `v0.28.0` (nomes em pt-BR, ADR 0012), sem apagar a chain:
- **Backup:** `~/backups/tcc-v0.28-20261101-1334/` na VPS (700/600): `.env`, `.docker/`, `anvil.json` e `pg_dump` do banco da `v0.27.0`.
- **Preparação:** chaves do `.env` renomeadas (mesmos valores; o owner continua `0x837a…F1D8`). Volume `tcc_postgres-data` e `.docker/api.env` da `v0.27.0` apagados juntos.
- **Deploy:** o push do merge do #43 falhou em 0 s porque o `deploy-vps.yml` tinha YAML inválido; foi corrigido no #44, e o deploy rodou depois dele. O `vps-decidir.sh` respondeu `implantar:primeira-inicializacao`: `RegistroEnergia` em `0xe1cBd755Cda9575Cfb4659C3b4a3726020a1638a`, medidores 1 a 3 do `DadosIniciais` e relayer autorizado como operador. Os 8 serviços ficaram `healthy`, `readyz` respondeu `pronta` e os smoke tests passaram. O `EnergyRegistry` `0x9343…f749` continua na chain. O `.docker/api.env` nasceu com `0664` (corrigido à mão e no script, #46).
- **ESP32-001:** cadastrado como **medidor 4** com a conta owner via `cast send --unlocked` dentro do contêiner (`registrarMedidor("ESP32-001", "esp32-devkit-v1-001", 20000)`, sem cliente associado). Flash apagada, firmware `2.0.0` gravado, ativação com token novo (HTTP 201) e certificado assinado pela CA de cliente da VPS (`TLS_PROVISIONADO`). Chave Ed25519 nova: `0x9686…7839`.
- **Relógio da chain:** a primeira leitura voltou 422 (`TimestampInvalido`). O contêiner do Anvil foi recriado no deploy e retomou o relógio do último bloco salvo (31/10 16:32 UTC), ficando 77.042 s atrás do relógio real. Corrigido com `cast rpc evm_setTime $(date +%s)` dentro do contêiner, sem apagar a chain. A leitura seguinte (sequência 2) voltou 201 e foi registrada on-chain. O problema volta a cada reinício do Anvil depois de um período sem blocos (ver `CLAUDE.md`, operação e deploy).

No mesmo dia, a `v0.29.0` (#48, só o dApp Distributor: a tela Dispositivos foi unida a Medidores, e o CSV de Medidores ganhou a chave de assinatura) foi implantada pelo deploy automático do merge, sem migração: o CI e o `Deploy production` passaram, o `vps-decidir.sh` respondeu `manter` (mesmo `RegistroEnergia`) e o contêiner do Anvil não foi recriado, então o relógio da chain não atrasou. Verificado no bundle publicado em `distributor.<domínio>`: sem a rota `/dispositivos` e com a coluna "Chave de assinatura".

## 5. Situação dos achados

- **Corrigidos e implantados na VPS:** B1, B2, B5, B6, B10 e B11.
- **Componente removido na `v0.24.0` (OTA):** B3, B4, B7 e B9. Foram corrigidos ou aceitos antes da remoção; o registro fica como histórico da auditoria.
- **Sem correção planejada nesta etapa:** as observações da §3 e o roadmap da §1 (calibração, atestação, sensor físico de violação, RPC Gateway sem autenticação).

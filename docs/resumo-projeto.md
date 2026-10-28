# Resumo do projeto — Medição de energia com ESP32, Oracle e blockchain

> Material de estudo. Resume o que está implementado no repositório (`v0.20.0`; mudanças de contrato até a `v0.23.0` em [`contrato-inteligente.md`](contrato-inteligente.md)) e aponta o que ainda é etapa futura. Detalhes completos: [`README.md`](../README.md), [`firmware/esp32/README.md`](../firmware/esp32/README.md), [`services/ota/README.md`](../services/ota/README.md), [protocolo ESP32–Oracle](protocol/esp32-oracle.md) e [leitura consolidada periódica](leitura-consolidada.md).

## 1. A ideia em uma frase

Um medidor baseado em ESP32 mede (ou simula) o consumo de energia, **assina** cada leitura com uma chave própria, envia ao **Oracle**, que confere quem enviou e se os dados são válidos, e só então grava a leitura no contrato **`EnergyRegistry`** em uma blockchain (Anvil). Cliente e distribuidora consultam o mesmo contrato; a cobrança e o pagamento também acontecem on-chain.

```text
ESP32 ──(HTTPS + mTLS, leitura assinada)──▶ Oracle ──(transação)──▶ EnergyRegistry (Anvil)
  │                                                                    ▲
  ├──(HTTPS + mTLS, configuração remota)──▶ Oracle                     │
  └──(HTTPS, binário por versão)──▶ OTA        Client / Distributor ──┘ (JSON-RPC via RPC Gateway)
```

O que a blockchain garante: as leituras gravadas não são alteradas e as regras (sequência, timestamp, tamper, autorização) são aplicadas por código público. O que ela **não** garante: que o sensor está bem instalado, calibrado ou que o dispositivo não foi adulterado fisicamente.

## 2. Componentes e papel de cada um

| Componente | Onde | Papel |
|---|---|---|
| **Firmware ESP32** | `firmware/esp32/` | Mede tensão e corrente, calcula potência/energia, monta a leitura, assina com Ed25519 e envia ao Oracle por mTLS. Também faz enrollment e atualização OTA. |
| **Oracle** | `services/oracle/` | "Porteiro" entre o mundo físico e a blockchain. Recebe leituras (porta `3001`, mTLS obrigatório) e pedidos de enrollment (porta `3002`). Confere certificado, identidade on-chain, assinatura e dados; depois envia a transação `recordReading` (uma por resumo periódico) e reconcilia reenvios com o estado on-chain. Não guarda cadastro próprio de dispositivos: lê tudo do contrato a cada requisição. |
| **`EnergyRegistry`** | `contracts/src/EnergyRegistry.sol` | **Fonte da verdade.** Guarda medidores, chave pública de cada dispositivo, Oracles autorizados, firmware autorizado, leituras, estado de tamper, tarifa, faturas e pagamentos em ETH. É a autoridade final: mesmo que o Oracle erre, o contrato rejeita o que viola as regras. |
| **Anvil** | Docker | Nó EVM local (chain ID `31337`) do Foundry. Não é uma blockchain pública; serve para desenvolvimento e demonstração. |
| **Client** | `apps/client/` | dApp React do consumidor: vê medidores, leituras, consumo e faturas, paga com a carteira (MetaMask) e emite segunda via com QR code ou recibo. |
| **Distributor** | `apps/distributor/` | dApp React da distribuidora (dona do contrato): cadastra medidores, associa clientes, define tarifa, gerencia firmware e emite faturas. |
| **RPC Gateway** | `docker/rpc-gateway/` | Proxy entre navegadores e o Anvil na VPS. Só repassa métodos JSON-RPC de uma *allowlist*, limita tamanho/batch e aplica CORS; bloqueia métodos administrativos do nó. |
| **OTA** | `services/ota/` | Servidor HTTPS em Python que distribui os binários de firmware por versão. Não decide nada: qual versão instalar e o SHA-256 esperado vêm do contrato, via Oracle. |
| **Pacotes compartilhados** | `packages/{abi,config,types,ui}` | ABI do contrato, configuração de rede e tipos TypeScript usados por Oracle e dApps (`@tcc/abi`, `@tcc/config`, `@tcc/types`); `@tcc/ui` é o design system dos dApps. |
| **Infra / CI** | `compose*.yaml`, `docker/`, `.github/workflows/` | Docker Compose para o ambiente local e VPS; Cloudflare Tunnel publica Client, Distributor e RPC; GitHub Actions roda CI e faz deploy na VPS após push em `main`. |

> Sobre o "RDC": não existe componente com esse nome no projeto. Pelo contexto, o resumo trata do **RPC Gateway** (seção 2 acima e seção 8 abaixo).

## 3. Noções de eletricidade usadas na coleta

A rede elétrica residencial é **corrente alternada (CA)**: tensão e corrente oscilam como senoides, 50 ou 60 vezes por segundo (50/60 Hz).

- **Tensão (V, volts):** a "pressão" elétrica entre fase e neutro (ex.: 127 V ou 220 V). Na CA, o valor que importa é o **RMS** (valor eficaz): o equivalente em corrente contínua que produziria o mesmo aquecimento.
- **Corrente (A, ampères):** o "fluxo" de carga que passa pelo fio. Depende da carga ligada: lâmpada apagada ≈ 0 A; ligada, sobe.
- **Potência ativa (W, watts):** a energia realmente consumida por segundo. É a **média do produto** tensão × corrente instantâneas: `P = média(v(t) · i(t))`.
- **Potência aparente (VA):** `S = Vrms × Irms`. É o que a rede "entrega", incluindo a parte que vai e volta sem ser consumida.
- **Fator de potência (FP):** `FP = P / S`, entre 0 e 1. Resistências (lâmpada incandescente, chuveiro) ficam perto de 1; motores e fontes chaveadas ficam abaixo.
- **Energia (Wh / kWh):** potência acumulada no tempo, `E = Σ P · Δt`. É isso que a distribuidora cobra (1 kWh = 1000 Wh).

### Como a ESP32 mede

| Item | Valor no projeto |
|---|---|
| Sensor de tensão | **ZMPT101B** (transformador de tensão isolado) → `GPIO35` (ADC1) |
| Sensor de corrente | **ZMCT103C** (transformador de corrente) → `GPIO34` (ADC1) |
| ADC | 12 bits (0 a 4095), atenuação 11 dB |
| Amostragem | 4000 amostras/s, janela de 4000 amostras (≈ 1 s ≈ 50–60 ciclos da rede) |
| Intervalo entre medições | 10 s (`measurementIntervalMs`); cada medição soma `P · Δt` ao contador |
| Checkpoint do contador na NVS | 5 min (`ENERGY_CHECKPOINT_INTERVAL_MS`) e antes de cada envio |
| Intervalo entre envios ao Oracle | 24 h (`REPORT_INTERVAL_MS`, configurável; ex.: 30 s em demonstração) |

A ESP32 **nunca** é ligada direto na rede: os módulos entregam um sinal pequeno e isolado, centrado em torno da metade da escala do ADC. O cálculo (`sensor_math.cpp`) em cada janela é:

1. **Offset:** a média das amostras de cada canal é o "zero" do sinal e é subtraída.
2. **RMS:** `√(média(amostra²))` para tensão e corrente (`calculateRms`).
3. **Potência ativa:** média de `v · i` com as amostras sincronizadas (`activePower`).
4. **Potência aparente e FP:** `Vrms · Irms` e `P / S` (`apparentPower`, `powerFactor`); FP = 0 se `S` < 0,1 VA.
5. **Energia:** `EnergyAccumulator` soma `P · Δt` a cada ciclo, formando um contador acumulado em Wh.
6. **Clipping:** se as amostras chegarem a menos de 50 contagens de 0 ou 4095, há aviso (sinal saturado).

**Bruto × calibrado.** Os valores do ADC são "contagens", não volts ou ampères. Eles ficam em `RawMeasurement`. Só `convertRawMeasurement` aplica os fatores de calibração (`voltageFactor`, `currentFactor`) e gera a `Measurement` oficial. Os fatores vêm de uma calibração de bancada (2026-10-27): tensão contra um multímetro (222 V) e corrente contra uma lâmpada incandescente de 40 W. O medidor mede ~39 W para a lâmpada (−2,6 %) e envia leituras `REAL`. Não é calibração metrológica: um único ponto de carga, referência de corrente nominal e sem correção de fase.

### Modos do firmware (`Config::firmwareMode`)

| Modo | Mede sensores? | Assina e envia? | Uso |
|---|---|---|---|
| `SENSOR_TEST` | Sim | **Nunca** | Diagnóstico serial para calibração. |
| `SIMULATION` (atual) | Não | Sim | Exercita o protocolo completo com carga fixa (220 V, 1 A, 220 W, FP 1,0); a energia cumulativa cresce 220 Wh por hora de tempo real. |
| `REAL` | Sim | Só se `calibrationValid = true` | Operação real (modo atual, calibração de bancada). |

## 4. O que a ESP32 envia

Cada leitura é um `POST https://<oracle>:3001/readings` com JSON:

| Campo | Significado | Unidade / formato |
|---|---|---|
| `meterId` | Número do medidor no contrato | inteiro |
| `deviceId` | Identificador do dispositivo (ex.: `ESP32-001`) | texto, até 32 bytes |
| `sequence` | Contador que só cresce, salvo na NVS antes de cada envio | inteiro |
| `timestamp` | Hora da medição (via NTP) | segundos Unix |
| `voltageMv` | Tensão RMS | milivolts |
| `currentMa` | Corrente RMS | miliampères |
| `activePowerMw` | Potência ativa | miliwatts |
| `energyWh` | Energia acumulada (contador) | watt-hora |
| `powerFactor` | Fator de potência × 1000 | 0 a 1000 |
| `tamperDetected` | Indicador de violação do medidor | `true` / `false` |
| `signature` | Assinatura Ed25519 de tudo acima | 64 bytes em hex |

Por que **inteiros em mili-unidades**? Solidity não tem ponto flutuante, e firmware, Oracle e contrato precisam gerar exatamente os mesmos bytes para que hash e assinatura batam. `1000` em `powerFactor` = FP 1,0.

Não são enviados: potência aparente, valores brutos do ADC e a versão do firmware.

**Tamper.** Ainda não há sensor físico de lacre. O estado vem de um simulador (`t` no Serial alterna, `r` mostra). Mesmo assim, o campo entra na mensagem assinada; no contrato ele é *latched*: depois de um `true`, uma leitura com `false` é rejeitada. Na primeira detecção, o firmware grava a pendência na NVS e envia na hora uma leitura extra, sem esperar o período; a pendência só some quando o Oracle confirma, e depois disso toda leitura sai com `tamperDetected=true`, mesmo após reboot.

**Quando a ESP32 envia.** Não a cada medição: um resumo por período (24 h por padrão) com o contador cumulativo e a última amostra de V/I/P/FP, mais a leitura extra de tamper. Se a resposta for ambígua (timeout, 5xx, rede), reenvia o mesmo payload; o Oracle confere o estado on-chain e responde `200` se aquela leitura exata já estiver registrada, sem gerar outra transação.

## 5. Segurança da leitura: duas chaves e dois hashes

**Duas chaves, finalidades diferentes** (nunca misturadas):

- **Ed25519** — identidade do *conteúdo*. Gerada na própria ESP32 no primeiro boot e guardada na NVS. Assina cada leitura e a prova de posse do enrollment. A chave pública fica registrada no contrato (`publicKey == 0` significa não provisionado).
- **ECDSA P-256** — identidade do *canal* (TLS). Usada no mTLS: a ESP32 apresenta um certificado cliente com `urn:tcc:device:<deviceId>`. O certificado é assinado offline pelo administrador, nunca pelo Oracle.

**Dois hashes, finalidades diferentes:**

- **SHA-256 do texto canônico** — os campos em ordem fixa, um por linha (`version=1`, `meterId=…`, …, `tamperDetected=…`). É o que a ESP32 assina e o Oracle verifica (`protocol.cpp` ↔ `canonical.ts`).
- **`keccak256(abi.encode(...))`** — o `dataHash` on-chain, que o Oracle calcula e o contrato recalcula em `recordReading`.

**Caminho de uma leitura:**

1. ESP32 mede a cada 10 s e acumula energia; quando o período vence (ou há tamper) → reserva `sequence` → monta texto canônico → SHA-256 → assina com Ed25519 → envia por mTLS.
2. Oracle extrai o `deviceId` do certificado, busca a identidade no contrato, confere se bate com o JSON, valida os campos e verifica a assinatura com a chave pública on-chain.
3. Oracle calcula o `dataHash` e envia `recordReading`.
4. O contrato exige: Oracle autorizado, medidor ativo, **firmware autorizado**, `sequence` e `timestamp` estritamente crescentes (timestamp no máximo 5 min no futuro), `powerFactor ≤ 1000`, tamper não "desfeito", `energyWh` não menor que o último confirmado (`Meter.lastEnergyWh`) e `dataHash` correto. Então grava e emite `ReadingRecorded` e `EnergySummaryRecorded` (contador anterior, atual e consumo do período).

**Enrollment (cadastro do dispositivo):** a distribuidora registra o medidor; o operador gera um token de uso único (256 bits, expira em 15 min) e o envia pela serial (`e:<token>`). A ESP32 manda à porta `3002` o token, a chave pública Ed25519, uma prova de posse e um CSR TLS. O Oracle grava a chave no contrato (`provisionDevice`, só uma vez). O administrador assina o CSR e o certificado volta à ESP32 pela serial (`c:<base64>`). Só então as leituras são liberadas.

## 6. Secure Boot e Flash Encryption

Ambos são recursos de hardware da ESP32 para proteger o **próprio dispositivo**, algo que TLS e assinatura de leituras não cobrem.

### Secure Boot V2

- **O que é:** na inicialização, a ROM da ESP32 verifica a assinatura digital (RSA-3072) do bootloader, e o bootloader verifica a da aplicação. Imagem sem assinatura válida não roda. Isso impede gravar um firmware malicioso que, por exemplo, assinasse leituras falsas com a chave do dispositivo.
- **Como funciona:** o *digest* da chave pública é gravado em **eFuses** (bits gravados uma única vez, irreversíveis). A chave privada de assinatura fica fora do dispositivo e do repositório.
- **Estado no projeto: PREPARADO, NÃO ATIVO.** O env `esp32dev_secureboot` já gera `bootloader-signed.bin` e `firmware-signed.bin`, mas nenhum eFuse foi gravado. A placa segue no env `esp32dev` e aceita firmware sem assinatura. Ativar é irreversível: depois disso só imagens assinadas com aquela chave são aceitas, sem rotação de chave.

### Flash Encryption

- **O que é:** cifra o conteúdo da memória flash com uma chave guardada em eFuse e inacessível ao software. Quem ler a flash fisicamente (via USB ou removendo o chip) obtém apenas dados cifrados.
- **Por que importa aqui:** as chaves privadas Ed25519 e TLS ficam na **NVS**, dentro da flash. Sem Flash Encryption, quem tiver acesso físico à placa pode extraí-las e se passar pelo medidor.
- **Estado no projeto: NÃO IMPLEMENTADO.** É etapa futura do roadmap.

Secure Boot e Flash Encryption se complementam: um garante que só código confiável roda, o outro que os segredos não podem ser lidos da memória.

## 7. Papel do OTA

**OTA (*Over-The-Air*)** é a atualização de firmware pela rede, sem cabo USB.

A distribuidora propõe a atualização pelo dApp, o cliente decide com a própria carteira, o contrato guarda a decisão e o ESP32 obedece ao valor vigente:

1. O operador compila a versão nova (`FIRMWARE_VERSION`) e publica o binário no OTA (`publish-firmware.py`), que imprime o SHA-256.
2. No dApp Distributor (página **Firmware**), a distribuidora registra a versão com esse SHA-256, um nível de segurança e as notas da versão (`registerFirmware`), libera (`authorizeFirmware`) e a **propõe** ao medidor (`proposeMeterFirmware`). Na mesma tela pode propor um novo **intervalo de envio**. Medidor ainda sem cliente recebe a versão diretamente.
3. **O cliente decide** no dApp Client (página **Atualizações**), com a própria carteira: aprova ou recusa. Só uma atualização de **segurança** (nível maior) não pode ser recusada, e mesmo ela só pode ser aplicada após **7 dias de aviso** público, por qualquer conta. O contrato impõe essas regras.
4. A cada 5 min (ou com `o` na serial) o ESP32 consulta o Oracle por mTLS (`POST /device-config`), informando a versão que está rodando. O Oracle registra essa versão on-chain quando ela muda (`reportRunningFirmware`) e devolve a versão alvo, o hash e o intervalo lidos do contrato.
5. Se a versão vigente for diferente da que ele executa, o ESP32 baixa `/firmware/<versão>.bin` do OTA, calcula o SHA-256 durante a gravação e só finaliza (`Update.end`) se ele for **igual ao hash registrado no contrato**. Qualquer erro aborta, e a medição continua na versão antiga.
6. **Rollback automático:** a imagem nova começa "pendente de verificação"; só é confirmada depois de falar com o Oracle. Se travar ou não conseguir em 10 min, o bootloader volta para a anterior.
7. **Anti-rollback:** o contrato não aceita atribuir versão com nível de segurança menor, e o ESP32 guarda um piso na NVS e recusa versões abaixo dele. Voltar para uma versão anterior com o **mesmo** nível é permitido (é o rollback comandado).

A versão on-chain é um número: `1.1.0` → `10100` (`major*10000 + minor*100 + patch`). Detalhes e roteiro de demonstração: [OTA remoto](ota-remoto.md).

**Limites atuais:**

- O binário não é assinado e o Secure Boot não está ativo. O hash chega ao ESP32 através do Oracle; um Oracle comprometido poderia indicar outro hash.
- A versão em execução é **autodeclarada** pelo dispositivo autenticado, e não uma atestação de hardware.
- O piso anti-rollback fica na NVS (apagável com acesso físico), não em eFuse.

## 8. RPC Gateway

Os dApps não têm backend: falam JSON-RPC direto com a blockchain, e as transações são assinadas na carteira do usuário (`eth_sendRawTransaction`). Na VPS, o navegador **nunca** acessa o Anvil diretamente; passa por `rpc.<domínio>` (Cloudflare Tunnel) → **RPC Gateway** → Anvil.

O gateway:

- encaminha só métodos de uma *allowlist* (`ALLOWED_METHODS` em `docker/rpc-gateway/server.js`) e responde `method not allowed` ao resto;
- bloqueia métodos administrativos do Anvil e de contas desbloqueadas (que permitiriam, por exemplo, gastar ETH de contas do nó);
- limita tamanho do corpo e de batch, e aplica CORS só às origens configuradas (inclusive extensões como MetaMask).

Não faz autenticação de usuário nem *rate limit*: reduz a superfície exposta, mas não impede abuso de tráfego. Localmente, os apps falam direto com o Anvil em `127.0.0.1:8545`.

## 9. Faturamento e pagamento on-chain

1. A distribuidora associa um cliente ao medidor (`setMeterCustomer`) e define a tarifa em wei por Wh (`setTariff`).
2. `createBill` escolhe duas leituras on-chain: `consumo = energyWh(final) − energyWh(inicial)`. Rejeita contador decrescente, consumo zero e período já faturado. Valor = consumo × tarifa, congelando a tarifa vigente.
3. O cliente paga pelo Client com `payBill`, enviando o valor exato em ETH; o contrato marca a fatura como paga e transfere ao owner.

Com uma leitura por período, cada entrada do histórico on-chain é um snapshot (diário, por padrão) do contador; a fatura entre dois snapshots cobra exatamente o consumo do intervalo. No modo `SIMULATION` o contador cresce com o tempo, então leituras da ESP32 também geram consumo positivo; o cenário de demonstração continua vindo de `contracts/script/Seed.s.sol`.

## 10. O que está protegido e o que ainda não está

| Protegido hoje | Ainda não protegido (roadmap) |
|---|---|
| Canal cifrado e autenticação mútua (mTLS) | Calibração metrológica (hoje só de bancada) |
| Integridade e autoria de cada leitura (Ed25519) | Sensor físico de tamper/lacre |
| Replay básico (`sequence` persistente e crescente) | Extração física das chaves (NVS não é *secure element*) |
| Vínculo on-chain `deviceId` ↔ `meterId` ↔ chave pública | **Secure Boot** (preparado, não ativo) |
| Enrollment com token temporário e prova de posse | **Flash Encryption** |
| Regras de leitura e tamper *latched* aplicadas pelo contrato | OTA com binário assinado, anti-rollback em eFuse e atestação da versão em execução (hoje: hash on-chain via Oracle, piso na NVS e versão autodeclarada) |
| Contador cumulativo persistido (NVS) e não decrescente (firmware e contrato) | Perda de até 5 min de energia num reset inesperado (checkpoint) |
| Reenvio idempotente: timeout não gera transação duplicada | Partição NVS dedicada para o contador |

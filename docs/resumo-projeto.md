# Resumo do projeto — Medição de energia com ESP32, Oracle e blockchain

> Material de estudo. Resume o que está implementado no repositório (`v0.28.0`: comportamento da `v0.24.0`, sem atualização remota de firmware, e nomes em pt-BR da ADR 0012; regras do contrato em [`contrato-inteligente.md`](contrato-inteligente.md)) e aponta o que ainda é etapa futura. Detalhes completos: [`README.md`](../README.md), [`firmware/esp32/README.md`](../firmware/esp32/README.md), [protocolo ESP32–Oracle](protocol/esp32-oracle.md) e [leitura consolidada periódica](leitura-consolidada.md).

## 1. A ideia em uma frase

Um medidor baseado em ESP32 mede (ou simula) o consumo de energia, **assina** cada leitura com uma chave própria, envia ao **Oracle**, que confere quem enviou e se os dados são válidos, e só então grava a leitura no contrato **`RegistroEnergia`** em uma blockchain (Anvil). Cliente e distribuidora consultam o mesmo contrato; a cobrança e o pagamento também acontecem on-chain.

```text
ESP32 ──(HTTPS + mTLS, leitura assinada)──▶ Oracle ──(transação)──▶ RegistroEnergia (Anvil)
  │                                                                    ▲
  └──(HTTPS + mTLS, trava de violação)──▶ Oracle     Client / Distributor ──┘ (JSON-RPC via RPC Gateway)
```

O que a blockchain garante: as leituras gravadas não são alteradas e as regras (sequência, timestamp, violação, autorização) são aplicadas por código público. O que ela **não** garante: que o sensor está bem instalado, calibrado ou que o dispositivo não foi adulterado fisicamente.

## 2. Componentes e papel de cada um

| Componente | Onde | Papel |
|---|---|---|
| **Firmware ESP32** | `firmware/esp32/` | Mede tensão e corrente, calcula potência/energia, monta a leitura, assina com Ed25519 e envia ao Oracle por mTLS. Também faz a ativação e consulta ao Oracle a trava de violação. Não se atualiza pela rede. |
| **Oracle** | `services/oracle/` | "Porteiro" entre o mundo físico e a blockchain. Recebe leituras (porta `3001`, mTLS obrigatório) e pedidos de ativação (porta `3002`). Confere certificado, identidade on-chain, assinatura e dados; depois envia a transação `registrarLeitura` (uma por resumo periódico) e reconcilia reenvios com o estado on-chain. Não guarda cadastro próprio de dispositivos: lê tudo do contrato a cada requisição. |
| **`RegistroEnergia`** | `contracts/src/RegistroEnergia.sol` | **Fonte da verdade.** Guarda medidores, chave pública de cada dispositivo, Oracles autorizados, a versão informativa do firmware, leituras, estado de violação, tarifa, faturas e pagamentos em ETH. É a autoridade final: mesmo que o Oracle erre, o contrato rejeita o que viola as regras. |
| **Anvil** | Docker | Nó EVM local (chain ID `31337`) do Foundry. Não é uma blockchain pública; serve para desenvolvimento e demonstração. |
| **Client** | `apps/client/` | dApp React do consumidor: vê medidores, leituras, consumo e faturas, paga com a carteira (MetaMask) e emite segunda via com QR code ou recibo. |
| **Distributor** | `apps/distributor/` | dApp React da distribuidora (dona do contrato): cadastra medidores, associa clientes, define tarifa e emite faturas. |
| **RPC Gateway** | `docker/rpc-gateway/` | Proxy entre navegadores e o Anvil na VPS. Só repassa métodos JSON-RPC de uma *allowlist*, limita tamanho/batch e aplica CORS; bloqueia métodos administrativos do nó. |
| **Pacotes compartilhados** | `packages/{abi,config,types,ui}` | ABI do contrato, configuração de rede e tipos TypeScript usados por Oracle e dApps (`@tcc/abi`, `@tcc/config`, `@tcc/types`); `@tcc/ui` é o design system dos dApps. |
| **Infra / CI** | `compose*.yaml`, `docker/`, `.github/workflows/` | Docker Compose para o ambiente local e VPS; Cloudflare Tunnel publica Client, Distributor e RPC; GitHub Actions roda CI e faz deploy na VPS após push em `main`. |

> Sobre o "RDC": não existe componente com esse nome no projeto. Pelo contexto, o resumo trata do **RPC Gateway** (seção 2 acima e seção 7 abaixo).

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
| Intervalo entre medições | 5 s (`intervaloMedicaoMs`); cada medição soma `P · Δt` ao contador |
| Checkpoint do contador na NVS | 5 min (`INTERVALO_GRAVACAO_ENERGIA_MS`) e antes de cada envio |
| Intervalo entre envios ao Oracle | 24 h (`INTERVALO_ENVIO_MS`, configurável; ex.: 30 s em demonstração) |

A ESP32 **nunca** é ligada direto na rede: os módulos entregam um sinal pequeno e isolado, centrado em torno da metade da escala do ADC. O cálculo (`calculo_sensores.cpp`) em cada janela é:

1. **Offset:** a média das amostras de cada canal é o "zero" do sinal e é subtraída.
2. **RMS:** `√(média(amostra²))` para tensão e corrente (`calcularRms`).
3. **Potência ativa:** média de `v · i` com as amostras sincronizadas (`potenciaAtiva`).
4. **Potência aparente e FP:** `Vrms · Irms` e `P / S` (`potenciaAparente`, `fatorPotencia`); FP = 0 se `S` < 0,1 VA.
5. **Energia:** `AcumuladorEnergia` soma `P · Δt` a cada ciclo, formando um contador acumulado em Wh.
6. **Clipping:** se as amostras chegarem a menos de 50 contagens de 0 ou 4095, há aviso (sinal saturado).

**Bruto × calibrado.** Os valores do ADC são "contagens", não volts ou ampères. Eles ficam em `MedicaoBruta`. Só `converterMedicaoBruta` aplica os fatores de calibração (`fatorTensao`, `fatorCorrente`) e gera a `Medicao` oficial. Os fatores vêm de uma calibração de bancada (2026-10-27): tensão contra um multímetro (222 V) e corrente contra uma lâmpada incandescente de 40 W. O medidor mede ~39 W para a lâmpada (−2,6 %) e envia leituras `REAL`. Não é calibração metrológica: um único ponto de carga, referência de corrente nominal e sem correção de fase.

### Modos do firmware (`Config::modoFirmware`)

| Modo | Mede sensores? | Assina e envia? | Uso |
|---|---|---|---|
| `TESTE_SENSOR` | Sim | **Nunca** | Diagnóstico serial para calibração. |
| `SIMULACAO` (atual) | Não | Sim | Exercita o protocolo completo com carga fixa (220 V, 1 A, 220 W, FP 1,0); a energia cumulativa cresce 220 Wh por hora de tempo real. |
| `REAL` | Sim | Só se `calibracaoValida = true` | Operação real (modo atual, calibração de bancada). |

## 4. O que a ESP32 envia

Cada leitura é um `POST https://<oracle>:3001/leituras` com JSON:

| Campo | Significado | Unidade / formato |
|---|---|---|
| `idMedidor` | Número do medidor no contrato | inteiro |
| `idDispositivo` | Identificador do dispositivo (ex.: `ESP32-001`) | texto, até 32 bytes |
| `sequencia` | Contador que só cresce, salvo na NVS antes de cada envio | inteiro |
| `timestamp` | Hora da medição (via NTP) | segundos Unix |
| `tensaoMv` | Tensão RMS | milivolts |
| `correnteMa` | Corrente RMS | miliampères |
| `potenciaAtivaMw` | Potência ativa | miliwatts |
| `energiaWh` | Energia acumulada (contador) | watt-hora |
| `fatorPotencia` | Fator de potência × 1000 | 0 a 1000 |
| `violacaoDetectada` | Indicador de violação do medidor | `true` / `false` |
| `assinatura` | Assinatura Ed25519 de tudo acima | 64 bytes em hex |

Por que **inteiros em mili-unidades**? Solidity não tem ponto flutuante, e firmware, Oracle e contrato precisam gerar exatamente os mesmos bytes para que hash e assinatura batam. `1000` em `fatorPotencia` = FP 1,0.

Não são enviados: potência aparente, valores brutos do ADC e a versão do firmware (que fica no cadastro do medidor, só como informação).

**Violação.** Ainda não há sensor físico de lacre. O estado vem de um simulador (`t` no Serial alterna, `r` mostra). Mesmo assim, o campo entra na mensagem assinada; no contrato ele trava: depois de um `true`, uma leitura com `false` é rejeitada. Na primeira detecção, o firmware grava a pendência na NVS e envia na hora uma leitura extra, sem esperar o período; a pendência só some quando o Oracle confirma, e depois disso toda leitura sai com `violacaoDetectada=true`, mesmo após reboot.

**Quando a ESP32 envia.** Não a cada medição: um resumo por período (24 h por padrão) com o contador cumulativo e a última amostra de V/I/P/FP, mais a leitura extra de violação. Se a resposta for ambígua (timeout, 5xx, rede), reenvia o mesmo payload; o Oracle confere o estado on-chain e responde `200` se aquela leitura exata já estiver registrada, sem gerar outra transação.

## 5. Segurança da leitura: duas chaves e dois hashes

**Duas chaves, finalidades diferentes** (nunca misturadas):

- **Ed25519** — identidade do *conteúdo*. Gerada na própria ESP32 no primeiro boot e guardada na NVS. Assina cada leitura e a prova de posse da ativação. A chave pública fica registrada no contrato (`chavePublica == 0` significa não provisionado).
- **ECDSA P-256** — identidade do *canal* (TLS). Usada no mTLS: a ESP32 apresenta um certificado cliente com `urn:tcc:dispositivo:<idDispositivo>`. O certificado é assinado offline pelo administrador, nunca pelo Oracle.

**Dois hashes, finalidades diferentes:**

- **SHA-256 do texto canônico** — os campos em ordem fixa, um por linha (`versao=2`, `idMedidor=…`, …, `violacaoDetectada=…`). É o que a ESP32 assina e o Oracle verifica (`protocolo.cpp` ↔ `canonico.ts`).
- **`keccak256(abi.encode(...))`** — o `hashDados` on-chain, que o Oracle calcula e o contrato recalcula em `registrarLeitura`.

**Caminho de uma leitura:**

1. ESP32 mede a cada 5 s e acumula energia; quando o período vence (ou há violação) → reserva `sequencia` → monta texto canônico → SHA-256 → assina com Ed25519 → envia por mTLS.
2. Oracle extrai o `idDispositivo` do certificado, busca a identidade no contrato, confere se bate com o JSON, valida os campos e verifica a assinatura com a chave pública on-chain.
3. Oracle calcula o `hashDados` e envia `registrarLeitura`.
4. O contrato exige: Oracle autorizado, medidor ativo, `sequencia` e `timestamp` estritamente crescentes (timestamp no máximo 5 min no futuro), `fatorPotencia ≤ 1000`, violação não "desfeito", `energiaWh` não menor que o último confirmado (`Medidor.ultimaEnergiaWh`) e `hashDados` correto. Então grava e emite `LeituraRegistrada` e `ResumoEnergiaRegistrado` (contador anterior, atual e consumo do período).

**Ativação (cadastro do dispositivo):** a distribuidora registra o medidor; o operador gera um token de uso único (256 bits, expira em 15 min) e o envia pela serial (`e:<token>`). A ESP32 manda à porta `3002` o token, a chave pública Ed25519, uma prova de posse e um CSR TLS. O Oracle grava a chave no contrato (`provisionarDispositivo`, só uma vez). O administrador assina o CSR e o certificado volta à ESP32 pela serial (`c:<base64>`). Só então as leituras são liberadas.

## 6. Atualização de firmware (fora do escopo)

Este protótipo **não** atualiza o firmware pela rede. Por orientação do orientador (2026-10-28), cada ESP32 sai com um firmware gravado e certificado (Inmetro) antes da instalação. A versão gravada é registrada, só como informação, no cadastro do medidor (`registrarMedidor`) e pode ser corrigida pela distribuidora; o contrato não a usa para aceitar ou recusar leituras, e o intervalo de envio (24 h) é fixo no firmware.

Uma versão anterior do projeto (`v0.20.0` a `v0.23.0`) tinha OTA controlado on-chain: catálogo de firmware com SHA-256, proposta da distribuidora, aprovação do cliente, rollback do bootloader e piso anti-rollback. Isso foi removido; o histórico está no Git.

**Consequência para a segurança:** sem OTA, a integridade do software depende da certificação e da gravação física do dispositivo. Nada on-chain verifica o que o ESP32 executa.

## 7. RPC Gateway

Os dApps não têm backend: falam JSON-RPC direto com a blockchain, e as transações são assinadas na carteira do usuário (`eth_sendRawTransaction`). Na VPS, o navegador **nunca** acessa o Anvil diretamente; passa por `rpc.<domínio>` (Cloudflare Tunnel) → **RPC Gateway** → Anvil.

O gateway:

- encaminha só métodos de uma *allowlist* (`METODOS_PERMITIDOS` em `docker/rpc-gateway/servidor.js`) e responde `método não permitido` ao resto;
- bloqueia métodos administrativos do Anvil e de contas desbloqueadas (que permitiriam, por exemplo, gastar ETH de contas do nó);
- limita tamanho do corpo e de batch, e aplica CORS só às origens configuradas (inclusive extensões como MetaMask).

Não faz autenticação de usuário nem *rate limit*: reduz a superfície exposta, mas não impede abuso de tráfego. Localmente, os apps falam direto com o Anvil em `127.0.0.1:8545`.

## 8. Faturamento e pagamento on-chain

1. A distribuidora associa um cliente ao medidor (`setClienteMedidor`) e define a tarifa em wei por Wh (`setTarifa`).
2. `criarCobranca` escolhe duas leituras on-chain: `consumo = energiaWh(final) − energiaWh(inicial)`. Rejeita contador decrescente, consumo zero e período já faturado. Valor = consumo × tarifa, congelando a tarifa vigente.
3. O cliente paga pelo Client com `pagarCobranca`, enviando o valor exato em ETH; o contrato marca a fatura como paga e transfere ao owner.

Com uma leitura por período, cada entrada do histórico on-chain é um snapshot (diário, por padrão) do contador; a fatura entre dois snapshots cobra exatamente o consumo do intervalo. No modo `SIMULACAO` o contador cresce com o tempo, então leituras da ESP32 também geram consumo positivo; o cenário de demonstração continua vindo de `contracts/script/DadosIniciais.s.sol`.

## 9. O que está protegido e o que ainda não está

| Protegido hoje | Ainda não protegido (roadmap) |
|---|---|
| Canal cifrado e autenticação mútua (mTLS) | Calibração metrológica (hoje só de bancada) |
| Integridade e autoria de cada leitura (Ed25519) | Sensor físico de violação/lacre |
| Replay básico (`sequencia` persistente e crescente) | Extração física das chaves (NVS não é *secure element*) |
| Vínculo on-chain `idDispositivo` ↔ `idMedidor` ↔ chave pública | |
| Ativação com token temporário e prova de posse | |
| Regras de leitura e trava de violação aplicadas pelo contrato | Integridade do firmware instalado e atestação da versão (sem OTA: depende da certificação e da gravação física; a versão no cadastro é só informativa) |
| Contador cumulativo persistido (NVS) e não decrescente (firmware e contrato) | Perda de até 5 min de energia num reset inesperado (checkpoint) |
| Reenvio idempotente: timeout não gera transação duplicada | Partição NVS dedicada para o contador |

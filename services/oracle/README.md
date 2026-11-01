# Oracle

Serviço backend que recebe leituras via mTLS obrigatório e as publica no contrato `RegistroEnergia` existente. A ativação inicial usa um listener HTTPS de bootstrap separado.

Fluxo:

```text
HTTPS + mTLS POST /leituras -> identidade on-chain -> Ed25519 -> viem -> RegistroEnergia
HTTPS + mTLS POST /config-dispositivo -> trava de violação lida do contrato (sem transação)
HTTPS POST /ativacao (bootstrap) -> token + prova Ed25519 + CSR TLS
```

O serviço verifica assinaturas Ed25519 de dispositivos ESP32 registrados antes de contatar o contrato.
Não armazena nada em banco de dados e não distribui binários: `/config-dispositivo` só repassa ao ESP32 a trava de violação que está no contrato, para ele limpar a trava local quando a distribuidora regulariza o medidor (protocolo em [`docs/protocol/esp32-oracle.md`](../../docs/protocol/esp32-oracle.md#consulta-da-trava-de-violação-post-config-dispositivo)). Não há OTA nem intervalo de envio remoto.

## Requisitos

- Node.js 24 ou versão moderna compatível
- npm
- Foundry (`forge` e `anvil`)
- Uma wallet de Oracle autorizada e financiada com gas nativo

O serviço usa a ABI gerada em `packages/abi`. O contrato Solidity continua sendo a fonte de verdade.

## Instalação

A partir deste diretório:

```sh
npm install
```

## Configuração

Copie `.env.example` para `.env` e defina:

```dotenv
ORACLE_URL_RPC=http://127.0.0.1:8545
ORACLE_CHAVE_PRIVADA=0x...
ENDERECO_REGISTRO_ENERGIA=0x...
ORACLE_PORTA=3001
ORACLE_PORTA_ATIVACAO=3002
ORACLE_HOST_ESCUTA=0.0.0.0
TLS_CAMINHO_CERT=./certs/server.crt
TLS_CAMINHO_CHAVE=./certs/server.key
TLS_CAMINHO_CA_CLIENTE=./certs/client-ca.crt
ORACLE_CAMINHO_TOKENS_ATIVACAO=./data/tokens-ativacao.json
ORACLE_VALIDADE_TOKEN_ATIVACAO_SEGUNDOS=900
ORACLE_DIR_CSR_ATIVACAO=./data/csrs-clientes
# Opcional: quanto tempo a requisição espera pelo recibo antes de responder 504 (a transação é mantida).
ORACLE_PRAZO_TRANSACAO_MS=30000
```

| Variável | Obrigatória | Padrão | Uso |
|---|---|---|---|
| `ORACLE_URL_RPC` | sim | — | JSON-RPC do nó (Anvil) |
| `ORACLE_CHAVE_PRIVADA` | sim | — | Chave da carteira do Oracle (32 bytes hex com `0x`); precisa estar em `oraclesAutorizados` |
| `ENDERECO_REGISTRO_ENERGIA` | sim | — | Endereço do contrato |
| `ORACLE_PORTA` | não | `3001` | Listener mTLS (`/leituras`, `/config-dispositivo`) |
| `ORACLE_PORTA_ATIVACAO` | não | `3002` | Listener HTTPS de ativação; precisa diferir de `ORACLE_PORTA` |
| `ORACLE_HOST_ESCUTA` | não | `0.0.0.0` | Interface de bind dos dois listeners |
| `TLS_CAMINHO_CERT` / `TLS_CAMINHO_CHAVE` | sim | — | Certificado e chave do servidor (Server CA) |
| `TLS_CAMINHO_CA_CLIENTE` | sim | — | Client CA pública usada para validar o mTLS |
| `ORACLE_CAMINHO_TOKENS_ATIVACAO` | não | `./data/tokens-ativacao.json` | Arquivo de hashes de tokens |
| `ORACLE_VALIDADE_TOKEN_ATIVACAO_SEGUNDOS` | não | `900` | Validade dos tokens |
| `ORACLE_DIR_CSR_ATIVACAO` | não | `./data/csrs-clientes` | Onde os CSRs recebidos são gravados |
| `ORACLE_PRAZO_TRANSACAO_MS` | não | `30000` | Espera pelo recibo antes de responder 504 |

A validação está em `carregarConfig` (`src/blockchain.ts`); um valor inválido aborta a inicialização com o nome da variável.

`ORACLE_CHAVE_PRIVADA` nunca é logada ou retornada. O endereço da wallet é impresso na inicialização.

### Fonte de verdade da identidade

`RegistroEnergia` é a fonte de verdade permanente para `idMedidor`, `idDispositivo`, `chavePublica` Ed25519 e estado ativo. O owner registra um ID de medidor/dispositivo; um Oracle autorizado grava sua primeira chave pública usando `provisionarDispositivo`. O Oracle lê o medidor atual diretamente do contrato em cada ativação e leitura. Ele não mantém registro ou cache de identidade.

`identidadeDispositivo` é um campo administrativo existente e não é a chave pública Ed25519. No contrato, `chavePublica == bytes32(0)` significa `NAO_PROVISIONADO`; uma chave diferente de zero significa `PROVISIONADO`. O provisionamento é imutável por esta interface. Para mudar a identidade em desenvolvimento, implante um contrato novo e faça a ativação de uma identidade de dispositivo nova.

Tokens de ativação são credenciais temporárias de bootstrap, não um registro de dispositivos. A CLI armazena somente hashes SHA-256 do token, IDs de medidor e timestamps de expiração em `services/oracle/data/tokens-ativacao.json`; o diretório é ignorado pelo Git. A validade padrão é 900 segundos. Criar um novo token para um medidor invalida o token pendente anterior. O token é removido após a confirmação da transação de provisionamento on-chain.

Campos numéricos da leitura podem ser inteiros seguros em JSON ou strings decimais. Strings decimais são recomendadas para valores que podem exceder o intervalo seguro de inteiros do JavaScript.

Formato do `idDispositivo` (`PADRAO_ID_DISPOSITIVO` em `src/validacao.ts`): 1 a 32 caracteres ASCII entre letras, dígitos, `.`, `_` e `-`, começando por letra ou dígito. O mesmo formato vale na ativação, no corpo das leituras e no URI SAN `urn:tcc:dispositivo:<idDispositivo>` do certificado; um ID fora dele é recusado com 422 já na ativação, sem consumir o token nem enviar transação.

A requisição inclui `idMedidor`; o Oracle verifica que o `idDispositivo` apresentado corresponde ao valor `bytes32` on-chain do medidor. Um ID de dispositivo é um rótulo, não um autenticador: leituras só são aceitas quando sua assinatura Ed25519 verifica contra a chave pública on-chain e o medidor está ativo e provisionado.

`ORACLE_PORTA` é o listener de leituras e exige um certificado de cliente confiável em cada conexão. `ORACLE_PORTA_ATIVACAO` é um listener HTTPS de bootstrap distinto, autenticado pelo servidor, restrito a `/ativacao`; ele não aceita leituras. Use valores de porta distintos.

O Oracle apresenta o certificado existente assinado pela Server CA. Seu SAN precisa corresponder a todo endereço do ESP32; se o IP da LAN mudar, regenere com um novo valor de `CERT_SAN`. O ESP32 confia na Server CA. O Oracle confia somente na Client CA pública separada em `TLS_CAMINHO_CA_CLIENTE`.

Gere uma CA local e certificado de servidor com OpenSSL:

```sh
CERT_SAN='IP:192.168.0.110,DNS:oracle.local' ./scripts/gerar-certs-dev.sh
```

O script se recusa a sobrescrever certificados existentes. A Server CA e as private keys do servidor continuam ignoradas pelo Git. Copie apenas o `certs/ca.crt` público para a trust anchor do firmware. Gere a Client CA uma única vez em uma workstation de administrador:

```sh
CA_CLIENTE_DIR_SAIDA="$HOME/.local/share/tcc-client-ca" npm run tls:ca-cliente
install -m 644 "$HOME/.local/share/tcc-client-ca/client-ca.crt" ./certs/client-ca.crt
```

A private key da Client CA fica em `$HOME/.local/share/tcc-client-ca` na workstation de administrador; nunca a copie para o runtime do Oracle, firmware, contrato ou Git. Copie apenas o `client-ca.crt` público para o runtime do Oracle.

## Fluxo local com Anvil

Inicie o Anvil em um terminal:

```sh
anvil
```

Use a private key do owner impressa pelo Anvil para o deploy e chamadas administrativas. A partir de `contracts/`, faça o deploy do contrato sem alterações:

```sh
forge script script/Implantacao.s.sol \
  --broadcast \
  --rpc-url http://127.0.0.1:8545 \
  --private-key "$CHAVE_OWNER_ANVIL"
```

Defina o endereço implantado em `ENDERECO_REGISTRO_ENERGIA`. Defina a private key do Oracle como uma conta Anvil diferente, financiada. Imprima o endereço dela com:

```sh
cast wallet address --private-key "$ORACLE_CHAVE_PRIVADA"
```

O owner precisa autorizar esse endereço. O owner também precisa registrar um medidor, informando a versão do firmware gravada no dispositivo, antes que leituras possam ser registradas. Use exatamente o ID de dispositivo esperado pelo firmware:

```sh
cast send "$ENDERECO_REGISTRO_ENERGIA" \
  "autorizarOracle(address)" "$ENDERECO_ORACLE" \
  --private-key "$CHAVE_OWNER_ANVIL" --rpc-url http://127.0.0.1:8545

cast send "$ENDERECO_REGISTRO_ENERGIA" \
  "registrarMedidor(bytes32,bytes32,uint256)" \
  "$(cast format-bytes32-string ESP-001)" "$(cast format-bytes32-string identidade-001)" 20000 \
  --private-key "$CHAVE_OWNER_ANVIL" --rpc-url http://127.0.0.1:8545
# 20000 = 2.0.0 (major * 10000 + minor * 100 + patch), o VERSAO_FIRMWARE padrão do ESP32. É só informativa.
```

Na stack Docker (`./docker/scripts/subir.sh`) esse cadastro já é feito por `Implantacao.s.sol` + `DadosIniciais.s.sol`; os comandos acima servem para um contrato vazio.

Depois inicie o serviço:

```sh
cp .env.example .env
# edite o .env com o endereço implantado e as chaves
npm run dev
```

Os logs esperados de inicialização incluem o endereço de bind HTTPS, a wallet do Oracle e o endereço do contrato — nunca private keys.

### Fazer a ativação de um ESP32

Com os dois listeners do Oracle em execução e sua conta autorizada, crie um token de uso único:

```sh
npm run ativacao:criar -- --id-medidor 1
```

O comando rejeita medidores inexistentes, inativos ou já provisionados. Ele imprime um token de 256 bits uma única vez. No Serial Monitor do ESP32, envie `e:<token>` seguido de Enter. O ESP32 cria e persiste sua private key TLS P-256 separada, gera um CSR com `CN=<idDispositivo>` e URI SAN `urn:tcc:dispositivo:<idDispositivo>`, depois envia CSR, `idDispositivo`, `idMedidor`, chave pública Ed25519, token e prova pelo listener HTTPS de bootstrap. Nenhuma das duas private keys é enviada. A prova de ativação Ed25519 usa a versão de transcript `tcc-ativacao-v1` e inclui o SHA-256 exato do CSR. O Oracle verifica token, assinatura/SAN do CSR, identidade on-chain e prova, depois provisiona o Ed25519 on-chain e armazena o CSR público em `data/csrs-clientes/` (ignorado pelo Git) com permissões restritivas.

Assine o CSR offline na workstation de administrador, não no runtime do Oracle:

```sh
DIR_CA_CLIENTE="$HOME/.local/share/tcc-client-ca" npm run tls:assinar-csr-cliente -- ./data/csrs-clientes/medidor-1.csr ESP-001 /tmp/ESP-001.crt
```

O assinador verifica a autoassinatura do CSR e o URI SAN exato, emite um certificado clientAuth com a Client CA e imprime um comando de importação `c:<certificado-base64>`. Envie esse comando de certificado público no Serial Monitor. O firmware confere se a chave pública do certificado corresponde à sua private key TLS persistida e se o CN corresponde ao ID de dispositivo configurado, então armazena o certificado e `TLS_PROVISIONADO` na NVS. O servidor exige a identidade do URI SAN em toda requisição de leitura.

Se a ativação on-chain foi concluída mas a emissão/importação do certificado falhou, gere um token substituto sem alterar a identidade Ed25519 on-chain:

```sh
npm run ativacao:criar -- --id-medidor 1 --apenas-tls
```

Envie `e:<token>` novamente. O Oracle exige a mesma chave pública Ed25519 on-chain e uma nova prova de CSR válida; nenhuma segunda transação `provisionarDispositivo` ocorre. O certificado de cliente nunca é usado no bootstrap de ativação.

Use um contrato de desenvolvimento recém-implantado e a NVS do ESP32 deliberadamente apagada para resetar um protótipo. Os dois lados precisam ser resetados juntos; limpar a chave do dispositivo mantendo seu registro on-chain faz a ativação com a nova chave falhar corretamente. Não existe operação de reset de identidade em produção.

## Enviar leitura

```sh
# CHAVE_CLIENTE_TESTE pertence a um cliente de teste administrativo separado, nunca ao ESP32.
curl --cacert ./certs/ca.crt --cert "$CERT_CLIENTE_TESTE" --key "$CHAVE_CLIENTE_TESTE" \
  -i -X POST https://127.0.0.1:3001/leituras \
  -H 'Content-Type: application/json' \
  -d '{
    "idMedidor": 1,
    "idDispositivo": "ESP-001",
    "sequencia": 1,
    "timestamp": 1791234567,
    "tensaoMv": 220000,
    "correnteMa": 1250,
    "potenciaAtivaMw": 270000,
    "energiaWh": 12543,
    "fatorPotencia": 981,
    "violacaoDetectada": false,
    "assinatura": "0x<assinatura Ed25519 de 64 bytes>"
  }'
```

O Oracle reconstrói os bytes canônicos, aplica hash SHA-256, verifica a assinatura e então calcula o
`hashDados` (`keccak256(abi.encode(...))`) do contrato. Requisições com dispositivos desconhecidos, campos
alterados, assinaturas inválidas ou sequências reutilizadas são rejeitadas antes do envio à blockchain.

A resposta de sucesso é HTTP 201:

```json
{
  "sucesso": true,
  "estado": "registrada",
  "hashTransacao": "0x...",
  "idDispositivo": "ESP-001",
  "sequencia": "1"
}
```

Reenviar exatamente a leitura que já é a última confirmada (mesmo medidor, `sequencia` e `hashDados`) retorna HTTP 200 com `"estado": "ja-registrada"` e `"hashTransacao": null`, sem uma nova transação. Este é o único conflito tratado como sucesso; o Oracle relê `getMedidor`/`getUltimaLeitura` on-chain antes de responder, então isso também vale após um restart do Oracle.

| Código | Significado | Ação do dispositivo |
|---|---|---|
| 201 / 200 | Confirmado on-chain | concluído |
| 502 / 504 | Resultado desconhecido (erro de RPC, recibo não visto dentro de `ORACLE_PRAZO_TRANSACAO_MS`); a transação ainda pode ser minerada | reenviar o mesmo payload |
| 409 | Leitura diferente com a mesma `sequencia`, `sequencia` atrás do estado confirmado, timestamp não crescente, `energiaWh` decrescente | descartar o payload |
| 422 | Erro de identidade/assinatura/validação ou revert do contrato (nome do erro em `erro`) | descartar o payload |

Falha de RPC ou de rede ao ler o medidor (`getMedidor`/`medidorDoDispositivo`) responde 502, como qualquer outra falha transitória; 422 fica para o que o próprio contrato responde (revert, como `MedidorInvalido`) e para dispositivo não registrado (`medidorDoDispositivo == 0`).

### Códigos por rota

| Rota (listener) | Sucesso | Erros |
|---|---|---|
| `POST /leituras` (mTLS, `ORACLE_PORTA`) | 201 `registrada`, 200 `ja-registrada` | 409, 422, 502, 504 (tabela acima); 400 para erro não classificado |
| `POST /config-dispositivo` (mTLS, `ORACLE_PORTA`) | 200 com `idMedidor` e `violacaoDetectada` (trava on-chain); o corpo é descartado | 422 (dispositivo desconhecido ou não provisionado); 502 em falha de RPC |
| `POST /ativacao` (HTTPS, `ORACLE_PORTA_ATIVACAO`) | 201 `provisionado: true` | 400 sem TLS, 401 token inválido/expirado/usado, 409 chave diferente já provisionada, 422 validação ou medidor inexistente, 502 em falha de RPC |
| Qualquer outra rota ou método | — | 404 |

Toda resposta de erro tem o formato `{"sucesso": false, "erro": "<mensagem>"}`; as mensagens são asseridas pelos testes e citadas neste guia. Erros de validação e rejeições 4xx trazem a mensagem própria do Oracle; falhas 5xx (exceto o 504 de confirmação) e erros inesperados respondem com texto fixo (`blockchain indisponível, tente de novo mais tarde`, `erro interno do Oracle`, `erro inesperado na requisição`), e o detalhe (por exemplo, a mensagem do viem com a URL do RPC) fica só no log `[Oracle] Requisição falhou: …`.
Enquanto uma transação enviada ainda está pendente, um reenvio da mesma leitura espera por essa transação em vez de transmitir outra (por processo, melhor esforço; a correção vem da releitura on-chain). Protocolo completo: [`docs/protocol/esp32-oracle.md`](../../docs/protocol/esp32-oracle.md#respostas-do-oracle-e-reenvio).

O timestamp precisa ser maior que o timestamp anterior do medidor e no máximo cinco minutos adiante do timestamp da chain. `fatorPotencia` precisa estar entre 0 e 1000.

## Verificar on-chain

```sh
cast call "$ENDERECO_REGISTRO_ENERGIA" \
  "getUltimaLeitura(uint256)" 1 \
  --rpc-url http://127.0.0.1:8545

cast logs --rpc-url http://127.0.0.1:8545 \
  --address "$ENDERECO_REGISTRO_ENERGIA" \
  'LeituraRegistrada(uint256,uint256,uint256,bytes32,bool)'
```

A leitura retornada precisa conter os valores enviados. `LeituraRegistrada` contém o ID do medidor, sequência, timestamp, `hashDados` (`keccak256(abi.encode(...))` dos campos, distinto do SHA-256 do texto canônico assinado pelo dispositivo) e estado de violação.

## Testes

Os testes unitários rodam sem blockchain (validação, Ed25519, ativação e `test/reconciliacao.test.ts`, que injeta um cliente viem falso para cobrir timeouts de recibo, retries enquanto uma transação está pendente, uma transação descartada pelo nó, conflitos de sequência e classificação de revert):

```sh
npm test
```

`npm test` nunca carrega a suíte do Anvil. A suíte de integração usa um RPC Anvil real, implanta `RegistroEnergia`, cadastra medidores, inicia listeners separados de bootstrap e mTLS com CAs efêmeras distintas, verifica a ativação por CSR, casos de rejeição de certificado de cliente, nova ativação só de TLS, depois verifica recibos/eventos/hash da leitura:

```sh
cd ../../contracts && forge build && cd ../services/oracle
anvil --port 18545 --silent &
ORACLE_URL_RPC=http://127.0.0.1:18545 npm run test:integracao
```

Use um Anvil dedicado e efêmero: a suíte avança o tempo da chain e desliga o automine para produzir um timeout de confirmação real. Ela falha (nunca pula) quando o nó está inacessível. Usa as duas primeiras private keys padrão do Anvil e não modifica os arquivos-fonte do contrato. O CI a executa em `.github/workflows/ci.yml`.

A suíte também verifica certificados de cliente ausentes, não confiáveis, expirados, de dispositivo desconhecido e com identidade malformada; divergência de identidade no payload; Ed25519 inválido; token expirado/reutilizado; substituição de chave; rejeição de bootstrap HTTP simples; comportamento de sequência e violação. Leituras sem certificado de cliente confiável falham durante o TLS antes de o HTTP alcançar a rota.

Cenário de resumo periódico (medidor `ESP-004`): cinco resumos diários com exatamente uma transação de Oracle cada e conservação exata de energia em `ResumoEnergiaRegistrado`; um reenvio exato confirmado com 200 por uma instância nova do Oracle; reenvios mais antigos/conflitantes rejeitados com 409; contador decrescente rejeitado antes de qualquer transação; um timeout real de recibo (automine desligado) respondido com 504 duas vezes com uma única transação no mempool, depois 200 ao ser minerada; uma leitura de violação imediata no meio do período com a trava mantida depois.

Consulta da trava de violação (`/config-dispositivo`): resposta `{sucesso, idMedidor, violacaoDetectada}` lida do contrato, sem transação (o nonce do Oracle não muda), corpo descartado, `violacaoDetectada` da trava on-chain antes e depois de `regularizarViolacao` (com leitura `false` aceita após a regularização) e certificado de dispositivo desconhecido rejeitado com 422. Leitura aceita independentemente da versão informativa do firmware do cadastro. Leitura aceita depois de a chain ficar ociosa além da tolerância de timestamp: a simulação usa o bloco `pending`, porque um Anvil sem blocos novos mantém em `latest` o timestamp antigo.

## Troubleshooting

- `Configuração obrigatória ausente`: confira os nomes no `.env` e o diretório do comando de start.
- `RegistroEnergia não tem bytecode no endereço configurado`: o endereço de deploy está errado ou pertence a outra rede.
- `A carteira do Oracle ... não está autorizada`: chame `autorizarOracle` pelo owner do contrato.
- `medidor inativo`: ative o medidor (`ativarMedidor`).
- `MedidorInvalido()`: use um `idMedidor` existente.
- `SequenciaNaoCrescente()` ou `TimestampInvalido()`: envie valores de sequência e timestamp estritamente crescentes.
- `o contador de energia diminuiu` / `ContadorEnergiaDiminuiu()`: o contador do dispositivo está abaixo de `Medidor.ultimaEnergiaWh` on-chain (por exemplo, NVS do dispositivo restaurada de um backup antigo).
- `a confirmação da transação expirou`: não é uma falha; reenvie a mesma leitura. Ajuste `ORACLE_PRAZO_TRANSACAO_MS` (padrão `30000`) para redes mais lentas.
- `FatorPotenciaInvalido()`: use um valor de 0 a 1000.
- `HashDadosDivergente()`: o serviço calcula o hash; confira se os campos da requisição correspondem à ABI e às unidades do contrato.

## Modelo TLS e limitações

O TLS autentica o servidor Oracle e protege confidencialidade/integridade de transporte. O mTLS adicionalmente autentica a chave TLS do ESP32 contra a Client CA. O URI SAN do certificado mapeia para `idDispositivo`; o Oracle resolve esse ID em `RegistroEnergia`, exige um medidor ativo/provisionado, confere a identidade do payload e então verifica independentemente o Ed25519 contra a chave pública de aplicação on-chain. As verificações de sequência e violação permanecem inalteradas.

Server CA e Client CA são domínios de confiança separados. O runtime do Oracle recebe apenas o certificado público da Client CA; sua private key fica com o assinador administrativo. A private key TLS é distinta da Ed25519 e persiste na NVS do ESP32. A NVS não é protegida por hardware: extração física de qualquer private key do dispositivo, firmware malicioso, secure element, revogação de certificados de cliente (não há CRL), rotação automatizada e PKI industrial permanecem fora do escopo. O mTLS não protege chaves em repouso.

Outras limitações conhecidas desta implementação (detalhes em [`docs/seguranca.md`](../../docs/seguranca.md)): mensagens de erro, inclusive do viem, voltam ao cliente; o lock por dispositivo vale apenas dentro de um processo (uma única instância do Oracle).

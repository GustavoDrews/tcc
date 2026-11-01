# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Dois portais web, um por público, mais quem avalia o trabalho:

- **Cliente residencial** (`apps/client`): pessoa leiga, titular de um ou mais medidores. Consulta consumo e leituras, vê faturas e paga em ETH com a própria carteira (MetaMask). Não há backend: a carteira é a identidade. Os clientes do seed (A, B, C) são fictícios.
- **Funcionário da distribuidora** (`apps/distributor`): entra com usuário e senha, com três perfis (Administrador, Gerente, Funcionário). Cadastra medidores, associa clientes, emite cobranças, corrige operações e consulta auditoria. O Administrador também gerencia usuários e carteiras de operador; só o owner do contrato assina tarifa e operadores, na carteira, no navegador.
- **Banca e orientador do TCC**: avaliam a demonstração. Precisam enxergar a rastreabilidade das medições e as limitações, sem que a interface prometa mais do que o código cumpre.

## Product Purpose

Protótipo acadêmico (TCC) de medição de energia residencial auditável: um ESP32 assina leituras com Ed25519, um Oracle as valida e as registra no contrato `RegistroEnergia` (Anvil, chain ID `31337`), e os dois dApps leem e administram o contrato. Os portais existem para tornar essa cadeia (leitura assinada → registro on-chain → fatura) verificável por pessoas. Sucesso: cliente e funcionário concluem suas tarefas sem entender blockchain, e a banca consegue verificar de onde vem cada número.

## Positioning

Um registro de consumo em que o dado vem de um medidor com identidade criptográfica própria e fica em um contrato auditável, com regras impostas on-chain (trava de violação, contador cumulativo que nunca diminui, troca de titular com aviso público de 7 dias). A interface mostra a origem e o estado de cada dado; uma distribuidora comum não expõe isso ao cliente.

## Operating Context

- Demonstração local (Anvil + Docker Compose) e VPS de demonstração; dados fictícios, rede controlada pelo operador, não é blockchain pública.
- Valores on-chain em inteiros de mili-unidades (mV, mA, mW, Wh; `fatorPotencia` × 1000) e `bigint` no código; a tela formata para unidade legível (kWh, ETH) sem usar `number` para valores on-chain.
- Cobrança calculada, registrada e paga em ETH; o equivalente em R$ (CoinGecko, sem chave) é só informativo e nunca entra em transação.
- Leitura consolidada a cada 24 h por medidor (1 transação por período), mais uma leitura extra em caso de violação; a tela não deve sugerir tempo real.
- Escritas do Distributor passam pela API (relayer com chave de operador); a interface esconde botões por perfil, mas a autorização real é da API e do contrato.

## Capabilities and Constraints

- Idioma: pt-BR; datas em `America/Sao_Paulo`; formato numérico e CSV (`;`, BOM UTF-8) para Excel em pt-BR.
- Design system compartilhado `@tcc/ui` (`packages/ui`): tokens, componentes, `TabelaDados` com filtros/exportação, `EstadoTransacao`, gráficos SVG próprios, tema claro/escuro, adaptação para celular até 720 px.
- `EstadoTransacao`: só o estado `confirmada` indica sucesso.
- Fora do escopo e não deve aparecer como funcionalidade: OTA/atualização de firmware, atestação do hash do firmware (a versão é só informativa), sensor físico de violação (detecção simulada), calibração metrológica (só de bancada), Secure Boot e Flash Encryption.
- O dApp Client não deve ser alterado sem pedido explícito (cadastro em duas etapas e Wi-Fi pelo cliente estão adiados, sem especificação).
- Nenhuma chave privada, do owner ou do relayer, aparece em frontend, banco ou repositório.

## Brand Commitments

Marca "Lumen" (`MarcaLumen`, `CAMINHO_RAIO_LUMEN`, favicon em `apps/<app>/public/favicon.svg`), paleta verde-floresta/esmeralda/menta com neutros e cores semânticas, já definida em `packages/ui/src/estilos.css`. O README do `@tcc/ui` diz que a marca não introduz cores novas. Esta é uma restrição herdada do repositório, não uma decisão de direção visual tomada em `init`.

## Evidence on Hand

- Medidor real (ESP32 + ZMPT101B + ZMCT103C) medindo em modo `REAL`, firmware `1.4.0`; calibração de bancada documentada em `firmware/esp32/README.md`.
- Contrato com testes Foundry; Oracle, API e dApps com suítes automatizadas e integração contra Anvil efêmero; resultados reais em `docs/testes.md`.
- Documentação: `docs/arquitetura.md`, `docs/seguranca.md`, `docs/apresentacao-orientador.md`, `docs/autenticacao-rbac.md`.
- Ausências a não fabricar: sem avaliação com usuários reais, sem dados de consumo reais de famílias, sem métricas de uso, sem resultados metrológicos além da calibração de bancada.

## Product Principles

1. **Honestidade acadêmica na tela.** Não mostrar como implementado o que é roadmap, simulado ou informativo (violação, versão do firmware, cotação em R$).
2. **Proveniência visível.** Todo número de consumo ou cobrança deve poder ser rastreado até a leitura e a transação que o originou.
3. **Interface não é autorização.** Esconder ou desabilitar controles organiza a tela; o estado real vem da API e do contrato, e falhas on-chain são mostradas como tais.
4. **Blockchain sem jargão para quem opera.** O cliente leigo e o funcionário falam em medidor, fatura e pagamento; hash, sequência e endereço aparecem como detalhe verificável, não como linguagem principal.
5. **Estado de transação inequívoco.** Pendente, enviada, confirmada e falha nunca se confundem; só confirmada indica sucesso.

## Accessibility & Inclusion

Interface em pt-BR. Alvo WCAG 2.1 AA: contraste, foco visível (já nos tokens do `@tcc/ui`), operação por teclado (diálogo com foco preso e Esc), estado transmitido além da cor (ex.: `Etapas`, `EstadoTransacao`), alternativas textuais para os gráficos (`aria-label` e descrições ocultas) e respeito a `prefers-reduced-motion`. Uso em celular suportado.

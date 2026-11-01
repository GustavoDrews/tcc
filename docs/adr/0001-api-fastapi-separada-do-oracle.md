# ADR 0001: API FastAPI separada do Oracle

**Status:** Proposto

> Os identificadores, rotas e arquivos citados são os da época, em inglês; a correspondência com os nomes atuais está na [ADR 0012](0012-identificadores-em-portugues.md).

## Contexto

O portal da distribuidora precisa de login, perfis, sessão, auditoria e um executor das operações on-chain. O Oracle (Node/TypeScript) já tem outro papel e outra fronteira de confiança: recebe leituras de dispositivos por mTLS e publica `recordReading`.

## Decisão

Criar `services/api` (Python 3.13, FastAPI, SQLAlchemy 2, Alembic, PostgreSQL 18, `uv`), um serviço próprio para usuários finais (funcionários). O Oracle não muda.

## Consequências

- Camadas continuam separadas: firmware mede e assina; Oracle valida e publica leituras; **a API autentica pessoas e executa operações administrativas**; o contrato impõe as regras.
- Duas chaves on-chain diferentes (Oracle e relayer), com poderes diferentes.
- Mais um componente para operar (imagem, banco, segredos); o custo está descrito em `docs/implantacao-e-migracao.md`.
- Alternativa descartada: estender o Oracle. Misturaria a superfície exposta ao ESP32 (mTLS) com a exposta a navegadores (cookie), e daria ao Oracle poder administrativo que ele não precisa.

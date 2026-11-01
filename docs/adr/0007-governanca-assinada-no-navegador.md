# ADR 0007: Governança assinada no navegador do owner

**Status:** Proposto

> Os identificadores, rotas e arquivos citados são os da época, em inglês; a correspondência com os nomes atuais está na [ADR 0012](0012-identificadores-em-portugues.md).

## Contexto

Tarifa e lista de operadores são decisões de governança; a chave do owner não pode estar na API, no banco, na VPS nem no frontend.

## Decisão

Essas ações são assinadas na **carteira do owner**, no navegador do titular. Depois de minerada, o portal informa o hash e a API **confere a evidência na cadeia** (`from == owner()`, contrato, função, evento esperado) antes de registrar. Cadastrar uma carteira no portal não a autoriza.

## Consequências

- A trilha prova **quem informou** a transação, não quem controla a chave do owner.
- Se a API cair entre a mineração e o registro, o portal avisa e oferece registrar de novo; também há um campo para informar o hash.
- Divergência registrada: na VPS a chave do owner **já existe** por desenho do protótipo; sair disso é uma etapa opcional que altera o deploy (`docs/implantacao-e-migracao.md` §5).

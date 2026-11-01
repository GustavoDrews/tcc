import { useState, type FormEvent } from "react";
import { KeyRound } from "lucide-react";
import { Botao, Campo, MarcaLumen, Aviso, AlternarTema } from "@tcc/ui";
import { ErroApi } from "../auth/api";
import { useSessao } from "../auth/sessao";

const TAMANHO_MINIMO = 12;

export function erroTrocarSenha(erro: unknown): string {
  if (erro instanceof ErroApi) {
    if (erro.codigo === "senha_atual_invalida") return "A senha atual está incorreta.";
    if (erro.codigo === "senha_fraca") return erro.message;
    if (erro.codigo === "tentativas_demais") return "Muitas tentativas. Aguarde alguns minutos e tente de novo.";
    if (erro.status === 0) return erro.message;
  }
  return "Não foi possível trocar a senha. Tente de novo.";
}

/** Primeiro acesso (ou senha redefinida pelo administrador): a senha provisória precisa ser trocada antes de tudo. */
export function PaginaTrocarSenha() {
  const { estado, trocarSenha, sair } = useSessao();
  const [atual, setAtual] = useState("");
  const [proximo, setProximo] = useState("");
  const [confirmacao, setConfirmacao] = useState("");
  const [erro, setErro] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const usuario = estado.status === "autenticado" ? estado.usuario.usuario : "";

  const problema = proximo && proximo.length < TAMANHO_MINIMO
    ? `Use pelo menos ${TAMANHO_MINIMO} caracteres.`
    : confirmacao && confirmacao !== proximo ? "A confirmação não confere com a nova senha." : "";
  const pronto = Boolean(atual && proximo.length >= TAMANHO_MINIMO && confirmacao === proximo);

  async function enviar(evento: FormEvent) {
    evento.preventDefault();
    if (!pronto || ocupado) return;
    setOcupado(true);
    setErro("");
    try {
      await trocarSenha(atual, proximo);
    } catch (falha) {
      setErro(erroTrocarSenha(falha));
      setOcupado(false);
    }
  }

  return (
    <main className="guarda ui-lancamento">
      <AlternarTema className="guarda-tema" />
      <section aria-label="Lumen" className="ui-lancamento-marca">
        <div className="ui-lancamento-simbolo">
          <MarcaLumen size={40} variante="distribuidora" />
          <div><strong>Lumen</strong><span>Portal da Distribuidora</span></div>
        </div>
        <p className="ui-lancamento-nota">Conta <code>{usuario}</code>. Por segurança, a senha provisória precisa ser trocada agora.</p>
      </section>
      <div className="ui-lancamento-principal">
        <form aria-label="Trocar a senha" className="guarda-corpo login-formulario" noValidate onSubmit={(evento) => void enviar(evento)}>
          <h1>Defina a sua senha</h1>
          {erro && <Aviso tom="perigo">{erro}</Aviso>}
          <Campo id="current-password" rotulo="Senha provisória" required>
            <input autoComplete="current-password" maxLength={256} onChange={(evento) => setAtual(evento.target.value)} type="password" value={atual} />
          </Campo>
          <Campo dica={`Pelo menos ${TAMANHO_MINIMO} caracteres; uma frase longa vale mais que símbolos.`} id="new-password" rotulo="Nova senha" required>
            <input autoComplete="new-password" maxLength={128} onChange={(evento) => setProximo(evento.target.value)} type="password" value={proximo} />
          </Campo>
          <Campo erro={problema || undefined} id="confirm-password" rotulo="Repita a nova senha" required>
            <input autoComplete="new-password" maxLength={128} onChange={(evento) => setConfirmacao(evento.target.value)} type="password" value={confirmacao} />
          </Campo>
          <div className="guarda-acao">
            <Botao disabled={!pronto} icone={<KeyRound aria-hidden size={16} />} carregando={ocupado} type="submit" variante="primario">
              Salvar nova senha
            </Botao>
            <Botao onClick={() => void sair()} variante="fantasma">Sair</Botao>
          </div>
        </form>
      </div>
    </main>
  );
}

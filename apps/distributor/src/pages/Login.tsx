import { useState, type FormEvent } from "react";
import { LogIn } from "lucide-react";
import { Botao, Campo, MarcaLumen, Aviso, AlternarTema } from "@tcc/ui";
import { ErroApi } from "../auth/api";
import { useSessao } from "../auth/sessao";

const avisos = {
  expirado: "Sua sessão terminou (inatividade, prazo ou revogação). Entre de novo para continuar.",
  saiu: "Você saiu do portal."
} as const;

export function mensagemErroLogin(erro: unknown): string {
  if (erro instanceof ErroApi) {
    if (erro.codigo === "credenciais_invalidas") return "Usuário ou senha inválidos.";
    if (erro.codigo === "tentativas_demais") return "Muitas tentativas. Aguarde alguns minutos e tente de novo.";
    if (erro.status === 0) return erro.message;
    if (erro.status >= 500) return "O servidor não conseguiu atender agora. Tente de novo em instantes.";
  }
  return "Não foi possível entrar. Tente de novo.";
}

/** Tela de entrada do portal: usuário e senha. Não usa carteira: a carteira só entra em operações de governança. */
export function PaginaLogin({ aviso }: { aviso?: keyof typeof avisos }) {
  const { entrar } = useSessao();
  const [usuario, setUsuario] = useState("");
  const [senha, setSenha] = useState("");
  const [erro, setErro] = useState("");
  const [ocupado, setOcupado] = useState(false);

  async function enviar(evento: FormEvent) {
    evento.preventDefault();
    if (ocupado) return;
    setOcupado(true);
    setErro("");
    try {
      await entrar(usuario.trim(), senha);
    } catch (falha) {
      setErro(mensagemErroLogin(falha));
      setSenha("");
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
        <p className="ui-lancamento-frase">Medição auditável, do medidor à fatura.</p>
        <p className="ui-lancamento-nota">Medidores, cobranças e relatórios. O acesso é por usuário e senha, com permissões por perfil.</p>
      </section>
      <div className="ui-lancamento-principal">
        <form aria-label="Entrar" className="guarda-corpo login-formulario" noValidate onSubmit={(evento) => void enviar(evento)}>
          <h1>Entrar no portal</h1>
          {aviso && !erro && <Aviso tom="info">{avisos[aviso]}</Aviso>}
          {erro && <Aviso tom="perigo">{erro}</Aviso>}
          <Campo id="login-username" rotulo="Usuário" required>
            <input
              autoComplete="username"
              autoFocus
              maxLength={64}
              onChange={(evento) => setUsuario(evento.target.value)}
              spellCheck={false}
              value={usuario}
            />
          </Campo>
          <Campo id="login-password" rotulo="Senha" required>
            <input
              autoComplete="current-password"
              maxLength={256}
              onChange={(evento) => setSenha(evento.target.value)}
              type="password"
              value={senha}
            />
          </Campo>
          <div className="guarda-acao">
            <Botao disabled={!usuario.trim() || !senha} icone={<LogIn aria-hidden size={16} />} carregando={ocupado} type="submit" variante="primario">
              Entrar
            </Botao>
          </div>
        </form>
      </div>
    </main>
  );
}

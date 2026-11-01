import {
  cloneElement,
  isValidElement,
  type ReactElement,
  type ReactNode
} from "react";
import { Check, CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";
import { Dica } from "./Dica";

export type Tom = "neutro" | "marca" | "sucesso" | "alerta" | "perigo" | "info";

export function Selo({ tom = "neutro", children, title }: { tom?: Tom; children: ReactNode; title?: string }) {
  return <span className={`ui-selo ui-tom-${tom}`} title={title}>{children}</span>;
}

const iconesAviso = { info: Info, sucesso: CircleCheck, alerta: TriangleAlert, perigo: CircleAlert };

export function Aviso({
  tom = "info",
  title,
  children,
  acao
}: {
  tom?: "info" | "sucesso" | "alerta" | "perigo";
  title?: string;
  children?: ReactNode;
  acao?: ReactNode;
}) {
  const Icone = iconesAviso[tom];
  return (
    <div className={`ui-aviso ui-tom-${tom}`} role={tom === "perigo" ? "alert" : "status"}>
      <Icone aria-hidden size={18} />
      <div className="ui-aviso-corpo">
        {title && <strong>{title}</strong>}
        {children && <div>{children}</div>}
      </div>
      {acao && <div className="ui-aviso-acao">{acao}</div>}
    </div>
  );
}

export function EstadoVazio({
  icone,
  title,
  children,
  acao,
  tom = "vazio"
}: {
  icone?: ReactNode;
  title: string;
  children?: ReactNode;
  acao?: ReactNode;
  // "erro": a lista não pôde ser carregada; não se confunde com "nada cadastrado".
  tom?: "vazio" | "erro";
}) {
  return (
    <div className={tom === "erro" ? "ui-vazio ui-vazio-erro" : "ui-vazio"}>
      {icone && <div className="ui-vazio-icone" aria-hidden>{icone}</div>}
      <strong>{title}</strong>
      {children && <p>{children}</p>}
      {acao}
    </div>
  );
}

export function Metrica({
  rotulo,
  value,
  dica,
  info,
  tom,
  size = "md"
}: {
  rotulo: string;
  value: ReactNode;
  dica?: ReactNode;
  info?: ReactNode;
  tom?: Tom;
  // "destaque": o número que responde à pergunta principal da tela.
  size?: "md" | "destaque";
}) {
  return (
    <div className={`ui-metrica${tom ? ` ui-metrica-${tom}` : ""}${size === "destaque" ? " ui-metrica-destaque" : ""}`}>
      <span className="ui-metrica-rotulo">{rotulo}{info && <Dica rotulo={rotulo}>{info}</Dica>}</span>
      <strong className="ui-metrica-valor">{value}</strong>
      {dica && <span className="ui-metrica-sugestao">{dica}</span>}
    </div>
  );
}

/** Valor já formatado com unidade no fim ("184,000 kWh", "0.0128 ETH"): a unidade sai menor e em cinza. */
export function Quantidade({ value }: { value: string }) {
  const split = value.lastIndexOf(" ");
  if (split <= 0) return <span className="ui-quantidade">{value}</span>;
  return (
    <span className="ui-quantidade">
      {value.slice(0, split)}{" "}
      <span className="ui-quantidade-unidade">{value.slice(split + 1)}</span>
    </span>
  );
}

export function CabecalhoPagina({
  title,
  descricao,
  acoes
}: {
  title: string;
  descricao?: ReactNode;
  acoes?: ReactNode;
}) {
  return (
    <header className="ui-pagina-cabecalho">
      <div>
        <h1 tabIndex={-1}>{title}</h1>
        {descricao && <p>{descricao}</p>}
      </div>
      {acoes && <div className="ui-pagina-acoes">{acoes}</div>}
    </header>
  );
}

export function Secao({
  title,
  info,
  descricao,
  acoes,
  children,
  esvaziar = false
}: {
  title?: string;
  info?: ReactNode;
  descricao?: ReactNode;
  acoes?: ReactNode;
  children: ReactNode;
  esvaziar?: boolean;
}) {
  return (
    <section className={`ui-secao${esvaziar ? " ui-secao-rente" : ""}`}>
      {(title || acoes) && (
        <div className="ui-secao-cabecalho">
          <div>
            {/* Ícone fora do h2: o nome do título continua só o texto. */}
            {title && <div className="ui-enunciado-fileira"><h2>{title}</h2>{info && <Dica rotulo={title}>{info}</Dica>}</div>}
            {descricao && <p>{descricao}</p>}
          </div>
          {acoes && <div className="ui-secao-acoes">{acoes}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

interface ControleCampoProps {
  id?: string;
  required?: boolean;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}

// O controle filho recebe id, required e aria-* para que label, ajuda e erro fiquem ligados ao campo.
export function Campo({
  id,
  rotulo,
  required = false,
  dica,
  info,
  erro,
  children
}: {
  id: string;
  rotulo: string;
  required?: boolean;
  dica?: ReactNode;
  // Explicação que não precisa ficar sempre à vista (o que é, onde encontrar); regra de formato fica no dica.
  info?: ReactNode;
  erro?: string;
  children: ReactElement<ControleCampoProps>;
}) {
  const descritoPor = [dica ? `${id}-hint` : "", erro ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;
  const controle = isValidElement(children)
    ? cloneElement(children, {
        id,
        required,
        "aria-invalid": Boolean(erro) || undefined,
        "aria-describedby": descritoPor
      })
    : children;
  return (
    <div className={`ui-campo${erro ? " ui-campo-invalido" : ""}`}>
      <div className="ui-campo-rotulo">
        <label htmlFor={id}>
          {rotulo}
          {required ? <span className="ui-obrigatorio" aria-hidden> *</span> : <span className="ui-opcional"> opcional</span>}
        </label>
        {info && <Dica rotulo={rotulo}>{info}</Dica>}
      </div>
      {controle}
      {dica && <small className="ui-campo-sugestao" id={`${id}-hint`}>{dica}</small>}
      {erro && <small className="ui-campo-erro" id={`${id}-error`}>{erro}</small>}
    </div>
  );
}

export function Etapas({ passos, atual }: { passos: string[]; atual: number }) {
  return (
    <ol className="ui-etapas" aria-label="Etapas">
      {passos.map((passo, indice) => (
        <li
          aria-current={indice === atual ? "step" : undefined}
          className={indice < atual ? "ui-passo-concluido" : indice === atual ? "ui-passo-atual" : undefined}
          key={passo}
        >
          <span className="ui-passo-indice" aria-hidden>{indice < atual ? <Check size={12} strokeWidth={3} /> : indice + 1}</span>
          <span className="ui-passo-rotulo">{passo}</span>
          {indice < atual && <span className="ui-visualmente-oculto"> (concluída)</span>}
        </li>
      ))}
    </ol>
  );
}

export function ListaChaveValor({ itens }: { itens: Array<{ rotulo: string; value: ReactNode; mono?: boolean; info?: ReactNode }> }) {
  return (
    <dl className="ui-cv">
      {itens.map((item) => (
        <div key={item.rotulo}>
          <dt>{item.rotulo}{item.info && <Dica rotulo={item.rotulo}>{item.info}</Dica>}</dt>
          <dd className={item.mono ? "ui-mono" : undefined}>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

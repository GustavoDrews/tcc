import { useState } from "react";
import { Lightbulb, LightbulbOff } from "lucide-react";
import { aplicarTema, lerTemaSalvo, salvarTema, type Tema } from "../tema";

/** Lâmpada acesa = tema claro ativo; o rótulo diz a ação disponível, não só o ícone. */
export function AlternarTema({ className }: { className?: string }) {
  const [tema, setTema] = useState<Tema>(() => {
    const atual = document.documentElement.dataset.tema;
    return atual === "escuro" || atual === "claro" ? atual : lerTemaSalvo();
  });
  const proximo: Tema = tema === "escuro" ? "claro" : "escuro";
  const rotulo = proximo === "escuro" ? "Ativar tema escuro" : "Ativar tema claro";
  const Icone = tema === "escuro" ? LightbulbOff : Lightbulb;

  function alternar() {
    aplicarTema(proximo);
    salvarTema(proximo);
    setTema(proximo);
  }

  return (
    <button
      aria-label={rotulo}
      className={`ui-tema-alternar${className ? ` ${className}` : ""}`}
      onClick={alternar}
      title={rotulo}
      type="button"
    >
      <Icone aria-hidden size={18} strokeWidth={1.75} />
    </button>
  );
}

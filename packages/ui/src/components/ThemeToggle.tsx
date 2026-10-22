import { useState } from "react";
import { Lightbulb, LightbulbOff } from "lucide-react";
import { applyTheme, readStoredTheme, storeTheme, type Theme } from "../theme";

/** Lâmpada acesa = tema claro ativo; o rótulo diz a ação disponível, não só o ícone. */
export function ThemeToggle({ className }: { className?: string }) {
  const [theme, setTheme] = useState<Theme>(() => {
    const current = document.documentElement.dataset.theme;
    return current === "dark" || current === "light" ? current : readStoredTheme();
  });
  const next: Theme = theme === "dark" ? "light" : "dark";
  const label = next === "dark" ? "Ativar tema escuro" : "Ativar tema claro";
  const Icon = theme === "dark" ? LightbulbOff : Lightbulb;

  function toggle() {
    applyTheme(next);
    storeTheme(next);
    setTheme(next);
  }

  return (
    <button
      aria-label={label}
      className={`ui-theme-toggle${className ? ` ${className}` : ""}`}
      onClick={toggle}
      title={label}
      type="button"
    >
      <Icon aria-hidden size={18} strokeWidth={1.75} />
    </button>
  );
}

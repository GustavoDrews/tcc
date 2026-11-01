import { defineConfig, loadEnv } from "vite";

// @tcc/ui é um link `file:` sem node_modules próprio: react, lucide-react e viem vêm sempre deste app.
export const dedupe = ["react", "react-dom", "lucide-react", "viem"];

export default defineConfig(({ mode }) => ({
  resolve: { dedupe },
  server: {
    host: "127.0.0.1",
    // O portal fala com a API na mesma origem (cookie de sessão sem CORS): em desenvolvimento, o Vite repassa `/api`.
    proxy: { "/api": { target: loadEnv(mode, ".", "").API_DESTINO_PROXY || "http://127.0.0.1:8000" } }
  }
}));

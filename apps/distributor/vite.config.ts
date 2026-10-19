import { defineConfig } from "vite";

// @tcc/ui é um link `file:` sem node_modules próprio: react, lucide-react e viem vêm sempre deste app.
export const dedupe = ["react", "react-dom", "lucide-react", "viem"];

export default defineConfig({
  resolve: { dedupe },
  server: {
    host: "127.0.0.1"
  }
});

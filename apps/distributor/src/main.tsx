import React from "react";
import ReactDOM from "react-dom/client";
import { ProvedorCotacao } from "@tcc/ui";
import App from "./App";
import "@fontsource-variable/exo-2";
import "@fontsource-variable/nunito";
import "@tcc/ui/estilos.css";
import "./estilos.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ProvedorCotacao>
      <App />
    </ProvedorCotacao>
  </React.StrictMode>
);

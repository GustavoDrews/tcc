import React from "react";
import ReactDOM from "react-dom/client";
import { QuoteProvider } from "@tcc/ui";
import App from "./App";
import "@fontsource-variable/exo-2";
import "@fontsource-variable/nunito";
import "@tcc/ui/styles.css";
import "./styles.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QuoteProvider>
      <App />
    </QuoteProvider>
  </React.StrictMode>
);

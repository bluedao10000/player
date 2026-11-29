import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./tokens/tokens.css";
import "./tokens/keyframes.css";
import "./tokens/base.css";
import { ThemeProvider } from "./theme/ThemeProvider";
import { WorkbenchApp } from "./features/workbench/shell/WorkbenchApp";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <WorkbenchApp />
    </ThemeProvider>
  </StrictMode>,
);

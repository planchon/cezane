// First: the live player's static files (see remotion-base.ts).
import "./remotion-base";
// Inter with its optical-size axis, bundled for offline use. The UI uses weights 450 and 550 only.
import "@fontsource-variable/inter/opsz.css";
import "tldraw/tldraw.css";
import "./styles.css";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ProjectsProvider } from "./projects";
import { AppProvider } from "./store";
import { initTheme } from "./ui/theme";

if (navigator.userAgent.includes("Electron")) document.documentElement.classList.add("is-electron");
initTheme();

createRoot(document.getElementById("root")!).render(
  <ProjectsProvider>
    <AppProvider>
      <App />
    </AppProvider>
  </ProjectsProvider>,
);

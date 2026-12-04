import "@fontsource-variable/newsreader/opsz.css";
import "@fontsource-variable/newsreader/opsz-italic.css";
import "@fontsource-variable/jetbrains-mono/wght.css";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/editor.css";
import "./styles/review.css";

import { mount } from "svelte";
import App from "./App.svelte";
import { app } from "./lib/app.svelte";
import { connect } from "./lib/ipc";

async function start() {
  const backend = await connect();
  const root = document.documentElement;
  root.dataset.platform = backend.platform;
  if (backend.mock) root.dataset.mock = "";

  // Anything uncaught is a bug; make sure it leaves a trace.
  window.addEventListener("error", (event) => {
    backend.reportError(`${event.message} (${event.filename}:${event.lineno})`);
  });
  window.addEventListener("unhandledrejection", (event) => {
    backend.reportError(`Unhandled rejection: ${event.reason?.stack ?? event.reason}`);
  });

  if (backend.view === "main") {
    // Have the project and preferences in hand before the first paint, so
    // the window never flashes an empty or default-styled state.
    const [project] = await Promise.all([backend.currentProject(), app.loadSettings()]);
    app.setProject(project, true);
  }

  mount(App, { target: document.getElementById("app")! });
}

void start();

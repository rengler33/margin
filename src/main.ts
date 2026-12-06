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
import { mark } from "./lib/startup";

async function start() {
  mark("script started");
  const backend = await connect();
  mark("bridge ready");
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
    mark("project and settings loaded");
  } else {
    // Welcome wears the theme too, and follows it when it changes.
    await app.loadTheme();
    backend.on<[string, string]>("settings:changed", ([key, value]) => {
      if (key === "theme") app.applySetting(key, value);
    });
  }

  mount(App, { target: document.getElementById("app")! });
  mark("interface mounted");
}

void start();

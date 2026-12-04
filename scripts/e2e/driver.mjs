// Drive the real app through WebKitGTK's remote inspector.
//
// Start Margin with WEBKIT_INSPECTOR_HTTP_SERVER=127.0.0.1:<port> (debug
// builds only) and this evaluates JavaScript inside its web view, which is
// enough to click, type and read back what the interface shows.

export async function connect(port, { timeout = 15000 } = {}) {
  const deadline = Date.now() + timeout;
  let socketPath;
  // The target appears once the window has loaded its page.
  while (!socketPath) {
    try {
      const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
      socketPath = /\/socket\/\d+\/\d+\/WebPage/.exec(html)?.[0];
    } catch {
      // Not listening yet.
    }
    if (!socketPath) {
      if (Date.now() > deadline) throw new Error("no inspectable page appeared");
      await sleep(250);
    }
  }

  const ws = new WebSocket(`ws://127.0.0.1:${port}${socketPath}`);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", () => reject(new Error("inspector socket failed")), { once: true });
  });

  // Pages are reached through a Target that wraps each message.
  let targetId = null;
  let nextId = 1;
  const pending = new Map();
  const targetReady = new Promise((resolve) => {
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.method === "Target.targetCreated") {
        targetId = message.params.targetInfo.targetId;
        resolve();
      } else if (message.method === "Target.dispatchMessageFromTarget") {
        const inner = JSON.parse(message.params.message);
        const waiter = pending.get(inner.id);
        if (waiter) {
          pending.delete(inner.id);
          if (inner.error) waiter.reject(new Error(inner.error.message));
          else waiter.resolve(inner.result);
        }
      }
    });
  });
  await Promise.race([targetReady, sleep(5000).then(() => Promise.reject(new Error("no page target")))]);

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(
        JSON.stringify({
          id: 100000 + id,
          method: "Target.sendMessageToTarget",
          params: { targetId, message: JSON.stringify({ id, method, params }) },
        }),
      );
    });

  /** Evaluate an expression in the page and return its (JSON-able) value. */
  async function evaluate(expression) {
    const { result, wasThrown } = await send("Runtime.evaluate", {
      expression: `JSON.stringify((${expression}) ?? null)`,
      returnByValue: true,
    });
    if (wasThrown) throw new Error(`page threw: ${result.description ?? result.value}`);
    return JSON.parse(result.value);
  }

  /** Run an async function body in the page and wait for what it returns. */
  async function run(body, { timeout = 10000 } = {}) {
    const slot = `__e2e_${nextId}`;
    await evaluate(
      `(window.${slot} = undefined, (async () => { ${body} })().then(` +
        `(value) => { window.${slot} = { value: value ?? null }; },` +
        `(error) => { window.${slot} = { error: String(error && error.stack || error) }; }), true)`,
    );
    const until = Date.now() + timeout;
    for (;;) {
      const outcome = await evaluate(`window.${slot}`);
      if (outcome) {
        if (outcome.error) throw new Error(`page rejected: ${outcome.error}`);
        return outcome.value;
      }
      if (Date.now() > until) throw new Error(`timed out waiting for: ${body.slice(0, 80)}`);
      await sleep(100);
    }
  }

  /** Poll until an expression is truthy; returns its value. */
  async function waitFor(expression, { timeout = 8000, what = expression } = {}) {
    const until = Date.now() + timeout;
    for (;;) {
      const value = await evaluate(expression);
      if (value) return value;
      if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
      await sleep(100);
    }
  }

  return { evaluate, run, waitFor, close: () => ws.close() };
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

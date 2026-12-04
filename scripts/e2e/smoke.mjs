// End-to-end smoke test of the real app: the editing loop and the review
// loop, over real IPC, against a real folder. Run by scripts/e2e.sh.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connect, sleep } from "./driver.mjs";

const [port, project] = process.argv.slice(2);
const readme = join(project, "README.md");
const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const page = await connect(port);
const click = (selector, text) =>
  page.evaluate(
    `(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})]` +
      `.find((e) => ${text ? `e.textContent.trim() === ${JSON.stringify(text)}` : "true"});` +
      ` if (!el) return false; el.click(); return true; })()`,
  );
const text = (selector) =>
  page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent.trim() ?? null`);

try {
  // ── Open ────────────────────────────────────────────────────────────────
  await page.waitFor(`document.querySelector(".cm-content")?.textContent.includes("Example")`, {
    what: "the document to load",
  });
  check("project opens on the README", true);

  // ── Type, autosave ──────────────────────────────────────────────────────
  check("switches to Live mode", await click(".toolbar .segmented button", "Live"));
  await page.waitFor(`!!document.querySelector(".md-mode-live")`);
  await page.run(`
    const content = document.querySelector(".cm-content");
    content.focus();
    const range = document.createRange();
    range.selectNodeContents(content);
    range.collapse(false);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    await new Promise((r) => setTimeout(r, 100));
    document.execCommand("insertText", false, "Typed in Margin.");
  `);
  const before = readFileSync(readme, "utf8");
  check("typing does not write immediately", !before.includes("Typed in Margin."));
  await sleep(2600);
  const after = readFileSync(readme, "utf8");
  check("the edit is autosaved to disk", after.includes("Typed in Margin."), JSON.stringify(after));
  check(
    "the rest of the file is untouched",
    after.replace("Typed in Margin.", "") === "# Example\n\nA test project.\n",
    JSON.stringify(after),
  );
  check("your own edit raises no unread banner", (await text(".banner")) === null);
  check("the toolbar credits you", (await text(".subtitle"))?.includes("Edited by you"));

  // ── Something else edits the file ───────────────────────────────────────
  writeFileSync(readme, after.replace("A test project.", "A test project, edited by an agent."));
  await page.waitFor(`document.querySelector(".banner")?.textContent.includes("External made")`, {
    what: "the unread banner",
  });
  check("an outside edit is flagged as External", true, await text(".banner .text"));
  check(
    "the editor shows the new text without a reload",
    await page.evaluate(`document.querySelector(".cm-content").textContent.includes("edited by an agent")`),
  );

  // ── Review ──────────────────────────────────────────────────────────────
  await click(".banner .review");
  await page.waitFor(`document.querySelectorAll(".rv-hunk-head").length`, { what: "the redline" });
  check("review shows one change", (await page.evaluate(`document.querySelectorAll(".rv-hunk-head").length`)) === 1);
  check(
    "the redline marks the inserted words",
    (await text(".rv-ins"))?.includes("edited by an agent"),
    await text(".rv-ins"),
  );
  check("the change is attributed to External", (await text(".rv-who")) === "External");

  await click(".compare .segmented button", "Side by side");
  await page.waitFor(`document.querySelectorAll(".cm-mergeViewEditor").length === 2`, { what: "side by side" });
  check("side by side renders both versions", true);
  await click(".compare .segmented button", "Source");
  await page.waitFor(`!!document.querySelector(".view .md-mode-source")`, { what: "source diff" });
  check("source diff renders", !!(await page.evaluate(`!!document.querySelector(".cm-deletedChunk")`)));
  await click(".compare .segmented button", "Redline");
  await page.waitFor(`!!document.querySelector(".rv-revert")`);

  // ── Revert ──────────────────────────────────────────────────────────────
  await click(".rv-revert");
  await page.waitFor(`!document.querySelector(".rv-hunk-head")`, { what: "the change to be reverted" });
  const reverted = readFileSync(readme, "utf8");
  check("revert restores the text on disk", reverted === after, JSON.stringify(reverted));
  await click(".actions button", "Done");
  await page.waitFor(`!document.querySelector(".review")`);
  check("nothing is left unread after the revert", (await text(".banner")) === null);

  // ── History ─────────────────────────────────────────────────────────────
  await click('button[aria-label="Show history"]');
  await page.waitFor(`document.querySelectorAll(".timeline .row").length >= 4`, { what: "the timeline" });
  const who = await page.evaluate(`[...document.querySelectorAll(".timeline .row .who")].map((e) => e.textContent.trim())`);
  check("the timeline lists every turn", who.join(",") === "Now,You,External,You,First seen,Commit", who.join(","));
} catch (error) {
  check("completed without error", false, error.message);
}

page.close();
writeFileSync(process.env.E2E_REPORT ?? "/dev/null", JSON.stringify(checks, null, 2));
process.exit(checks.every((c) => c.ok) ? 0 : 1);

// End-to-end smoke test of the real app: the editing loop and the review
// loop, over real IPC, against a real folder. Run by scripts/e2e.sh.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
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
  // A project opened for the first time has no file to go back to.
  await page.waitFor(`!!document.querySelector(".placeholder .open")`, { what: "Open a file" });
  const hidden = () =>
    page.evaluate(
      `[".slot.left", ".slot.right"].map((s) => document.querySelector(s).classList.contains("closed")).join(",")`,
    );
  check("a project opens the first time with both panels hidden", (await hidden()) === "true,true", await hidden());
  check(
    "and with no document, only a button",
    (await text(".placeholder .open")) === "Open a file" &&
      (await text(".cm-content")) === "" &&
      !(await page.evaluate(`!!document.querySelector('.toolbar [aria-label="View mode"]')`)),
  );
  await click(".placeholder .open");
  await page.waitFor(`!document.querySelector(".slot.left").classList.contains("closed")`, { what: "the sidebar" });
  check("Open a file shows the sidebar and not the panel", (await hidden()) === "false,true", await hidden());
  await click("nav .row.file .label", "README.md");
  await page.waitFor(`document.querySelector(".cm-content")?.textContent.includes("Example")`, {
    what: "the document to load",
  });
  check("a file chosen there opens", true);
  check("in Read, the first time", await page.evaluate(`!!document.querySelector(".md-editor .md-mode-read")`));
  check(
    "the panel can be shown once a file is open",
    await page.evaluate(`!!document.querySelector('[aria-label="Show threads, changes and history"]')`),
  );
  await page.waitFor(`document.querySelector("img.cm-md-img")?.naturalWidth === 1`, {
    what: "the image to load",
  });
  check("an image inside the project is shown", true);

  // ── Between documents ───────────────────────────────────────────────────
  const title = () => text(".toolbar .title");
  const enabled = (label) =>
    page.evaluate(`!document.querySelector('.toolbar .nav button[aria-label="${label}"]').disabled`);
  const showing = (name) =>
    page.waitFor(`document.querySelector(".toolbar .title")?.textContent === ${JSON.stringify(name)}`, {
      what: `${name} to open`,
    });
  check("there is nowhere to go back to at first", !(await enabled("Back")) && !(await enabled("Forward")));
  await click("nav .row.file .label", "guide.md");
  await showing("guide.md");
  await page.waitFor(`!!document.querySelector(".cm-content [data-href]")`, { what: "the link" });
  const top = await page.evaluate(
    `JSON.stringify([...document.querySelectorAll(".cm-content .cm-line")].slice(0, 3)` +
      `.map((l) => [l.classList.contains("cm-md-frontmatter"), l.classList.contains("cm-md-h"), l.textContent]))`,
  );
  check(
    "frontmatter is shown as YAML, not as markdown",
    top === JSON.stringify([[true, false, "frontmatter"], [true, false, "name: guide"], [true, false, "# a YAML comment, not a heading"]]),
    top,
  );
  // The package that draws a diagram is fetched when the first one is on
  // show, and its drawing carries a stylesheet of its own: both are up to
  // the app's content security policy, which only the real app has.
  const diagram = await page
    .waitFor(
      `!!document.querySelector(".cm-md-mermaid-picture svg") || document.querySelector(".cm-md-mermaid-error")?.textContent`,
      { timeout: 20000, what: "the diagram" },
    )
    .catch((error) => error.message);
  check("a block marked mermaid is drawn as a diagram", diagram === true, diagram === true ? "" : String(diagram));
  check(
    "in place of its source",
    !(await page.evaluate(`document.querySelector(".cm-content").textContent.includes("graph TD")`)),
  );
  await click(".cm-md-mermaid-zoom");
  const closer = await page.evaluate(
    `document.querySelector(".md-diagram-viewer .cm-md-mermaid-picture svg")?.textContent.includes("Review") ? ` +
      `document.querySelector(".md-diagram-viewer-size").textContent : null`,
  );
  check("its button shows it by itself over the window", /^\d+%$/.test(closer ?? ""), String(closer));
  await page.run(
    `document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));`,
  );
  check("and Escape goes back to the document", !(await page.evaluate(`!!document.querySelector(".md-diagram-viewer")`)));
  await page.run(`
    const link = document.querySelector(".cm-content [data-href]");
    link.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    link.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }));
  `);
  await showing("README.md");
  check("a link opens the document it points to", true);
  await click('.toolbar .nav button[aria-label="Back"]');
  await showing("guide.md");
  check("Back returns to the document before", await enabled("Forward"));

  // A table is drawn in place of its lines, and its text is selected and
  // commented on as a line's is: the third row, from one cell into the next.
  await page.waitFor(`!!document.querySelector(".cm-md-table")`, { what: "the table" });
  await page.run(`
    const texts = [];
    const walker = document.createTreeWalker(document.querySelector(".cm-md-table"), NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node);
    const from = texts.find((t) => t.textContent === "Review it");
    const to = texts.find((t) => t.textContent === "Claude first");
    getSelection().setBaseAndExtent(from, "Review ".length, to, "Claude".length);
  `);
  await page.waitFor(`!!document.querySelector(".selection-bar .comment")`, { what: "the toolbar for a selection in a table" });
  await click(".selection-bar .comment");
  await page.waitFor(`!!document.querySelector(".popover textarea")`, { what: "the comment popover" });
  check(
    "a selection in a table is the markdown it covers",
    (await text(".popover blockquote")) === "it | Claude",
    await text(".popover blockquote"),
  );
  const drafted = await page.evaluate(
    `JSON.stringify([...document.querySelectorAll(".cm-md-table .cm-thread-draft")].map((el) => el.textContent))`,
  );
  check("and is marked in the table while the comment is written", drafted === JSON.stringify(["it", "Claude"]), drafted);
  await click(".popover .cancel");
  await page.waitFor(`!document.querySelector(".popover") && !document.querySelector(".cm-thread-draft")`, {
    what: "the comment to be put away",
  });

  // In Edit the table stays drawn, and a cell is typed into where it stands
  // (spec 013): what is typed is written to that cell of the file, and to
  // nothing else in it.
  const guide = join(project, "guide.md");
  const guideBefore = readFileSync(guide, "utf8");
  await click(".toolbar .segmented button", "Edit");
  await page.waitFor(`!!document.querySelector(".md-mode-live .cm-md-table")`, { what: "the table in Edit" });
  await page.run(`
    const cell = [...document.querySelectorAll(".cm-md-table td")].find((td) => td.textContent === "You");
    cell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
  `);
  await page.waitFor(`document.activeElement?.classList.contains("cm-md-cell-edit")`, { what: "the cell to open" });
  check("a press on a cell in Edit opens it to type in", (await text(".cm-md-cell-edit")) === "You");
  await page.run(`document.execCommand("insertText", false, " and me");`);
  await page.waitFor(`document.querySelector(".cm-md-cell-edit")?.textContent === "You and me"`, { what: "the typing" });
  await page.run(
    `document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));`,
  );
  await page.waitFor(`document.activeElement?.textContent === "Review it"`, { what: "the next cell" });
  check(
    "Tab goes to the next cell, and the one left is drawn again",
    await page.evaluate(`[...document.querySelectorAll(".cm-md-table td")].some((td) => td.textContent === "You and me")`),
  );
  await sleep(2600);
  const guideAfter = readFileSync(guide, "utf8");
  check(
    "what is typed in a cell is saved to that cell, and the rest of the file is untouched",
    guideAfter === guideBefore.replace("| Read it | You |", "| Read it | You and me |"),
    JSON.stringify(guideAfter),
  );
  await click(".toolbar .segmented button", "Read");
  await page.waitFor(`!!document.querySelector(".md-mode-read") && !document.querySelector(".cm-md-cell-edit")`, {
    what: "Read again",
  });
  await click('.toolbar .nav button[aria-label="Forward"]');
  await showing("README.md");
  check("Forward goes on again", (await enabled("Back")) && !(await enabled("Forward")), await title());
  await page.waitFor(`document.querySelector(".cm-content")?.textContent.includes("Example")`, {
    what: "the readme to load again",
  });

  // ── Go to File ──────────────────────────────────────────────────────────
  // ⌘P is the native menu's, which can't be pressed from here; ask as the
  // menu does, with the event the shell sends.
  const goToFile = async () => {
    await page.run(
      `await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "menu", payload: "go-to-file" });`,
    );
    await page.waitFor(`document.activeElement?.matches('[aria-label="Go to file"] input')`, {
      what: "Go to File, with the keyboard in its field",
    });
  };
  const press = (key) =>
    page.run(
      `document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }));`,
    );
  const chosen = () => text('#go-to-file-list [aria-selected="true"] .name');
  const closed = () =>
    page.waitFor(`!document.querySelector('[aria-label="Go to file"]')`, { what: "Go to File to close" });
  await goToFile();
  check("Go to File starts on the file before this one", (await chosen()) === "guide.md", await chosen());
  await page.run(`document.execCommand("insertText", false, "rdme");`);
  await page.waitFor(`document.querySelectorAll("#go-to-file-list .row").length === 1`, { what: "one match" });
  check(
    "it finds a file by letters of its name, and marks them",
    (await chosen()) === "README.md" &&
      (await page.evaluate(`[...document.querySelectorAll("#go-to-file-list .row b")].map((b) => b.textContent).join("")`)) === "RDME",
  );
  await page.run(`document.activeElement.select(); document.execCommand("delete");`);
  await page.waitFor(`document.querySelectorAll("#go-to-file-list .row").length === 2`, { what: "every file again" });
  await press("ArrowDown");
  await page.waitFor(`document.querySelector('#go-to-file-list [aria-selected="true"] .name')?.textContent === "README.md"`, {
    what: "the second row to be chosen",
  });
  await press("ArrowDown");
  await page.waitFor(`document.querySelector('#go-to-file-list [aria-selected="true"] .name')?.textContent === "guide.md"`, {
    what: "the choice to come round to the first row",
  });
  check("the arrow keys move the choice, and come round at the end", true);
  await press("Escape");
  await closed();
  check("Escape closes it and opens nothing", (await title()) === "README.md", await title());
  await goToFile();
  await press("Enter");
  await showing("guide.md");
  await closed();
  check("Return opens the chosen file", true);
  await goToFile();
  check("the file just left is now first", (await chosen()) === "README.md", await chosen());
  await press("Enter");
  await showing("README.md");
  await page.waitFor(`document.querySelector(".cm-content")?.textContent.includes("Example")`, {
    what: "the readme to load once more",
  });

  // ── Type, autosave ──────────────────────────────────────────────────────
  check("switches to Edit mode", await click(".toolbar .segmented button", "Edit"));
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
    after.replace("Typed in Margin.", "") === "# Example\n\nA test project.\n\n![dot](pixel.png)\n",
    JSON.stringify(after),
  );
  check("your own edit raises no unread banner", (await text(".banner")) === null);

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
  await click(".compare .segmented button", "Raw");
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

  // ── Threads ─────────────────────────────────────────────────────────────
  await page.run(`
    const line = [...document.querySelectorAll(".cm-line")].find((l) => l.textContent.includes("A test project"));
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) if (node.textContent.includes("test project")) break;
    const start = node.textContent.indexOf("test project");
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + "test project".length);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  `);
  await page.waitFor(`!!document.querySelector(".selection-bar .comment")`, { what: "the selection toolbar" });
  await click(".selection-bar .comment");
  await page.waitFor(`!!document.querySelector(".popover textarea")`, { what: "the comment popover" });
  check("the popover quotes the selection", (await text(".popover blockquote")) === "test project");
  await page.run(`
    const area = document.querySelector(".popover textarea");
    area.value = "Which project?";
    area.dispatchEvent(new Event("input", { bubbles: true }));
  `);
  await click(".popover .submit");
  await page.waitFor(`document.querySelectorAll(".thread").length === 1`, { what: "the new thread" });
  check("the thread appears in the panel", (await text(".thread .body")) === "Which project?");
  check("its text is highlighted", (await text(".cm-thread")) === "test project");
  check("the sidebar counts it", (await text("nav .row.selected .count")) === "1");

  // Sent to the agent (scripts/e2e.sh puts a stand-in for Claude Code on the
  // path), which answers through the `margin` command: another process, on
  // the same database.
  await page.waitFor(`!!document.querySelector(".thread .send-to")`, { what: "Send to Claude" });
  check("the thread can be sent to the agent", (await text(".thread .send-to")) === "Send to Claude");
  await click(".thread .send-to");
  await page.waitFor(`!!document.querySelector(".thread .byline.ai")`, { what: "the agent's reply", timeout: 20000 });
  const answer = await page.evaluate(
    `JSON.stringify([...document.querySelectorAll(".thread .message")].map((m) =>` +
      ` [m.querySelector(".byline strong").textContent, m.querySelector(".body").textContent]))`,
  );
  check(
    "the agent's reply appears in the thread under its name",
    answer === JSON.stringify([["You", "Which project?"], ["Claude", "The Example project."]]),
    answer,
  );
  await page.waitFor(`!!document.querySelector(".thread .send-to")`, { what: "the run to end" });
  check("the session row counts the conversation", (await text(".session .meta"))?.includes("1 conversation"), await text(".session .meta"));

  // The text moves and is lightly edited by someone else; the thread follows.
  writeFileSync(readme, "An introduction.\n\n" + readFileSync(readme, "utf8").replace("A test project.", "A small test project."));
  await page.waitFor(`document.querySelector(".cm-content").textContent.includes("An introduction")`, {
    what: "the outside edit",
  });
  await sleep(300);
  check("the highlight follows the text", (await text(".cm-thread")) === "test project", await text(".cm-thread"));
  await click(".thread .resolve");
  await page.waitFor(`!document.querySelector(".cm-thread")`, { what: "the thread to resolve" });
  check("resolving removes the highlight", (await text(".resolved-toggle"))?.includes("1 resolved thread"));
  await click(".banner .read");
  await page.waitFor(`!document.querySelector(".banner")`, { what: "mark as read" });
  check("mark as read clears the banner", true);

  // ── Changes ─────────────────────────────────────────────────────────────
  await click(".tabs button", "Changes");
  await page.waitFor(`document.querySelectorAll(".timeline .row").length >= 4`, { what: "the timeline" });
  const who = await page.evaluate(`[...document.querySelectorAll(".timeline .row .who")].map((e) => e.textContent.trim())`);
  check("the timeline lists every turn", who.join(",") === "External,You,External,You,Commit", who.join(","));

  // One click on a change compares the file just before it with just after.
  const ends = () =>
    page.evaluate(
      `[...document.querySelectorAll(".timeline .row")].map((row) => [...row.querySelectorAll(".end:not(.ghost) .tag")]` +
        `.map((t) => t.textContent.trim()).join("+")).join(",")`,
    );
  await page.run(`document.querySelectorAll(".timeline .row")[1].click();`);
  await page.waitFor(`document.querySelectorAll(".timeline .end:not(.ghost)").length === 2`, { what: "the comparison's two ends" });
  check("a click on a change puts New above it and Old below", (await ends()) === ",New+Old,,,", await ends());
  // A second click stretches the comparison to take that change in too.
  await page.run(`document.querySelectorAll(".timeline .row")[3].click();`);
  await page.waitFor(`!document.querySelectorAll(".timeline .row")[1].querySelector(".end.below")`, { what: "the wider comparison" });
  check("a second click moves Old below the other change", (await ends()) === ",New,,Old,", await ends());

  // ── History ─────────────────────────────────────────────────────────────
  // Choosing another tab leaves the comparison behind.
  await click(".tabs button", "History");
  await page.waitFor(`!document.querySelector(".review")`, { what: "the review to close" });
  check("choosing the History tab ends the comparison", true);
  await page.waitFor(`document.querySelectorAll(".checkpoints .row").length >= 4`, { what: "the checkpoints" });
  const points = await page.evaluate(
    `JSON.stringify([...document.querySelectorAll(".checkpoints .row")].map((r) => r.textContent.replace(/\\s+/g, " ").trim()))`,
  );
  const listed = JSON.parse(points);
  check(
    "the History tab lists the file's checkpoints, back to the first",
    listed.length === 5 && listed[0].endsWith("Current") && listed.at(-1).startsWith("First seen"),
    points,
  );
  await page.run(`[...document.querySelectorAll(".checkpoints .row")].at(-1).click();`);
  await page.waitFor(`document.querySelector(".version .cm-content")?.textContent.includes("A test project")`, {
    what: "the old version",
  });
  const old = await text(".version .cm-content");
  check(
    "a checkpoint shows the whole file as it was then",
    !old.includes("Typed in Margin") && !old.includes("An introduction"),
    old,
  );
  check("the file on disk is untouched by looking", readFileSync(readme, "utf8").includes("An introduction"));
  check(
    "an old version can't be edited",
    (await page.evaluate(`[...document.querySelectorAll(".toolbar .segmented button")].map((b) => b.textContent.trim()).join(",")`)) ===
      "Read,Raw",
  );
  await click(".toolbar .actions button", "Done");
  await page.waitFor(`!document.querySelector(".version")`, { what: "the live document" });
  check(
    "Done returns to the live document and its threads",
    (await page.evaluate(`document.querySelector('.tabs button[aria-selected="true"]').textContent.trim()`)).startsWith("Threads"),
  );

  // ── Every file ──────────────────────────────────────────────────────────
  const others = () =>
    page.evaluate(`[...document.querySelectorAll("nav .tree .row.other")].map((r) => r.textContent.trim()).join(",")`);
  check("files that aren't markdown are hidden at first", (await others()) === "", await others());
  await click('nav .tool[aria-label="Show all files"]');
  await page.waitFor(`!!document.querySelector("nav .tree .row.other")`, { what: "the other files" });
  check("Show All Files lists them", (await others()).split(",").includes("pixel.png"), await others());
  check(
    "markdown is still listed, and still the open document",
    (await text("nav .tree .row.selected .label")) === (await title()),
  );
  // Opening pixel.png would start an image viewer; ask for a file the
  // sidebar doesn't list, which the engine has to refuse.
  const refused = await page.run(`
    try {
      await window.__TAURI_INTERNALS__.invoke("open_other_file", { path: "../outside.txt" });
      return false;
    } catch {
      return true;
    }
  `);
  check("a file the sidebar doesn't list is not handed to an application", refused);
  await click('nav .tool[aria-label="Show all files"]');
  await page.waitFor(`!document.querySelector("nav .tree .row.other")`, { what: "the other files to go" });
  check("and hides them again", true);

  // ── New folder and file ─────────────────────────────────────────────────
  // New File and New Folder are in a native menu, which can't be clicked from
  // here; ask as the menu does, with the event the shell sends.
  const ask = (kind, folder) =>
    page.run(
      `await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", ` +
        `{ event: "tree:new", payload: { kind: ${JSON.stringify(kind)}, folder: ${JSON.stringify(folder)} } });`,
    );
  const name = async (value) => {
    await page.waitFor(`document.activeElement?.matches("nav .row.naming input")`, { what: "the name field" });
    await page.run(`
      const input = document.activeElement;
      document.execCommand("insertText", false, ${JSON.stringify(value)});
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    `);
  };
  await ask("folder", "");
  await name("drafts");
  await page.waitFor(
    `[...document.querySelectorAll("nav .row.folder")].some((r) => r.textContent.trim() === "drafts")`,
    { what: "the new folder" },
  );
  check("a new folder is listed, though it holds no markdown yet", existsSync(join(project, "drafts")));
  await ask("file", "drafts");
  await name("notes");
  await showing("notes.md");
  check("a new file is given .md and opened", readFileSync(join(project, "drafts", "notes.md"), "utf8") === "");
  await page.waitFor(`!!document.querySelector(".md-mode-live") && document.activeElement?.matches(".cm-content")`, {
    what: "the new file in Edit",
  });
  check("a new file opens in Edit, ready to type in", true);
  check("a file you make raises no unread banner", (await text(".banner")) === null);
  await ask("file", "drafts");
  await name("notes.md");
  await page.waitFor(`!!document.querySelector("nav .row.naming .reason")`, { what: "the reason" });
  check("a name that is taken is refused, and says why", (await text("nav .row.naming .reason"))?.includes("already"));
  await page.run(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));`);
  await page.waitFor(`!document.querySelector("nav .row.naming")`, { what: "the name field to close" });

  // ── Moving ──────────────────────────────────────────────────────────────
  // Drag the new file out of its folder onto the Project heading: the top.
  await page.run(`
    const row = [...document.querySelectorAll("nav .tree .row.file")].find((r) => r.textContent.trim() === "notes.md");
    const heading = document.querySelector("nav .tree .heading h2");
    const at = (el) => {
      const box = el.getBoundingClientRect();
      return { clientX: box.left + 20, clientY: box.top + box.height / 2, button: 0, buttons: 1, bubbles: true, isPrimary: true };
    };
    row.dispatchEvent(new PointerEvent("pointerdown", at(row)));
    window.dispatchEvent(new PointerEvent("pointermove", at(heading)));
    await new Promise((r) => requestAnimationFrame(r));
    window.dispatchEvent(new PointerEvent("pointerup", at(heading)));
  `);
  // In drafts/ the toolbar names the folder under the file's name; at the top
  // there is none.
  await page.waitFor(`!document.querySelector(".toolbar .subtitle")`, { what: "the open file to follow the move" });
  check(
    "a file dragged to the top of the project moves there, and stays open",
    existsSync(join(project, "notes.md")) && !existsSync(join(project, "drafts", "notes.md")) && (await title()) === "notes.md",
  );

  // ── Read, Edit and Raw keep their place ─────────────────────────────────
  // A long document, pasted into notes.md, with headings that are a
  // different height in each mode. The cursor goes on a line partway down
  // the window in Raw; the line stays there through Edit, Read and Raw.
  await page.run(`
    const lines = [];
    for (let i = 1; i <= 150; i++) lines.push(i % 10 === 1 ? "## Part " + i : "Paragraph " + i + " of the long notes.", "");
    const data = new DataTransfer();
    data.setData("text/plain", lines.join("\\n"));
    document.querySelector(".cm-content").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  `);
  await click(".toolbar .segmented button", "Raw");
  await page.waitFor(`!!document.querySelector(".md-mode-source")`, { what: "Raw" });
  const placed = await page.run(`
    const scroller = document.querySelector(".cm-scroller");
    scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) / 2;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const top = scroller.getBoundingClientRect().top;
    const line = [...document.querySelectorAll(".cm-line")].find(
      (l) => l.textContent.startsWith("Paragraph") && l.getBoundingClientRect().top > top + 200,
    );
    const range = document.createRange();
    range.setStart(line.firstChild, 4);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    await new Promise((r) => setTimeout(r, 100));
    return [line.textContent, Math.round(line.getBoundingClientRect().top - top)];
  `);
  // A switch settles over a few frames, under a still copy of the old mode;
  // it is done when the copy is gone.
  const placeOf = (mode) =>
    page.run(`
      const editor = document.querySelector(".cm-editor");
      for (let i = 0; i < 100 && (!editor.classList.contains("md-mode-${mode}") || document.querySelector(".md-still")); i++) {
        await new Promise((r) => setTimeout(r, 20));
      }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await new Promise((r) => setTimeout(r, 300));
      const scroller = document.querySelector(".cm-scroller");
      const line = [...document.querySelectorAll(".cm-line")].find((l) => l.textContent === ${JSON.stringify(placed[0])});
      return [
        line ? Math.round(line.getBoundingClientRect().top - scroller.getBoundingClientRect().top) : null,
        document.activeElement?.matches(".cm-content") && !!line?.contains(getSelection().focusNode),
      ];
    `);
  const places = [];
  for (const [mode, id] of [["Edit", "live"], ["Read", "read"], ["Raw", "source"]]) {
    await click(".toolbar .segmented button", mode);
    places.push([mode, ...(await placeOf(id))]);
  }
  check(
    "Edit, Read and Raw keep the cursor's line where it was in the window",
    places.every(([, at]) => at !== null && Math.abs(at - placed[1]) <= 4),
    JSON.stringify([placed, places]),
  );
  check("Edit and Raw keep the cursor, with the keyboard", places[0][2] && places[2][2], JSON.stringify(places));

  // ── Collapsing sections ─────────────────────────────────────────────────
  // The long notes are open in Raw, the cursor where it was put. Another
  // section is collapsed with the arrow beside its heading: the one before
  // the cursor's if its heading is drawn, which takes lines out from above
  // the cursor, or else the one after. It stays collapsed through Edit, Read
  // and Raw, and the cursor's line stays where it is in the window. What a
  // collapsed section does to the cursor and to edits is in
  // src/lib/editor/fold.test.ts.
  const collapsed = await page.run(`
    const lines = [...document.querySelectorAll(".cm-line")];
    const at = lines.findIndex((l) => l.textContent === ${JSON.stringify(placed[0])});
    const heads = lines.filter((l, i) => l.querySelector(".cm-md-fold") && i + 2 < lines.length);
    const before = heads.filter((l) => lines.indexOf(l) < at);
    const head = before.length > 1 ? before[before.length - 2] : heads.find((l) => lines.indexOf(l) > at);
    const name = head.textContent.replace(/^#+ /, "");
    const under = lines[lines.indexOf(head) + 2].textContent;
    head.querySelector(".cm-md-fold-toggle").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 300));
    const scroller = document.querySelector(".cm-scroller");
    const line = [...document.querySelectorAll(".cm-line")].find((l) => l.textContent === ${JSON.stringify(placed[0])});
    return [name, under, Math.round(line.getBoundingClientRect().top - scroller.getBoundingClientRect().top)];
  `);
  // Which headings are collapsed, and whether the line under the one just
  // collapsed is drawn.
  const sections = () =>
    page.run(`
      const lines = [...document.querySelectorAll(".cm-editor:not(.md-still) .cm-line")];
      return [
        lines.filter((l) => l.querySelector(".cm-md-fold-closed")).map((l) => l.textContent.replace(/^#+ /, "")).join(","),
        lines.some((l) => l.textContent === ${JSON.stringify(collapsed[1])}),
      ];
    `);
  const hides = (found) => found[0] === collapsed[0] && found[1] === false;
  check("the arrow beside a heading collapses its section", hides(await sections()), JSON.stringify([collapsed, await sections()]));
  const through = [];
  for (const [mode, id] of [["Edit", "live"], ["Read", "read"], ["Raw", "source"]]) {
    await click(".toolbar .segmented button", mode);
    const [top] = await placeOf(id);
    through.push([mode, top, ...(await sections())]);
  }
  check(
    "it stays collapsed in Edit, Read and Raw",
    through.every(([, , ...found]) => hides(found)),
    JSON.stringify(through),
  );
  check(
    "and the cursor's line stays where it was in the window",
    through.every(([, top]) => top !== null && Math.abs(top - collapsed[2]) <= 4),
    JSON.stringify([collapsed[2], through]),
  );
  check(
    "what is collapsed is kept for the file",
    await page.evaluate(
      `Object.entries(localStorage).some(([key, value]) => key.startsWith("margin:folds:") && value.includes(${JSON.stringify(collapsed[0])}))`,
    ),
  );
  await page.run(`
    document.querySelector(".cm-md-folded").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 300));
  `);
  const opened = await sections();
  check("the mark after the heading expands it again", opened[0] === "" && opened[1] === true, JSON.stringify(opened));

  // ── Colours ─────────────────────────────────────────────────────────────
  // A swatch colours the window and is kept; No Colour takes it off again.
  await page.run(`
    if (!document.querySelector('button[aria-label="Colours"]')?.offsetParent) {
      document.querySelector('[aria-label="Show threads, changes and history"]').click();
    }
  `);
  await page.waitFor(`!!document.querySelector('button[aria-label="Colours"]')?.offsetParent`, {
    what: "the panel",
  });
  await click('button[aria-label="Colours"]');
  await page.waitFor(`!!document.querySelector('[role="dialog"][aria-label="Colours"]')`, { what: "the colours" });
  await click('button[aria-label="#0090FF"]');
  await page.waitFor(`document.getElementById("app").style.getPropertyValue("--theme-sidebar").includes("0, 144, 255")`, {
    what: "the sidebar to take the colour",
  });
  const kept = await page.run(`return (await window.__TAURI_INTERNALS__.invoke("get_settings")).theme ?? null;`);
  check("a swatch colours the window and is kept", JSON.parse(kept ?? "{}").colors?.[0] === "#0090FF", kept);
  // Save is the last button in the row above the swatches, Default the first.
  await click(".saved > button:last-child");
  await page.waitFor(`!!document.querySelector('button[aria-label="Saved colours 1"]')`, { what: "the saved colours" });
  const looks = await page.run(`return (await window.__TAURI_INTERNALS__.invoke("get_settings")).looks ?? null;`);
  check("Save keeps the colours to come back to", JSON.parse(looks ?? "[]")[0]?.colors?.[0] === "#0090FF", looks);
  await click('button[aria-label="More colours"]');
  await click('button[aria-label="More colours"]');
  await click('button[aria-label="No colour"]');
  await page.waitFor(`!document.getElementById("app").style.getPropertyValue("--theme-sidebar")`, {
    what: "the colour to go",
  });
  check("No colour takes it off", true);
  await click('button[aria-label="Saved colours 1"]');
  await page.waitFor(`document.getElementById("app").style.getPropertyValue("--theme-sidebar").includes("0, 144, 255")`, {
    what: "the saved colours to come back",
  });
  await click(".saved > button:first-child");
  await page.waitFor(`!document.getElementById("app").style.getPropertyValue("--theme-sidebar")`, {
    what: "Default to take the colours off",
  });
  const reset = await page.run(`return (await window.__TAURI_INTERNALS__.invoke("get_settings")).theme ?? null;`);
  check("a saved set comes back, and Default puts Margin's own look back", JSON.parse(reset ?? "{}").intensity === 0, reset);
  await page.run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));`);

  // ── Vim keys ────────────────────────────────────────────────────────────
  // Off until the button beside the colours turns them on, and kept. With
  // them an x is a command and not a letter. notes.md is still open in Raw,
  // with the cursor in a paragraph.
  const vimSetting = () =>
    page.run(`return (await window.__TAURI_INTERNALS__.invoke("get_settings")).vim ?? null;`);
  const vimOn = `!!document.querySelector(".md-editor .cm-vimCursorLayer")`;
  check("vim keys are off to begin with", !(await page.evaluate(vimOn)) && (await vimSetting()) !== "true");
  await click('button[aria-label="Vim mode"]');
  await page.waitFor(vimOn, { what: "vim keys" });
  check("the vim button turns them on, and that is kept", (await vimSetting()) === "true");
  const struck = await page.run(`
    const content = document.querySelector(".md-editor .cm-content");
    content.focus();
    const press = async (key) => {
      content.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 100));
      return content.textContent.length;
    };
    const before = content.textContent.length;
    return [before - (await press("x")), before - (await press("u"))];
  `);
  check("x takes a character out and u puts it back", struck[0] === 1 && struck[1] === 0, JSON.stringify(struck));
  await click('button[aria-label="Vim mode"]');
  await page.waitFor(`!(${vimOn})`, { what: "vim keys to go" });
  check("the button turns them off again", (await vimSetting()) === "false");

  // ── Code wrapping ───────────────────────────────────────────────────────
  // Long lines of code wrap until Aa says to scroll them, and that is kept
  // with the reading settings. How a block is then drawn and scrolled is in
  // src/lib/editor/codescroll.test.ts; this is the setting, over the bridge.
  const wrapSetting = async () =>
    JSON.parse((await page.run(`return (await window.__TAURI_INTERNALS__.invoke("get_settings")).reading ?? "{}";`)) || "{}")
      .wrapCode ?? null;
  const wraps = `[...document.querySelectorAll('[aria-label="Long lines of code"] button')]` +
    `.map((b) => b.getAttribute("aria-checked")).join(",")`;
  check("code wraps to begin with", (await wrapSetting()) !== false, String(await wrapSetting()));
  await click('button[aria-label="Reading font and size"]');
  await page.waitFor(`!!document.querySelector('[aria-label="Long lines of code"]')`, { what: "the reading settings" });
  check("Aa says so", (await page.evaluate(wraps)) === "true,false", await page.evaluate(wraps));
  await click('[aria-label="Long lines of code"] button', "Scroll");
  await page.waitFor(`${wraps} === "false,true"`, { what: "Scroll to be chosen" });
  await sleep(200);
  check("Scroll turns wrapping off, and that is kept", (await wrapSetting()) === false, String(await wrapSetting()));
  await click('[aria-label="Long lines of code"] button', "Wrap");
  await page.waitFor(`${wraps} === "true,false"`, { what: "Wrap to be chosen" });
  await sleep(200);
  check("Wrap turns it on again", (await wrapSetting()) === true, String(await wrapSetting()));
  await page.run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));`);
  await page.waitFor(`!document.querySelector('[aria-label="Long lines of code"]')`, { what: "the reading settings to close" });

  // ── Recent files ────────────────────────────────────────────────────────
  // What Welcome lists, over the bridge: the files typed in, newest first.
  const recent = await page.run(
    `return (await window.__TAURI_INTERNALS__.invoke("recent_files")).map((f) => f.relPath);`,
  );
  check(
    "files you edited are recent, newest first",
    recent[0] === "notes.md" && recent.includes("README.md"),
    JSON.stringify(recent),
  );

  // ── Move to Trash ───────────────────────────────────────────────────────
  // As the sidebar's menu does: the window gets the file's id.
  await page.run(`
    const files = (await window.__TAURI_INTERNALS__.invoke("current_project")).files;
    const id = files.find((f) => f.relPath === "notes.md").id;
    await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "tree:trash", payload: id });
  `);
  await page.waitFor(
    `![...document.querySelectorAll("nav .tree .row.file .label")].some((l) => l.textContent.trim() === "notes.md")`,
    { what: "notes.md to leave the list" },
  );
  check(
    "a file moved to the Trash leaves the project and the list",
    !existsSync(join(project, "notes.md")) && (await title()) !== "notes.md",
  );
  check(
    "no other file opens in its place, and the sidebar stays to choose one from",
    (await text(".placeholder p"))?.startsWith("Choose a file") &&
      !(await page.evaluate(`document.querySelector(".slot.left").classList.contains("closed")`)),
    await text(".placeholder"),
  );
  check(
    "it is in the Trash, where it can be put back from",
    existsSync(join(process.env.XDG_DATA_HOME ?? "", "Trash", "files", "notes.md")),
  );

  // ── Remove from Recents ─────────────────────────────────────────────────
  const fileListed = await page.run(`
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const recent = await invoke("recent_files");
    await invoke("remove_recent_file", { path: recent[0].path });
    return (await invoke("recent_files")).some((f) => f.path === recent[0].path);
  `);
  check("a file removed from Recent files leaves them", fileListed === false);
  const stillListed = await page.run(`
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const id = (await invoke("current_project")).id;
    await invoke("remove_recent_project", { id });
    return [(await invoke("recent_projects")).some((p) => p.id === id), (await invoke("recent_files")).length];
  `);
  check(
    "a project removed from Recents leaves them, and so do its files",
    !stillListed[0] && stillListed[1] === 0,
    JSON.stringify(stillListed),
  );

} catch (error) {
  check("completed without error", false, error.message);
}

page.close();
writeFileSync(process.env.E2E_REPORT ?? "/dev/null", JSON.stringify(checks, null, 2));
process.exit(checks.every((c) => c.ok) ? 0 : 1);

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beginTurn, configureSession, createSession, endTurn } from "./session.mjs";

export async function seedDeliveries(host, project) {
  const generator = fileURLToPath(new URL("./delivery-documents.py", import.meta.url));
  const fixtures = [];
  for (const name of ["April", "May"]) {
    const session = await createSession(host, project, name);
    await configureSession(host, session, "agent", "auto");
    const originals = {};
    for (const turn of [1, 2]) {
      const label = name + turn;
      const turnId = await beginTurn(host, session.id);
      await host.call("session.appendMessage", {
        sessionId: session.id, turnId,
        message: { id: label, role: "user", content: label, createdAt: new Date().toISOString() },
      });
      execFileSync("python3", [generator, label], { cwd: project });
      for (const ext of ["docx", "xlsx", "pdf"]) {
        const path = "report." + ext;
        if (turn === 1) originals[path] = await readFile(join(project, path));
        const result = await host.call("tools.execute", { sessionId: session.id, turnId,
          toolCallId: label + ext, mode: "agent", toolName: "Read", args: { path, present: true } });
        assert.equal(result.ok, true);
      }
      await endTurn(host, turnId);
    }
    fixtures.push({ id: session.id, name, originals });
  }
  return fixtures;
}

// Only the OS responses are simulated. Main, plugin IPC, Host and disk are real.
export async function checkDeliveries(application, shell, fixture, scratch) {
  const { id, name, originals } = fixture;
  await application.evaluate(({ dialog }, { scratch, name }) => {
    const path = process.getBuiltinModule("node:path");
    globalThis.deliveryPrompts = [];
    dialog.showMessageBox = async (...args) => {
      const { message, detail, defaultId } = args.at(-1);
      globalThis.deliveryPrompts.push({ message, detail, defaultId });
      return { response: message.startsWith("pi.file-manager") ? 1 : 0 };
    };
    dialog.showSaveDialog = async options => ({
      canceled: false, filePath: path.join(scratch, name + "-" + path.basename(options.defaultPath)),
    });
  }, { scratch, name });
  const row = shell.locator(`[data-sidebar-session-row="${id}"]`);
  await row.getByRole("button", { name, exact: true }).first().click();
  await row.locator('[aria-current="page"]').first().waitFor();
  await row.first().hover();
  await row.locator('[data-action="session-menu"]').first().press("Enter");
  await shell.locator('[data-action="session-file-history"]').click();
  await shell.evaluate(async sessionId => {
    const { invoke, channels } = window.piDesktop;
    const view = { pluginId: "pi.file-manager", viewId: "manager", sessionId };
    for (const [channel, input] of [
      [channels.invoke.pluginViewOpen, view],
      [channels.invoke.pluginViewSetBounds, { x: 260, y: 90, width: 900, height: 650 }],
      [channels.invoke.pluginViewSetVisible, { ...view, visible: true }],
    ]) {
      const result = await invoke(channel, input);
      if (!result.ok) throw new Error(result.error.message);
    }
  }, id);
  const page = application.windows().find(w => w.url().includes("pi.file-manager")) ??
    await application.waitForEvent("window", { predicate: w => w.url().includes("pi.file-manager"), timeout: 15000 });
  page.setDefaultTimeout(10000);
  try {
    await page.getByRole("tab", { name: /^(Session artifacts|会话产物)$/ }).click();
    for (const [file, bytes] of Object.entries(originals)) {
      await page.locator(".art-tree-file").filter({ hasText: file }).click();
      await page.getByRole("combobox", { name: /^(Saved versions|留存版本)$/ }).selectOption({ index: 1 });
      const stage = page.locator(".art-preview-stage");
      if (file.endsWith(".pdf")) await stage.locator(".pdf-document .page canvas").first().waitFor();
      else await stage.getByText(name + "1", { exact: true }).first().waitFor();
      await page.getByRole("button", { name: /^(Save as…|另存为…)$/ }).click();
      await page.getByText(/Copy saved\.|已保存副本。/).waitFor();
      assert.deepEqual(await readFile(join(scratch, name + "-" + file)), bytes);
    }
    const prompts = await application.evaluate(() => globalThis.deliveryPrompts);
    assert.equal(prompts.length, 3, JSON.stringify(prompts));
    assert.match(prompts[0].detail, /Saved versions: 6|已保存 6 个版本/);
    assert.match(prompts[1].message, /List files|列出当前会话产物/);
    assert.match(prompts[2].message, /Read saved file versions|读取当前会话产物的历史内容/);
    assert.ok(prompts.every(p => p.defaultId === 0));
  } catch (error) {
    console.error("DELIVERY_VIEW", (await page.locator("body").innerText()).slice(-900));
    console.error("DELIVERY_DIALOGS", await application.evaluate(() => globalThis.deliveryPrompts));
    throw error;
  }
}

import { Editor } from "./editor";
import { GameView } from "./game";
import { ModsView } from "./mods";
import { runSmoke } from "./smoke";
import { initThemePicker } from "./theme";
import { initUpdates } from "./updates";
import { $, toast } from "./ui";

initThemePicker();
initUpdates();
const editor = new Editor();
const mods = new ModsView();
const game = new GameView();

for (const tab of document.querySelectorAll<HTMLButtonElement>("nav button[data-tab]")) {
  tab.onclick = () => {
    document.querySelectorAll("nav button[data-tab]").forEach((b) => b.classList.toggle("active", b === tab));
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === `tab-${tab.dataset.tab}`));
    if (tab.dataset.tab === "mods") void mods.refreshAll();
    if (tab.dataset.tab === "game") void game.refresh();
  };
}

editor.init();

// Drag and drop: audio, song ZIPs, projects and covers open in the editor; on the Mods tab a ZIP is installed.
const overlay = $("#drop-overlay");
let dragDepth = 0;
const activeTab = () => document.querySelector<HTMLElement>("nav button.active")?.dataset.tab ?? "editor";
window.addEventListener("dragenter", (e) => {
  if (!e.dataTransfer?.types.includes("Files")) return;
  e.preventDefault();
  dragDepth++;
  $("#drop-text").textContent = activeTab() === "mods" ? "Drop a song ZIP to install it" : activeTab() === "game" ? "Switch to the editor or the Mods tab to drop files" : "Drop audio, a song ZIP, a project or a cover image";
  overlay.hidden = false;
});
window.addEventListener("dragover", (e) => e.preventDefault()); // allows dropping; the browser would otherwise open the file
window.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; overlay.hidden = true; } });
window.addEventListener("drop", async (e) => {
  e.preventDefault();
  dragDepth = 0;
  overlay.hidden = true;
  const file = e.dataTransfer?.files[0];
  if (!file) return;
  if ((e.dataTransfer?.files.length ?? 0) > 1) toast("Only the first dropped file is used", "warn");
  const tab = activeTab();
  if (tab === "game") return toast("Drop files on the Beatmap Editor or Mod Manager tab", "warn");
  if (tab === "mods") return void mods.installDropped(file);
  const r = await window.mcs.openDropped(file, "editor");
  if (!r.ok) return toast(r.error, "error");
  await editor.acceptDrop(r.value);
});
mods.onEdit = (id) => {
  document.querySelector<HTMLButtonElement>('nav button[data-tab="editor"]')?.click();
  void editor.openSong(id);
};
game.onMods = () => document.querySelector<HTMLButtonElement>('nav button[data-tab="mods"]')?.click();
mods.init();
game.init();

// Drop-down menus: one at a time; a click elsewhere, a choice or Escape closes them.
const menus = [...document.querySelectorAll<HTMLDetailsElement>("details.menu")];
document.addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  for (const m of menus) if (m.open && (!m.contains(t) || t.closest(".menu-items button"))) m.open = false;
});
window.addEventListener("keydown", (e) => {
  const open = menus.find((m) => m.open);
  if (e.key !== "Escape" || !open) return;
  e.stopImmediatePropagation(); // the editor's own Escape waits for the next press
  open.open = false;
  open.querySelector("summary")?.focus();
}, { capture: true });
window.addEventListener("beforeunload", (e) => {
  if (editor.dirty && !$("body").dataset.smoke) e.returnValue = "";
});

// close prompt → "Save": save, then close (the window is no longer dirty, so nothing blocks it)
window.mcs.onSaveAndClose(async () => {
  if (await editor.save(false)) void window.mcs.closeWindow();
});

void window.mcs.isSmokeTest().then((s) => {
  if (s.enabled) {
    document.body.dataset.smoke = "1";
    void runSmoke(editor, s.fixtures);
  } else {
    editor.startAutosave();
    void editor.offerRecovery();
  }
});

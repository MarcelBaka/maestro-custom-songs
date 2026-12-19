import { Editor } from "./editor";
import { GameView } from "./game";
import { ModsView } from "./mods";
import { runSmoke } from "./smoke";
import { $ } from "./ui";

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
mods.onEdit = (id) => {
  document.querySelector<HTMLButtonElement>('nav button[data-tab="editor"]')?.click();
  void editor.openSong(id);
};
mods.init();
game.init();
window.addEventListener("beforeunload", (e) => {
  if (editor.dirty && !$("body").dataset.smoke) e.returnValue = "";
});

void window.mcs.isSmokeTest().then((s) => {
  if (s.enabled) {
    document.body.dataset.smoke = "1";
    void runSmoke(editor, s.fixtures);
  }
});

import { customEnsemble, GROUP_NAMES, GROUPS, parseEnsemble, playersOf, PRESETS, type EnsembleId, type PerformerGroup, type PresetId } from "../core/ensemble";
import { el } from "./ui";

/** The groups to start from when a player switches from a preset to their own mix. */
function groupsOf(id: EnsembleId): PerformerGroup[] {
  if (id.startsWith("custom:")) return id.slice(7).split("+") as PerformerGroup[];
  const on = new Set<string>(playersOf(id));
  const hint: Record<PerformerGroup, string> = { strings: "viola", woodwinds: "flute", brass: "trumpet", percussion: "timpani", choirLeft: "choirLeft", choirCenter: "choirCenter", choirRight: "choirRight" };
  const found = GROUPS.filter((g) => on.has(hint[g]));
  return found.length ? found : ["strings"];
}

/** Drop-down with the ready-made ensembles, plus one box per group for an own mix. */
export function performerPicker(current: EnsembleId, onPick: (e: EnsembleId) => void): HTMLElement {
  const custom = current.startsWith("custom:");
  const select = el("select", { "aria-label": "Performers", title: custom ? "Your own mix of groups" : PRESETS[current as PresetId].hint });
  for (const [id, p] of Object.entries(PRESETS)) select.append(el("option", { value: id, title: p.hint }, p.name));
  select.append(el("option", { value: "custom" }, "My own mix…"));
  select.value = custom ? "custom" : current;
  select.onchange = () => onPick(select.value === "custom" ? customEnsemble(groupsOf(current)) : (select.value as PresetId));
  const box = el("span", { class: "performers" }, select);
  if (custom) {
    const on = new Set(groupsOf(current));
    for (const g of GROUPS) {
      const cb = el("input", { type: "checkbox" });
      cb.checked = on.has(g);
      cb.disabled = cb.checked && on.size === 1; // someone has to be on the stage
      cb.onchange = () => {
        if (cb.checked) on.add(g); else on.delete(g);
        const e = parseEnsemble(customEnsemble(on));
        if (e) onPick(e);
      };
      box.append(el("label", {}, cb, ` ${GROUP_NAMES[g]}`));
    }
  }
  return box;
}

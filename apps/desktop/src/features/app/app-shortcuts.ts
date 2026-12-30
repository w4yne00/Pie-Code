import {
  KEYBOARD_SHORTCUTS,
  keybindingMatchesEvent,
  resolveKeybinding,
  type KeybindingOverrides,
  type ShortcutPlatform,
} from "@pi-desktop/shared";
import { openChatFind } from "../../components/ChatFind";

const MODIFIER_ONLY_KEYS = new Set([
  "Alt",
  "AltGraph",
  "Control",
  "Meta",
  "Shift",
]);

export function installAppShortcuts(
  platform: ShortcutPlatform,
  keybindings: KeybindingOverrides | undefined,
  dispatch: (event: KeyboardEvent, shortcut: (typeof KEYBOARD_SHORTCUTS)[number] | undefined) => void,
) {
  const onKey = (e: KeyboardEvent) => {
    const modifierOnly = MODIFIER_ONLY_KEYS.has(e.key);
    if (modifierOnly || e.isComposing || e.keyCode === 229) return;
    const shortcut = KEYBOARD_SHORTCUTS.find((candidate) =>
      keybindingMatchesEvent(
        resolveKeybinding(candidate, keybindings, platform),
        e,
        platform,
      ),
    );
    if (
      shortcut &&
      e.repeat &&
      (shortcut.id === "navigateBack" ||
        shortcut.id === "navigateForward" ||
        shortcut.id === "voiceToggle" ||
        shortcut.id === "voiceCancel")
    ) {
      return;
    }
    if (shortcut?.id === "findInChat") return openChatFind(e);
    dispatch(e, shortcut);
  };
  window.addEventListener("keydown", onKey);
  return () => window.removeEventListener("keydown", onKey);
}

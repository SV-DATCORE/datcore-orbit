// « Uninstall » for the app search results (Start menu and Search widget). The confirmation is a one-item
// submenu naming the app: nothing runs on the first click. The backend then runs the app's own uninstaller,
// removes a Store app, or opens Windows' installed-apps page when it finds no uninstaller.

import { Trash2 } from "lucide-react";
import type { MenuItem } from "../components/ContextMenu";
import { t } from "../i18n";
import { errorMessage, ipc } from "./ipc";

export function uninstallItem(path: string, name: string, onError: (message: string) => void, onDone?: () => void): MenuItem {
  const run = () =>
    void ipc.uninstallApp(path, name).then(
      () => onDone?.(),
      (e) => onError(`${t("apps.uninstallFailed", { name })}: ${errorMessage(e)}`),
    );
  return {
    id: "uninstall",
    label: t("apps.uninstall"),
    icon: Trash2,
    danger: true,
    separatorBefore: true,
    // Internet shortcuts have no uninstaller.
    disabled: /\.url$/i.test(path),
    submenu: [{ id: "uninstall-confirm", label: t("apps.uninstallConfirm", { name }), icon: Trash2, danger: true, onSelect: run }],
  };
}

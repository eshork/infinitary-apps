/// <reference types="vite/client" />
/// <reference types="electron-vite/node" />
import { onLanguageChange } from "@shared/i18n/current";
import * as m from "@shared/i18n/messages.generated";
import { app, Menu, type NativeImage, nativeImage, Tray } from "electron";
import trayIconPath from "./assets/trayIcon.png?asset";

/**
 * Closing the window keeps Firstmate working on a desktop with no Dock
 * (design skill readme, "Linux desktop conventions"): the app's icon stays
 * in the desktop's top bar while Firstmate runs, and pressing it opens the
 * window again. A Mac shows the same icon in its menu bar only while Show in
 * menu bar is on (docs/architecture.md, decision D-17). Its menu holds Open
 * Infinitary and Quit Infinitary, worded in the app's language and again
 * when it changes.
 * The mark is the app icon's, rendered by scripts/render-tray-icon.mjs.
 *
 * Build-time only, like ./frames/fontFiles.ts: `?asset` needs
 * electron-vite's plugin, so nothing unit-tested imports this module.
 */

let shown: Tray | null = null;
let stopWording: (() => void) | null = null;

function place(image: NativeImage, open: () => void, pressOpens: boolean): void {
  if (shown) return;
  const tray = new Tray(image);
  tray.setToolTip("Infinitary");
  const worded = () =>
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: m.trayOpen(), click: open },
        { type: "separator" },
        { label: m.trayQuit(), click: () => app.quit() },
      ]),
    );
  worded();
  stopWording = onLanguageChange(worded);
  if (pressOpens) tray.on("click", open);
  shown = tray;
}

export function showTrayIcon(open: () => void): void {
  place(nativeImage.createFromPath(trayIconPath), open, true);
}

/** A menu bar icon's side in points: the system's own status icons are 16 to 18 within its 22-point bar. */
const MENU_BAR_ICON_POINTS = 18;

/**
 * The mark as a template image, which macOS draws in the menu bar's own
 * colour for a light or dark menu bar and a selected icon, reading only the
 * PNG's alpha. Each scale is the 64px mark downsampled, so a Retina menu bar
 * gets its own sharp copy rather than an enlarged 1x one.
 */
function menuBarImage(): NativeImage {
  const mark = nativeImage.createFromPath(trayIconPath);
  const image = nativeImage.createEmpty();
  for (const scaleFactor of [1, 2]) {
    const side = MENU_BAR_ICON_POINTS * scaleFactor;
    image.addRepresentation({
      scaleFactor,
      buffer: mark.resize({ width: side, height: side, quality: "best" }).toPNG(),
    });
  }
  image.setTemplateImage(true);
  return image;
}

let menuBarWanted = false;
let menuBarOpens: (() => void) | null = null;

/**
 * A Mac's menu bar icon follows Show in menu bar; it waits for the window's
 * opener (`opensFromMenuBar`), since the setting is applied before the
 * window exists. A press shows the menu, as a Mac's menu bar icons do.
 */
function followMenuBar(): void {
  const open = menuBarOpens;
  if (menuBarWanted && open) {
    // With Show in dock off the app is an accessory one, which macOS leaves behind the app in
    // front unless it asks to be active; the menu bar is the person's own click, so it asks.
    place(
      menuBarImage(),
      () => {
        open();
        app.focus({ steal: true });
      },
      false,
    );
    return;
  }
  stopWording?.();
  stopWording = null;
  shown?.destroy();
  shown = null;
}

export function showInMenuBar(visible: boolean): void {
  menuBarWanted = visible;
  followMenuBar();
}

export function opensFromMenuBar(open: () => void): void {
  menuBarOpens = open;
  followMenuBar();
}

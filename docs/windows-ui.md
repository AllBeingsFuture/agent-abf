# Windows desktop adaptation

## Window and interaction

Windows uses a 40 DIP draggable title bar with native minimize, maximize and close buttons. The application menu opens from the title bar button or a single press and release of Alt. A shortcut such as Alt+X cancels the pending menu. The title bar follows the selected theme. Full-screen image dialogs, including portals outside the app root, leave room for the native controls.

The preferred window is 1180 × 780 DIP. The initial and minimum sizes are capped to the primary work area, allowing 16 DIP for the frame and fractional scaling. The usual minimum is 1030 × 650 DIP. Short windows use more compact settings navigation. The Windows layout in `src/desktop.css` keeps the macOS window inset separate.

- The Windows task form shows the active automatic delegation as a summary. Expand **助手分工** to change the lead or executor. Permissions and warnings stay visible.
- Empty GitHub and automation views offer a project action. Notification, model and compression settings only show dependent controls when applicable. Some of these changes use shared renderer components on all platforms.
- The Windows chat hides empty usage counters. A running task which accepts a follow-up offers a Send button alongside Stop when a draft is present. A pending structured question keeps the draft until answered.
- Save uses Ctrl+S on Windows or Command+S on macOS. Extra modifiers and composition events do not overwrite the file. Windows reveals files in Explorer. If an image or video cannot be previewed, opening the default app requires an explicit action.
- Relative file and skill identifiers use `/` on every platform. On Windows, local Vite and Next previews run the supported JavaScript entry using the Node runtime without invoking shell shims. Cleanup targets the running child tree.

## Installer and brand icon

Run `npm run icon:win` after changing `public/abf.png`. The ICO contains 16, 24, 32, 48, 64, 128 and 256 px images. The executable, installer, uninstaller and installer header use this artwork. The runtime AppUserModelID matches the package appId.

Explorer may reuse a cached EXE icon even if Properties shows the latest artwork. Packaging places `abf-<hash>.ico` under `resources`. `customInstall` updates only the icon location of existing desktop and Start menu links targeting the installed executable, and sends a Shell change notification for each updated link. It respects desktop opt-out and skips unrelated targets. It never clears the global icon cache or restarts Explorer.

For a same-directory manual reinstall without `--updated`, electron-builder would otherwise replace shortcuts **before** this hook. In the pinned 26.18.0 templates, `customHeader` runs after the assisted directory page is defined but before `installUtil.nsh` is included. Undefining `allowToChangeInstallationDirectory` at this point retains the page and enables builder's normal shortcut preservation checks (old installer supports `KeepShortcuts` and the selected directory contains the app). Recheck this order and run the upgrade fixture whenever the builder version changes.

## Reproducing the checks

From a Windows checkout with dependencies installed, run:

```powershell
npm run test:windows
$env:ABF_WINDOWS_SCALE = '1.25'
node scripts/windows-smoke.mjs
$env:ABF_WINDOWS_SCALE = '1.5'
node scripts/windows-smoke.mjs
Remove-Item Env:ABF_WINDOWS_SCALE
node scripts/smoke.mjs
node scripts/workbench-smoke.mjs
node scripts/drop-smoke.mjs
node scripts/integrations-smoke.mjs
node --test tests/devserver.test.mjs tests/notifications.test.mjs tests/replyLinks.test.mjs
npm run package:win
npm run test:windows-upgrade
```

Set `ABF_MAKENSIS` to the absolute path of the cached electron-builder `makensis.exe`, then run `npm run test:windows-shortcuts` for the standalone NSIS hook check (including Unicode, spaces and repeated updates).

`test:windows-upgrade` builds and runs two NSIS installers with a minimal payload and the old uninstaller. A private template copy redirects installer settings to INI files and Shell folders to a temporary tree. The test runs `/S /currentuser` without `--updated`, verifies removal of the old payload, and checks the icon, target, arguments, working directory, description, AppUserModelID, deleted links, same-name unrelated links and `--no-desktop-shortcut`.

The desktop checks use isolated profiles and offline agents. Keyboard events are sent through Playwright; menu opening is observed in Electron. Mouse coordinates, control bounds, an actual downloaded PNG and viewer state are checked. Scaling uses Electron device scale factors and a simulated 1366 × 728 work area, not a change to the OS display configuration. Notification routing and system media actions are mocked.

A packaged x64 build was also extracted on Windows 10 (19045), matched to the build outputs and launched in an isolated profile. This does not exercise a real user's installation, physical input, live providers or macOS. Explorer's final rendering on an upgraded desktop still requires a visual check.

# Windows desktop adaptation

The Windows renderer follows the existing macOS layout with a separate title bar, quieter surfaces, platform fonts and more space for content. Platform styles live in `src/desktop.css`; macOS keeps its existing window inset and renderer layout. No new motion is included.

## Window and platform behavior

- Windows starts at 1180 × 780, with a minimum of 1030 × 650.
- A 40px draggable title bar uses Electron's native Window Controls Overlay. Native minimize, maximize/restore and close controls remain available. Their colors follow the selected light/dark theme.
- The menu bar starts hidden on Windows and remains available with Alt.
- Settings categories fit the minimum window height; content scrolls within its own pane.
- File editing uses Ctrl+S on Windows and Command+S on macOS. Windows labels refer to File Explorer, and the notification settings action opens `ms-settings:notifications`.

## Brand icon

`assets/abf.ico` is generated from the existing `public/abf.png`, with 16, 24, 32, 48, 64, 128 and 256px images. Windows packaging explicitly assigns it to the app executable, installer, uninstaller and installer header. The runtime AppUserModelID matches the package appId.

Regenerate after changing the brand PNG:

```sh
npm run icon:win
```

## Validation

Run on Windows after installing dependencies:

```sh
npm run test:windows
node scripts/smoke.mjs
node --test tests/notifications.test.mjs
npm run package:win
```

The Windows smoke test uses an isolated offline profile and fake agents. It checks native overlay geometry, theme synchronization, notification settings routing, preference persistence, minimum/large window sizes, maximize/restore, keyboard settings navigation, a real Ctrl+S write preserving CRLF, and the ICO artwork. System settings and notification delivery are mocked.

The shared desktop test fixture now includes the production `diff` dependency. Without it, temporary Electron test apps fail during module loading. The shared smoke test also accounts for escaped Windows paths in draft references.

Validated on Windows 10 Pro 19045 at 100% scaling. The source build, Windows smoke test, shared UI smoke test and notification preference unit tests passed. The NSIS installer was extracted inside the workspace; packaged backend/frontend files were compared to the build outputs and the extracted executable was launched with a separate profile. The executable and installer icon resources were compared with all seven ICO images.

The complete upstream backend suite has existing Windows failures and was not established as passing. No macOS runtime test, additional display scaling, live provider request or system installation was performed. Installed shortcuts remain a manual acceptance check. Native overlay visibility and size were checked through the browser API; OS-level screenshot capture timed out on this machine.

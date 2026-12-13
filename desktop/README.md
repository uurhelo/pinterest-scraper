# Pin Harbor for Windows x64

Double-click **Pin Harbor 2.0.0.exe**. The unsigned portable build extracts Electron and Chromium at launch, so allow time for the first window to appear. The default save folder is Downloads. Use Change to choose another location.

1. Click Sign in to Pinterest. Sign in directly in Chromium if required and return to the app. Keep Chromium open while scanning. The app remembers this separate session under the Windows app data folder.
2. Paste a pinterest.com profile or board link, or several links separated by commas. Click Scan boards. Direct board links are listed immediately. Profile scans scroll the boards page.
3. Select boards, then click Download selected. Sections are included automatically. Only download media you have permission to save.
4. Pause stops scheduling new transfers after current requests finish. Stop cancels the run. Download the selection again to resume. The last scanned board list and output directory persist between launches.
5. Open folder shows the output. Files use username/board/section/pin_ID.ext with the section omitted for loose pins. Progress and estimated time cover pins discovered so far and can change as boards are scanned.

## Existing collections

The first run on each board decodes existing pin images and reads legacy metadata into .pinharbor.sqlite. This can take time. Subsequent runs check file size and modification time before decoding changed images. Existing JSON files stay untouched. The app trusts verified files over old done lists. It fetches missing pins still visible on the board. Damaged images replaced at the same path get a .bak suffix. Do not run the old scripts concurrently.

Identical files use hard links where supported and copies elsewhere. Deleting one link keeps the others. Editing a linked image in place affects all links, so make an independent copy before editing. Each output root has a separate index. Keep the browser profile, downloads and database private.

## Scope and troubleshooting

Image downloads only. Boards are rescanned on each run. Pinterest may change feed responses, redirect to login or return incomplete boards. Check Activity for errors. An empty or incomplete result can be retried after checking access in Chromium. Support covers standard pinterest.com links, not pin.it redirects. Each image is limited to 64 MB and 80 million pixels. Large animated images can exceed this limit.

## Development

Use Node 26 on Windows x64. From the desktop source directory in PowerShell run

```powershell
npm.cmd ci
node node_modules/electron/install.js
$env:PLAYWRIGHT_BROWSERS_PATH = "$PWD\browsers"
node node_modules/playwright/cli.js install chromium --no-shell
npm.cmd test
npm.cmd start
npm.cmd run dist
```

The portable executable is created under dist. Run it with --self-test to exercise an offline profile, download and repeat scan in a temporary user directory. Close normal instances first. The tests do not verify Pinterest's live endpoints.

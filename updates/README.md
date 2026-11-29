# Updates

Everything the desktop app needs to update itself: the release manifest, the notes it
shows, and the steps that produce both. The app checks once at launch, then every six
hours; a check never downloads on its own.

## What ships where

| file | written by | read by |
| --- | --- | --- |
| `dist/desktop/Vipercode-Setup-<version>.exe` | `bun run pack` | the user |
| `dist/desktop/latest.yml` | `bun run pack` | electron-updater |
| `dist/desktop/SHA256SUMS.txt` | `bun run pack` | anyone checking by hand |
| `updates/update.json` | `bun run release:manifest` | this document, release pages, scripts |
| `updates/notes/<version>.md` | you, before the manifest | `update.json`, the update dialog |

`latest.yml` is the only file the updater reads. `update.json` is the human and CI
record: same bytes, both hashes, the notes, and the URL each file is published under.

## Cut a release

1. Bump the version in `package.json` and `packages/desktop/package.json`. They must match.
2. Write `updates/notes/<version>.md`. Three to eight lines: what changed, what to
   expect after restart. This text appears in the app's update dialog.
3. Point the build at the repository that will host the release:

   ```powershell
   $env:OPENCODE_CHANNEL = "dev"          # dev | beta | prod
   $env:VIPERCODE_UPDATE_REPO = "nogiezxc/vipercode"
   cd packages/desktop
   bun run build
   bun run pack
   $env:OPENCODE_DESKTOP_APP = "D:\VIPERCODE-STABLE\dist\desktop\app"
   bun run pack                            # second pass: NSIS installer around the packed app
   ```

4. Write the manifest:

   ```powershell
   bun run release:manifest --repo nogiezxc/vipercode
   ```

5. Publish the three files to a GitHub release tagged `v<version>`:

   ```powershell
   gh release create "v2.2.16" `
     "dist/desktop/Vipercode-Setup-2.2.16.exe" `
     "dist/desktop/Vipercode-Setup-2.2.16.exe.blockmap" `
     "dist/desktop/latest.yml" `
     --repo nogiezxc/vipercode `
     --title "Vipercode 2.2.16" `
     --notes-file "updates/notes/2.2.16.md"
   ```

The release must be tagged `v<version>` and carry `latest.yml` beside the installer.
electron-updater builds its URL as `.../releases/latest/download/latest.yml`, so
`latest` must also be the newest non-prerelease release.

## Public or private

- **Public repository.** Nothing else to do. `pack.ts` writes a generic provider feed
  pointing at `https://github.com/<repo>/releases/latest/download`.
- **Private repository.** A private release page cannot be fetched anonymously. Set a
  read-only token before packing so the feed switches providers:

  ```powershell
  $env:VIPERCODE_UPDATE_TOKEN = "<fine-grained token, Contents: read>"
  ```

  `pack.ts` then writes `provider: github`, `owner`, `repo`, `private: true` and the
  token into `resources/app-update.yml`. The token ships inside the installed app, so
  scope it to this one repository and rotate it with the release if it leaks.

Without `VIPERCODE_UPDATE_REPO` the build writes no feed and the updater reports
`unsupported`: a checkout that never configured a release page never polls one.

## Verifying an installer

```powershell
Get-FileHash .\Vipercode-Setup-2.2.16.exe -Algorithm SHA256
Get-FileHash .\Vipercode-Setup-2.2.16.exe -Algorithm SHA512
```

Compare against `update.json`: `installer.sha256` is lowercase hex, `installer.sha512`
is base64 because that is the form `latest.yml` uses. The update dialog shows the
SHA-256 the app read from the downloaded file, not the value from the feed.

## update.json

```json
{
  "schema": 1,
  "app": "Vipercode",
  "channel": "latest",
  "version": "2.2.16",
  "tag": "v2.2.16",
  "publishedAt": "2026-01-01T00:00:00.000Z",
  "repo": "nogiezxc/vipercode",
  "platform": "win32-x64",
  "notes": "...",
  "installer": { "name": "...", "size": 0, "sha256": "...", "sha512": "...", "url": "..." },
  "blockmap": { "name": "...", "size": 0, "sha256": "...", "sha512": "...", "url": "..." },
  "feed": { "file": "latest.yml", "sha512": "...", "url": "..." },
  "verify": { "sha256": "...", "sha512": "..." }
}
```

`schema` is bumped only when a key is removed or changes meaning. Adding keys is safe:
older manifests stay readable.

## What the app does

- First check five seconds after launch, then every four hours in the main process and
  every six hours from the window's own timer if it stays open.
- `available`: the caption button shows the version and the dialog offers Download.
- `downloading`: progress arrives as whole snapshots; the dialog shows the percentage.
- `ready`: the SHA-256 of the downloaded file is read from disk and shown; the action
  becomes Restart and install.
- `error`: the message is shown verbatim and the button retries the check.
- `unsupported`: no feed was built. The control stays hidden.

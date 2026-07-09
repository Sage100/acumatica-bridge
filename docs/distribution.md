# Distribution

## Pilot versus managed rollout

The release workflow produces checksum-verified standalone binaries. A company pilot can install them through the repository scripts, but a broad warning-free rollout requires platform signing owned by the company.

### macOS

- Build arm64 and Intel artifacts on their native GitHub-hosted runners using the exact Node version used to create the SEA blob.
- The hardened runtime requires `com.apple.security.cs.allow-jit` for the embedded V8 runtime.
- Production artifacts should be signed with a Developer ID Application certificate, timestamped, notarized, stapled, and smoke-tested after signing.
- Ad-hoc signing is only for development/pilot validation.

### Windows

- Build and smoke-test on a native Windows x64 runner.
- Authenticode-sign with company PKI or a managed signing service before broad rollout.
- Test SmartScreen, browser launch, callback behavior, installation PATH, update, and uninstall on a clean managed workstation.

## Release contents

- `acu-macos-arm64`
- `acu-macos-x64`
- `acu-linux-x64`
- `acu-windows-x64.exe`
- `checksums.txt`
- source archives, license, notice, changelog, and GitHub provenance attestation

## Update and uninstall

Rerun the installer to replace `acu` with the latest verified release.

macOS/Linux uninstall:

```sh
rm ~/.local/bin/acu
```

Windows uninstall:

```powershell
Remove-Item "$env:LOCALAPPDATA\Programs\Acumatica Bridge\acu.exe"
```

Profiles and exports are intentionally not deleted during uninstall. Remove the platform application-data directory separately only after confirming retention requirements.

## npm

The npm package is a developer channel, not the primary coworker installer. Reserve and publish the package name with trusted/OIDC publishing and provenance before documenting `npm install --global acumatica-bridge` as a supported public command.

#!/bin/sh
set -eu

REPOSITORY="Sage100/acumatica-bridge"
VERSION="${ACU_VERSION:-latest}"
if [ "${VERSION}" = "latest" ]; then
  BASE_URL="https://github.com/${REPOSITORY}/releases/latest/download"
else
  BASE_URL="https://github.com/${REPOSITORY}/releases/download/${VERSION}"
fi
INSTALL_DIR="${ACU_INSTALL_DIR:-${HOME}/.local/bin}"

os=$(uname -s)
arch=$(uname -m)
case "${os}:${arch}" in
  Darwin:arm64) asset="acu-macos-arm64" ;;
  Darwin:x86_64) asset="acu-macos-x64" ;;
  Linux:x86_64) asset="acu-linux-x64" ;;
  *)
    echo "Unsupported platform: ${os} ${arch}" >&2
    exit 1
    ;;
esac

command -v curl >/dev/null 2>&1 || { echo "curl is required." >&2; exit 1; }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT HUP INT TERM

echo "Downloading ${asset}..."
curl -fsSL "${BASE_URL}/${asset}" -o "${tmp}/${asset}"
curl -fsSL "${BASE_URL}/checksums.txt" -o "${tmp}/checksums.txt"

expected=$(awk -v name="${asset}" '$2 == name { print $1 }' "${tmp}/checksums.txt")
[ -n "${expected}" ] || { echo "No checksum found for ${asset}." >&2; exit 1; }
if command -v shasum >/dev/null 2>&1; then
  actual=$(shasum -a 256 "${tmp}/${asset}" | awk '{ print $1 }')
elif command -v sha256sum >/dev/null 2>&1; then
  actual=$(sha256sum "${tmp}/${asset}" | awk '{ print $1 }')
else
  echo "A SHA-256 utility is required." >&2
  exit 1
fi
[ "${actual}" = "${expected}" ] || { echo "Checksum verification failed." >&2; exit 1; }

if [ "${os}" = "Darwin" ]; then
  signature=$(codesign -d --verbose=4 "${tmp}/${asset}" 2>&1 || true)
  case "${signature}" in
    *"Authority=Developer ID Application:"*) ;;
    *)
      if [ "${ACU_ALLOW_UNSIGNED:-0}" != "1" ]; then
        echo "This pilot binary is not Developer ID signed. Set ACU_ALLOW_UNSIGNED=1 only after company approval." >&2
        exit 1
      fi
      echo "WARNING: installing an ad-hoc-signed pilot binary." >&2
      ;;
  esac
fi

mkdir -p "${INSTALL_DIR}"
install -m 0755 "${tmp}/${asset}" "${INSTALL_DIR}/acu"
"${INSTALL_DIR}/acu" --version

echo "Installed acu to ${INSTALL_DIR}/acu"
case ":${PATH}:" in
  *":${INSTALL_DIR}:"*) ;;
  *) echo "Add ${INSTALL_DIR} to PATH before using acu." ;;
esac

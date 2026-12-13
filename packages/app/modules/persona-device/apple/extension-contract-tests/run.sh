#!/usr/bin/env bash
set -euo pipefail
apple="$(cd "$(dirname "$0")/.." && pwd)"
scratch="$(mktemp -d /private/tmp/persona-extension-contracts.XXXXXX)"
trap 'rm -rf "$scratch"' EXIT
swiftc -target "$(uname -m)-apple-macosx14.0" -parse-as-library \
  "$apple"/Sources/PersonaDeviceCore/*.swift \
  "$apple"/extension-contract-tests/main.swift -o "$scratch/contracts"
"$scratch/contracts"

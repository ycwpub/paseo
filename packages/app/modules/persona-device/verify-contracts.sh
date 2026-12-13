#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")" && pwd)"
output="$root/.build/contracts"
mkdir -p "$output"
node --test "$root/native-contracts.test.mjs"
swiftc "$root/apple/Sources/PersonaDeviceCore/Support.swift" \
  "$root/apple/Sources/PersonaDeviceCore/ExecutionContext.swift" \
  "$root/apple/contract-tests/main.swift" -o "$output/swift-contracts"
"$output/swift-contracts"
sources=("$root/android/src/main/java/sh/paseo/persona/NativeFailure.kt"
  "$root/android/src/main/java/sh/paseo/persona/ExecutionContext.kt"
  "$root/android/src/main/java/sh/paseo/persona/ContactCommitResult.kt"
  "$root/android/src/main/java/sh/paseo/persona/SafetyGatePolicy.kt"
  "$root/android/contract-tests/NativeContracts.kt")
if command -v kotlinc >/dev/null 2>&1; then
  kotlinc "${sources[@]}" -include-runtime -d "$output/kotlin-contracts.jar"
  "${JAVA_HOME:+$JAVA_HOME/bin/}java" -jar "$output/kotlin-contracts.jar"
else
  lib="${KOTLIN_COMPILER_LIB:-}"
  if [[ -z "$lib" ]]; then
    for compiler in "$HOME"/.gradle/wrapper/dists/gradle-*/*/gradle-*/lib/kotlin-compiler-embeddable-*.jar; do
      if [[ -f "$compiler" ]]; then lib="$(dirname "$compiler")"; break; fi
    done
  fi
  if [[ -z "$lib" ]]; then printf '%s\n' 'No cached Kotlin compiler; no download attempted.' >&2; exit 1; fi
  stdlib=("$lib"/kotlin-stdlib-*.jar)
  "${JAVA_HOME:+$JAVA_HOME/bin/}java" -cp "$lib/*" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler \
    -no-stdlib -no-reflect -classpath "${stdlib[0]}" -d "$output/kotlin-contracts.jar" "${sources[@]}"
  "${JAVA_HOME:+$JAVA_HOME/bin/}java" -cp "$output/kotlin-contracts.jar:${stdlib[0]}" sh.paseo.persona.NativeContractsKt
fi

# PrintKit Desktop 5.3

From the project directory with PRINTKIT_API and PRINTKIT_PUBLIC set for the
license service, run `node src-tauri/release.mjs`. The release script builds
the web assets and native executable, signs the executable, verifies it and
writes a SHA-256 sidecar. Only distribute the signed file in release/. A raw
Cargo release build is unsigned and exits with 53. Debug builds remain usable.

Set PRINTKIT_RELEASE_PEM_PATH to a private Ed25519 PEM outside the repository
for a persistent signing identity. Otherwise each local build uses a new key
held only in memory. Only the public key is compiled into the executable.
The app verifies a 64-byte Ed25519 signature over the preceding file bytes.
This detects changes but does not establish Windows publisher trust. Replacing
the executable and its embedded verifier together is outside this check.
Do not modify the signed executable after this step.

Run the EXE with --verify-release for signature verification or
--test-native-bridge for an isolated fixed frame in WebView and Worker.
Run `node tests/checkDesktopRelease.mjs` for both checks and a modified copy test.
Exit 0 indicates success. Errors 54, 55 and 56 indicate main, worker and timeout.

The licensed WebView and compute worker post little-endian binary frames
to the local Tauri asset handler. No compute server is started. Rust handles
mask creation, board search, toolpath solving, curve subdivision and boundary
distances. JS retains sheet orchestration, exact placement checks, path
reconstruction and Clipper2 operations. Web deployments retain JS. Wasm
remains a test reference only. The Node harness uses pipes instead of WebView
and therefore cannot benchmark the Windows bridge.

## Compare 8 sets of 20

Use Node 26 and set PRINTKIT_20_PNG to the original 76a94615 PNG if needed.
On PowerShell run

```powershell
rustc --edition 2021 -O tests/nativeHarness.rs -o src-tauri/target/nativeHarness.exe
node --import ./tests/limitEightSets.mjs --import ./tests/useNativeCompute.mjs --test --test-name-pattern ACCEPTANCE-20TEM tests/stripDpCompleteSetsV1.test.mjs
node src-tauri/build-compute.mjs
node --import ./tests/limitEightSets.mjs --test --test-name-pattern ACCEPTANCE-20TEM tests/stripDpCompleteSetsV1.test.mjs
node --import ./tests/limitEightSets.mjs --import ./tests/useRustCompute.mjs --test --test-name-pattern ACCEPTANCE-20TEM tests/stripDpCompleteSetsV1.test.mjs
```

Compare BENCH digests and median milliseconds after one warmup and five runs.
The standalone nest benchmark uses local cut polygons and a 2 mm outset.
The acceptance pipeline uses the explicit bleed contours. Both engines include
the explicit bleed padding fix. The test loader caps strip search at eight sets.
Set PRINTKIT_NEST_EXPORT=1 to prefer nesting on a tie and
PRINTKIT_STRIP_ARTIFACT_DIR to an existing folder to save output.

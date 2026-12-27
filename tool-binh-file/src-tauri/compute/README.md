# PrintKit Desktop 5.2

Run from the directory containing src-tauri. Install the Rust target once with
`rustup target add wasm32-unknown-unknown`. The normal desktop build via
`node src-tauri/build-web.mjs` compiles this module and embeds it in both
the main bundle and the compute worker. Rebuild these assets before Cargo.
Each JS realm owns an instance. No network fetch or synchronous Tauri IPC is
required. The browser build uses JS. Wasm is distributed client code.

The exchange buffers are reused. Copy results before the next call or any
allocation that might grow linear memory. Rust handles mask creation, board
search, route optimization, curve subdivision and boundary distances.
JS retains sheet orchestration, exact placement checks, path reconstruction,
Clipper2 offsets and boolean operations.

## Compare 8 sets of 20

Use Node 26 and set PRINTKIT_20_PNG to the original 76a94615 PNG if needed.
On PowerShell run

```powershell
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

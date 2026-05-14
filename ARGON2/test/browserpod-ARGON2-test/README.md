# argon2-wasm-override / browserpod integration test

Boots a real browserpod pod in a browser tab, stages `argon2-wasm-override` into the pod's guest filesystem, runs `node smoke.js` inside the guest, asserts on `OK — argon2-wasm-override ran inside browserpod.`.

This is the integration test that proves the override actually loads and runs inside browserpod's WebAssembly polyfill + guest node runtime — not a unit test of the package itself (see `../smoke.js` for that, which also cross-validates against the native `argon2` binding).

## Run

Prereq: the override has been built (`cd ../.. && npm run build` so `dist/argon2.wasm` exists).

```sh
npm install        # installs browserpod
npm run stage      # copies ARGON2 build artifacts into ./public/argon2/
npm run serve      # serves on http://localhost:8128
```

Open `http://localhost:8128/`, paste a browserpod API key, click **Run smoke test**.

## What the in-pod smoke test covers

- `hash()` produces a PHC `$argon2id$` string with default parameters.
- `verify()` accepts the correct password and rejects a wrong one.
- `raw: true` returns a Buffer of the requested length.
- All three variants — `argon2i`, `argon2d`, `argon2id` — hash and verify.
- `needsRehash()` correctly detects parameter drift.

## What it doesn't cover (and why)

Cross-validation against the **native** `argon2` package can't run inside the pod — the native package loads a `.node` prebuild which is exactly what browserpod can't open. That's the entire reason this wasm override exists. Byte-exact correctness vs. upstream is verified outside the pod by `../smoke.js`, where the native binding loads normally.

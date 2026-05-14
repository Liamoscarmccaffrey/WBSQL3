# browserpod auth demo

A real signup/login flow running entirely inside a browserpod guest, using:

- **argon2-wasm-override** for password hashing
- **WBSQL3** wasm sqlite for the user table
- Persistence to the pod's ext2 filesystem (backed by OPFS / IDB)

This is the realistic test: it proves the two overrides compose correctly to build an actual application that survives a pod restart.

## How it works

```
Browser UI (public/index.html)
    │  stdin commands
    ▼
node /home/user/app/auth.js  ← guest process
    │
    ├─ require('better-sqlite3') + WBSQL3's wasm sqlite (nativeBinding)
    │     └─ SQL file on /home/user/auth.db
    │           └─ pod ext2 overlay
    │                 └─ OPFS  ←  persists across pod boots
    │
    └─ require('argon2-wasm-override')
          └─ Argon2id password hashing
```

The guest process is an interactive auth service that reads commands from stdin:

```
signup alice hunter2     → stores user with argon2id-hashed password
login  alice hunter2     → verifies; prints LOGIN_OK or LOGIN_FAIL
list                     → JSON of all users
```

The browser UI drives that protocol via browserpod's `CustomTerminal`.

## Run

Prereqs:
- WBSQL3 has been built (`cd ../../../WBSQL3 && npm install && npm run build`)
- argon2-wasm-override has been built (`cd ../.. && npm install && npm run build`)

Then:

```sh
npm install        # installs browserpod
npm run stage      # copies both overrides + better-sqlite3 + @phc/format into public/app/
npm run serve      # http://localhost:8129
```

Open the page, paste an API key, click **Boot**. Sign up a user. Sign in.

To test persistence: keep the storage key the same, refresh the browser, **Boot** again — your user is still there. Try logging in with the original password.

To test isolation: rotate the storage key (or click "Reset DB & reboot"), boot — the user table is empty.

## What this validates

- Both overrides load + run inside browserpod's wasm runtime.
- `require()` resolution works for nested modules (`better-sqlite3` → `bindings` → `file-uri-to-path`).
- WBSQL3's `createNodeFsHost` correctly bridges sqlite I/O to the pod's ext2.
- Argon2id hashes round-trip (hash → store as text in sqlite → verify on login).
- Both packages compose without memory or wasm-instance interference.
- The pod's ext2 overlay persists the DB across pod reboots via OPFS.

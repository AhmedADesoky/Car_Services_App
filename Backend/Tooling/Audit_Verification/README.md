# Disposable Station audit batch rehearsal

Run from `Backend/` with the locked dependencies and a local PostgreSQL 16 installation that provides pgvector.

```sh
PHASE1A_PG_BIN=/absolute/path/to/postgresql-16/bin npm run test:phase1a -- --runTestsByPath Tests/Integration/Disposable_Audit_Batch.spec.ts
```

The fixture starts loopback PostgreSQL with a generated TLS certificate and prepares two synthetic stations in the `audit_batch` scenario. It reconstructs each initial event's checkpoint independently in Node, then passes that manifest to the batch process. The process verifies the disposable database name, marker, owner, bootstrap identity and active TLS session. It resolves only the fixture's two station labels and scans them sequentially within bounded read-only transactions.

- The `healthy` profile exits `0` after verifying both stations. One station has a later audit row, so the scan also proves that an older trusted checkpoint remains valid.
- The `failures` profile exits `1` after a mismatched checkpoint, missing checkpoint, unknown station and closed connection. It completes the bounded batch and reports all outcomes.
- A missing or malformed manifest or unexpected command arguments exit `1` with a fixed error code.

Output includes only static labels, counts and failure codes. The fixture compares audit rows before and after both profiles. Only fixture setup creates synthetic records. The reader uses the existing bootstrap identity inside the isolated fixture.

A deployed job still requires the approved pg-boss setup, a least-privileged audit reader, trusted checkpoint custody and private alerts.

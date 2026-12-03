# Local PostgreSQL logical restore rehearsal

The rehearsal dumps the verified, seeded disposable source using PostgreSQL 16 `pg_dump` and restores it with `pg_restore` into a separate empty database in the same disposable cluster. It retains object ownership, privileges, and application data. Standard fixture identities and TLS must validate on both connections. Temporary credentials and the archive stay under the fixture's private directory and are removed during cleanup.

Run from `Backend/` with locked dependencies and installed PostgreSQL 16 binaries that include pgvector for the fixture.

```sh
PHASE1A_PG_BIN=/absolute/path/to/postgresql-16/bin npm run test:phase1a -- --testRegex='Local_Logical_Restore_Fixture[.]ts$' --runTestsByPath Tooling/Recovery/Local_Logical_Restore_Fixture.ts
```

The rehearsal compares migration filenames, checksums, and timestamps. It checks the synthetic plan, station, user, and membership counts, then runs the strict access verifier and exercises the restored Station role's tenant scope and company-data denials.

Before the dump, the rehearsal posts one balanced synthetic journal in each of two stations and locks the month in the first station. After restore it compares the journal and source IDs, account codes, line counts, exact decimal totals, and lock timestamp. The restored month rejects new postings and line edits for the first station while the second station can still post locally. The second station's probe is rolled back. The real Station, Platform, and usage logins remain unable to read the journal or call the closure routine. The output reports the archive size and local restore time.

This is evidence for whole-database logical restore on one synthetic cluster. Managed point-in-time recovery, per-tenant restore, and staging recovery-time and recovery-point objectives require their own exercises.

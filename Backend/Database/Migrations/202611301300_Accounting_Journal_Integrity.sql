CREATE TABLE app.journal_entries (
  id uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  entry_no text NOT NULL CHECK (entry_no <> '' AND entry_no = btrim(entry_no)),
  source_type text NOT NULL CHECK (source_type IN ('order', 'payment', 'correction', 'manual')),
  source_id uuid NOT NULL,
  entry_date date NOT NULL CHECK (isfinite(entry_date)),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'confirmed', 'reversed')),
  confirmed_by uuid,
  period_locked boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  CHECK ((status = 'draft') = (confirmed_by IS NULL)),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, entry_no),
  UNIQUE (tenant_id, source_type, source_id),
  FOREIGN KEY (tenant_id, confirmed_by) REFERENCES app.users (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.users (tenant_id, id)
);

CREATE TABLE app.journal_lines (
  id uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  entry_id uuid NOT NULL,
  account_id uuid NOT NULL,
  debit numeric(12,2) NOT NULL DEFAULT 0,
  credit numeric(12,2) NOT NULL DEFAULT 0,
  branch_id uuid,
  memo text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  CHECK (
    (debit > 0 AND debit <> 'NaN'::numeric AND credit = 0)
    OR (credit > 0 AND credit <> 'NaN'::numeric AND debit = 0)
  ),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, entry_id) REFERENCES app.journal_entries (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, account_id) REFERENCES app.ledger_accounts (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.users (tenant_id, id)
);

CREATE INDEX journal_entries_by_date ON app.journal_entries (tenant_id, entry_date DESC, id);
CREATE INDEX journal_lines_by_entry ON app.journal_lines (tenant_id, entry_id, id);

SELECT app.enable_tenant_rls('app.journal_entries');
SELECT app.enable_tenant_rls('app.journal_lines');

CREATE FUNCTION app.guard_journal_entry() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
BEGIN
  IF ROW(NEW.tenant_id, NEW.id, NEW.entry_no, NEW.source_type, NEW.source_id, NEW.created_at, NEW.created_by)
     IS DISTINCT FROM
     ROW(OLD.tenant_id, OLD.id, OLD.entry_no, OLD.source_type, OLD.source_id, OLD.created_at, OLD.created_by) THEN
    RAISE EXCEPTION 'Journal entry identity is immutable' USING ERRCODE = '23514';
  END IF;

  IF (OLD.period_locked OR OLD.status = 'reversed') AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Locked or reversed journal entry is immutable' USING ERRCODE = '23514';
  END IF;

  IF OLD.status = 'confirmed' AND (
    NEW.status = 'draft' OR NEW.entry_date IS DISTINCT FROM OLD.entry_date
    OR NEW.confirmed_by IS DISTINCT FROM OLD.confirmed_by
  ) THEN
    RAISE EXCEPTION 'Confirmed journal entry cannot be reopened or rewritten' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END $$;

CREATE FUNCTION app.guard_journal_line() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
DECLARE
  entry_tenant uuid;
  entry_id_to_lock uuid;
  entry_status text;
  entry_locked boolean;
BEGIN
  IF TG_OP = 'UPDATE' AND
     ROW(NEW.tenant_id, NEW.id, NEW.entry_id, NEW.created_at, NEW.created_by) IS DISTINCT FROM
     ROW(OLD.tenant_id, OLD.id, OLD.entry_id, OLD.created_at, OLD.created_by) THEN
    RAISE EXCEPTION 'Journal line identity is immutable' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'DELETE' THEN
    entry_tenant := OLD.tenant_id;
    entry_id_to_lock := OLD.entry_id;
  ELSE
    entry_tenant := NEW.tenant_id;
    entry_id_to_lock := NEW.entry_id;
  END IF;

  -- A value-preserving write serializes edits even with a repeatable-read snapshot.
  UPDATE app.journal_entries AS entry SET updated_at = entry.updated_at
  WHERE entry.tenant_id = entry_tenant AND entry.id = entry_id_to_lock
  RETURNING entry.status, entry.period_locked INTO entry_status, entry_locked;

  IF NOT FOUND THEN
    -- The only valid missing parent on deletion is the parent already removed by a cascade.
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Journal entry is unavailable for this line' USING ERRCODE = '23503';
  END IF;

  IF entry_status <> 'draft' OR entry_locked THEN
    RAISE EXCEPTION 'Finalized or locked journal lines are immutable' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION app.require_journal_balance() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
DECLARE
  caller_tenant text := current_setting('app.tenant_id', true);
  entry_tenant uuid;
  entry_id_to_check uuid;
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN
    entry_tenant := NEW.tenant_id;
    entry_id_to_check := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    entry_tenant := OLD.tenant_id;
    entry_id_to_check := OLD.entry_id;
  ELSE
    entry_tenant := NEW.tenant_id;
    entry_id_to_check := NEW.entry_id;
  END IF;

  -- Validate the actual trigger row's tenant even if deferred work sees a changed caller setting.
  PERFORM set_config('app.tenant_id', entry_tenant::text, true);
  IF EXISTS (
    SELECT 1 FROM app.journal_entries AS entry
    WHERE entry.tenant_id = entry_tenant AND entry.id = entry_id_to_check
  ) AND NOT EXISTS (
    SELECT 1 FROM app.journal_lines AS line
    WHERE line.tenant_id = entry_tenant AND line.entry_id = entry_id_to_check
    HAVING count(*) >= 2 AND sum(line.debit) = sum(line.credit)
  ) THEN
    RAISE EXCEPTION 'Journal entry must contain balanced debit and credit lines' USING ERRCODE = '23514';
  END IF;
  PERFORM set_config('app.tenant_id', coalesce(caller_tenant, ''), true);
  RETURN NULL;
END $$;

CREATE FUNCTION app.reject_journal_truncate() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'Journal truncation is prohibited' USING ERRCODE = '23514';
END $$;

CREATE TRIGGER journal_entry_guard BEFORE UPDATE ON app.journal_entries
  FOR EACH ROW EXECUTE FUNCTION app.guard_journal_entry();
CREATE TRIGGER journal_line_guard BEFORE INSERT OR UPDATE OR DELETE ON app.journal_lines
  FOR EACH ROW EXECUTE FUNCTION app.guard_journal_line();
CREATE CONSTRAINT TRIGGER journal_entry_require_balance AFTER INSERT ON app.journal_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.require_journal_balance();
CREATE CONSTRAINT TRIGGER journal_line_require_balance AFTER INSERT OR UPDATE OR DELETE ON app.journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.require_journal_balance();
CREATE TRIGGER journal_entries_reject_truncate BEFORE TRUNCATE ON app.journal_entries
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_journal_truncate();
CREATE TRIGGER journal_lines_reject_truncate BEFORE TRUNCATE ON app.journal_lines
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_journal_truncate();

REVOKE ALL ON TABLE app.journal_entries, app.journal_lines
  FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;
REVOKE ALL ON FUNCTION app.guard_journal_entry(), app.guard_journal_line(),
  app.require_journal_balance(), app.reject_journal_truncate()
  FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;

CREATE TABLE app.journal_periods (
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  month_start date NOT NULL CHECK (isfinite(month_start) AND EXTRACT(DAY FROM month_start) = 1),
  locked_at timestamptz CHECK (isfinite(locked_at)),
  PRIMARY KEY (tenant_id, month_start)
);

SELECT app.enable_tenant_rls('app.journal_periods');

CREATE FUNCTION app.guard_journal_period() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.locked_at IS NOT NULL THEN
      RAISE EXCEPTION 'Journal period is locked' USING ERRCODE = '23514', CONSTRAINT = 'journal_period_locked';
    END IF;
    RETURN OLD;
  END IF;

  IF (NEW.tenant_id, NEW.month_start) IS DISTINCT FROM (OLD.tenant_id, OLD.month_start) THEN
    RAISE EXCEPTION 'Journal period identity is immutable' USING ERRCODE = '23514';
  END IF;

  IF OLD.locked_at IS NOT NULL AND NEW.locked_at IS DISTINCT FROM OLD.locked_at THEN
    RAISE EXCEPTION 'Journal period is locked' USING ERRCODE = '23514', CONSTRAINT = 'journal_period_locked';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION app.lock_journal_period(target_month date) RETURNS timestamptz
LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
DECLARE
  period_tenant uuid := app.current_tenant_id();
  locked_time timestamptz;
BEGIN
  IF period_tenant IS NULL THEN
    RAISE EXCEPTION 'Journal period requires a tenant context' USING ERRCODE = '23514';
  END IF;

  INSERT INTO app.journal_periods AS period (tenant_id, month_start, locked_at)
    VALUES (period_tenant, target_month, clock_timestamp())
    ON CONFLICT (tenant_id, month_start) DO UPDATE
    SET locked_at = coalesce(period.locked_at, clock_timestamp())
    RETURNING period.locked_at INTO locked_time;
  RETURN locked_time;
END $$;

CREATE FUNCTION app.guard_journal_entry_period() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
DECLARE
  entry_tenant uuid;
  previous_month date;
  next_month date;
  period_month date;
  locked_time timestamptz;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    entry_tenant := OLD.tenant_id;
    previous_month := OLD.entry_date - (EXTRACT(DAY FROM OLD.entry_date)::integer - 1);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    entry_tenant := NEW.tenant_id;
    next_month := NEW.entry_date - (EXTRACT(DAY FROM NEW.entry_date)::integer - 1);
  END IF;

  -- A physical write to the same row as the closer serializes even with an old snapshot.
  -- Date moves must acquire both month rows in the same order.
  FOR period_month IN
    SELECT DISTINCT month_start FROM unnest(ARRAY[previous_month, next_month]) AS months(month_start)
      WHERE month_start IS NOT NULL ORDER BY month_start
  LOOP
    INSERT INTO app.journal_periods AS period (tenant_id, month_start)
      VALUES (entry_tenant, period_month)
      ON CONFLICT (tenant_id, month_start) DO UPDATE SET locked_at = period.locked_at
      RETURNING period.locked_at INTO locked_time;
    IF locked_time IS NOT NULL THEN
      RAISE EXCEPTION 'Journal period is locked' USING ERRCODE = '23514', CONSTRAINT = 'journal_period_locked';
    END IF;
  END LOOP;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER journal_period_guard BEFORE UPDATE OR DELETE ON app.journal_periods
  FOR EACH ROW EXECUTE FUNCTION app.guard_journal_period();
CREATE TRIGGER journal_periods_reject_truncate BEFORE TRUNCATE ON app.journal_periods
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_journal_truncate();

-- The existing line guard writes the parent on every line edit. A parent delete
-- checks the old month before its lines can be removed by the foreign key cascade.
CREATE TRIGGER journal_entry_period_guard BEFORE INSERT OR UPDATE OR DELETE ON app.journal_entries
  FOR EACH ROW EXECUTE FUNCTION app.guard_journal_entry_period();

REVOKE ALL ON TABLE app.journal_periods
  FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;
REVOKE ALL ON FUNCTION app.guard_journal_period(), app.lock_journal_period(date), app.guard_journal_entry_period()
  FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;

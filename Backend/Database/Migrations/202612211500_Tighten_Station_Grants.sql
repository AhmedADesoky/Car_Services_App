-- Security audit 21 Dec 2026: the station role (app_rw) must not touch company-only tables or functions.
-- Root cause: 0003 gives app_rw default rights on every NEW table and function in schema app, so company-only objects
-- added later inherited them unless a migration revoked them. Tests/Security/Station_Grants.spec.ts now fails if a
-- table without row-level security (other than the allow-list) is reachable by app_rw again.

-- pseudonymisation key of the AI data pool: only the SECURITY DEFINER functions read it
REVOKE ALL ON app.ai_data_secret FROM app_rw;
-- company staff 2-step email codes
REVOKE ALL ON app.platform_email_codes FROM app_rw;
-- the plan catalogue is read-only for stations (prices and features are set in the admin console)
REVOKE INSERT, UPDATE, DELETE ON app.plan_features FROM app_rw;
-- company-only reports
REVOKE EXECUTE ON FUNCTION app.platform_ai_donors() FROM app_rw;
REVOKE EXECUTE ON FUNCTION app.platform_training_jobs() FROM app_rw;
REVOKE EXECUTE ON FUNCTION app.platform_ai_donors(), app.platform_training_jobs() FROM PUBLIC;

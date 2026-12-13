-- 202612061300_Training_Export_Grant.sql - marking shipped photos (UPDATE ... WHERE exported_at IS NULL) needs to read
-- that column too.
GRANT SELECT (exported_at) ON app.plate_training_samples TO platform_rw;

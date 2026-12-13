-- 202612061100_Station_Ai_Snapshot.sql - the owner's training request snapshots the station's new samples into the job
-- (job_id set at request time, released again when the job is cancelled or fails before export).
GRANT UPDATE (job_id) ON app.plate_training_samples TO app_rw;

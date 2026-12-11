-- TBreathe Stage 3 — rekonstruksi struktur dari tangkapan layar D1 (11 Des 2026).
-- Untuk database baru/kosong. Bukan dump lengkap; indeks/triggers tambahan belum terverifikasi.
-- Tidak berisi data pengguna, akun, sesi, token, maupun pembacaan perangkat.
CREATE TABLE project_info (id INTEGER PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL);
CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL COLLATE NOCASE UNIQUE, password_hash TEXT NOT NULL, password_salt TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('patient','family')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE family_links (id TEXT PRIMARY KEY, patient_id TEXT NOT NULL, family_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','revoked')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, approved_at TEXT, UNIQUE(patient_id,family_id), CHECK(patient_id <> family_id), FOREIGN KEY(patient_id) REFERENCES users(id), FOREIGN KEY(family_id) REFERENCES users(id));
CREATE TABLE invitations (id TEXT PRIMARY KEY, patient_id TEXT NOT NULL, code_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL, used_at TEXT, used_by TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(patient_id) REFERENCES users(id), FOREIGN KEY(used_by) REFERENCES users(id));
CREATE TABLE schedules (id TEXT PRIMARY KEY, patient_id TEXT NOT NULL, name TEXT NOT NULL, reminder_time TEXT NOT NULL, repeat_type TEXT NOT NULL CHECK(repeat_type IN ('daily','weekdays','once')), start_date TEXT NOT NULL, end_date TEXT, timezone TEXT NOT NULL DEFAULT 'Asia/Jakarta', repeat_minutes INTEGER NOT NULL DEFAULT 5 CHECK(repeat_minutes > 0), alert_minutes INTEGER NOT NULL DEFAULT 15 CHECK(alert_minutes >= repeat_minutes), enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, CHECK(end_date IS NULL OR end_date >= start_date), FOREIGN KEY(patient_id) REFERENCES users(id));
CREATE TABLE devices (id TEXT PRIMARY KEY, patient_id TEXT NOT NULL, device_name TEXT NOT NULL DEFAULT 'TBreathe', token_hash TEXT NOT NULL UNIQUE, firmware_version TEXT, last_seen_at TEXT, last_sync_at TEXT, enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(patient_id) REFERENCES users(id));
CREATE TABLE occurrences (id TEXT PRIMARY KEY, schedule_id TEXT NOT NULL, scheduled_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','reminding','overdue','confirmed')), confirmed_at TEXT, confirmed_via TEXT CHECK(confirmed_via IN ('button','website')), reminder_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(schedule_id,scheduled_at), FOREIGN KEY(schedule_id) REFERENCES schedules(id));
CREATE TABLE sensor_logs (id TEXT PRIMARY KEY, device_id TEXT NOT NULL, occurrence_id TEXT, pir_detected INTEGER NOT NULL CHECK(pir_detected IN (0,1)), button_pressed INTEGER NOT NULL DEFAULT 0 CHECK(button_pressed IN (0,1)), recorded_at TEXT NOT NULL, received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(device_id) REFERENCES devices(id), FOREIGN KEY(occurrence_id) REFERENCES occurrences(id));
CREATE TABLE predictions (id TEXT PRIMARY KEY, device_id TEXT NOT NULL, occurrence_id TEXT NOT NULL, predicted_class TEXT NOT NULL CHECK(predicted_class IN ('fast_response','delayed_response','no_response')), confidence REAL CHECK(confidence BETWEEN 0 AND 1), model_version TEXT NOT NULL, inference_time_ms REAL, actuator_action TEXT, predicted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(device_id) REFERENCES devices(id), FOREIGN KEY(occurrence_id) REFERENCES occurrences(id));
CREATE TABLE notifications (id TEXT PRIMARY KEY, recipient_id TEXT NOT NULL, occurrence_id TEXT, type TEXT NOT NULL, title TEXT NOT NULL, message TEXT NOT NULL, is_read INTEGER NOT NULL DEFAULT 0 CHECK(is_read IN (0,1)), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, read_at TEXT, UNIQUE(recipient_id,occurrence_id,type), FOREIGN KEY(recipient_id) REFERENCES users(id), FOREIGN KEY(occurrence_id) REFERENCES occurrences(id));
CREATE TABLE journals (id TEXT PRIMARY KEY, patient_id TEXT NOT NULL, journal_date TEXT NOT NULL, symptoms TEXT, notes TEXT, shared_with_family INTEGER NOT NULL DEFAULT 0 CHECK(shared_with_family IN (0,1)), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(patient_id) REFERENCES users(id));
CREATE TABLE messages (id TEXT PRIMARY KEY, sender_id TEXT NOT NULL, recipient_id TEXT NOT NULL, message TEXT NOT NULL, is_read INTEGER NOT NULL DEFAULT 0 CHECK(is_read IN (0,1)), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, CHECK(sender_id <> recipient_id), FOREIGN KEY(sender_id) REFERENCES users(id), FOREIGN KEY(recipient_id) REFERENCES users(id));
CREATE TABLE settings (user_id TEXT PRIMARY KEY, timezone TEXT NOT NULL DEFAULT 'Asia/Jakarta', voice_type TEXT NOT NULL DEFAULT 'female' CHECK(voice_type IN ('female','male','tone')), volume INTEGER NOT NULL DEFAULT 60 CHECK(volume BETWEEN 0 AND 100), sound_enabled INTEGER NOT NULL DEFAULT 1 CHECK(sound_enabled IN (0,1)), family_notifications INTEGER NOT NULL DEFAULT 0 CHECK(family_notifications IN (0,1)), share_with_family INTEGER NOT NULL DEFAULT 0 CHECK(share_with_family IN (0,1)), updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(user_id) REFERENCES users(id));
CREATE TABLE family_invite_limits (scope TEXT PRIMARY KEY, bucket INTEGER NOT NULL, attempts INTEGER NOT NULL);
CREATE TABLE iot_devices (device_id TEXT PRIMARY KEY, patient_id TEXT NOT NULL, device_name TEXT NOT NULL DEFAULT 'CAREVA', token_hash TEXT NOT NULL, pir INTEGER NOT NULL DEFAULT 0, button INTEGER NOT NULL DEFAULT 0, led INTEGER NOT NULL DEFAULT 0, rssi INTEGER, last_seen_at TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, speaker_on INTEGER CHECK(speaker_on IN (0,1)), mic_ready INTEGER CHECK(mic_ready IN (0,1)), reminder_stage TEXT CHECK(reminder_stage IN ('READY','FIRST','SECOND','CONFIRMED')), FOREIGN KEY(patient_id) REFERENCES users(id));
CREATE TABLE iot_schedule_sync (device_id TEXT PRIMARY KEY, patient_id TEXT NOT NULL, schedule_id TEXT NOT NULL, revision TEXT NOT NULL, phase TEXT NOT NULL CHECK(phase IN ('next','active')), received_at TEXT, checked_at TEXT NOT NULL);
CREATE TABLE ml_datasets (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, filename TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'csv', total_rows INTEGER NOT NULL, tepat_waktu INTEGER NOT NULL DEFAULT 0, terlambat INTEGER NOT NULL DEFAULT 0, terlewat INTEGER NOT NULL DEFAULT 0, data_json TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(owner_id,id));
CREATE TABLE ml_runs (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, dataset_id TEXT NOT NULL, algorithm TEXT DEFAULT 'Random Forest', accuracy REAL, precision_score REAL, recall_score REAL, f1_score REAL, training_rows INTEGER, testing_rows INTEGER, confusion_matrix TEXT, predictions_json TEXT, evaluation_type TEXT DEFAULT 'preliminary', created_at TEXT DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(owner_id,dataset_id) REFERENCES ml_datasets(owner_id,id));
CREATE TABLE iot_sensor_history (device_id TEXT NOT NULL, patient_id TEXT NOT NULL, received_at TEXT NOT NULL, pir INTEGER NOT NULL CHECK(pir IN (0,1)), button INTEGER NOT NULL CHECK(button IN (0,1)), led INTEGER NOT NULL CHECK(led IN (0,1)), rssi INTEGER, speaker_on INTEGER, mic_ready INTEGER, reminder_stage TEXT, PRIMARY KEY(device_id,received_at));
CREATE TABLE ml_results (owner_id TEXT PRIMARY KEY NOT NULL, report_json TEXT NOT NULL, saved_at TEXT NOT NULL);

-- View Stage 3; tanggal sintetis hanya untuk ID dataset revisi yang telah diketahui.
CREATE VIEW tbreathe_data_bersama AS
SELECT d.owner_id,
 'awal-' || d.id || '-' || json_extract(j.value, '$.id_uji') AS record_id,
 json_extract(j.value, '$.aktivitas') AS aktivitas,
 json_extract(j.value, '$.jam_jadwal') AS jam_jadwal,
 json_extract(j.value, '$.selisih_menit') AS selisih_menit,
 json_extract(j.value, '$.pir_terdeteksi') AS pir_terdeteksi,
 json_extract(j.value, '$.tombol_ditekan') AS tombol_ditekan,
 json_extract(j.value, '$.durasi_respon_detik') AS durasi_respon_detik,
 json_extract(j.value, '$.label') AS label,
 CASE WHEN d.id = '3dec2211-0195-4b7f-aa44-1118ac29a80c' THEN json_extract(j.value, '$.scheduled_at') END AS scheduled_at,
 CASE WHEN d.id = '3dec2211-0195-4b7f-aa44-1118ac29a80c' THEN json_extract(j.value, '$.confirmed_at') END AS confirmed_at,
 'simulation' AS origin
FROM ml_datasets d CROSS JOIN json_each(d.data_json) j
WHERE d.id = (SELECT m.id FROM ml_datasets m WHERE m.owner_id = d.owner_id ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1)
UNION ALL
SELECT s.patient_id AS owner_id, 'respons-' || o.id AS record_id,
 s.name AS aktivitas, strftime('%H:%M', o.scheduled_at, '+7 hours') AS jam_jadwal,
 CASE WHEN o.confirmed_at IS NOT NULL THEN MAX(0, (unixepoch(o.confirmed_at) - unixepoch(o.scheduled_at)) / 60) ELSE NULL END AS selisih_menit,
 NULL AS pir_terdeteksi,
 CASE WHEN o.confirmed_via = 'button' THEN 1 ELSE NULL END AS tombol_ditekan,
 CASE WHEN o.confirmed_at IS NOT NULL THEN MAX(0, unixepoch(o.confirmed_at) - unixepoch(o.scheduled_at)) ELSE NULL END AS durasi_respon_detik,
 CASE WHEN o.status = 'confirmed' AND o.confirmed_at IS NOT NULL THEN
   CASE WHEN unixepoch(o.confirmed_at) - unixepoch(o.scheduled_at) <= s.alert_minutes * 60 THEN 'Tepat Waktu' ELSE 'Terlambat' END
   WHEN o.status = 'overdue' THEN 'Belum Dikonfirmasi'
   WHEN o.status = 'pending' THEN 'Menunggu' ELSE o.status END AS label,
 o.scheduled_at, o.confirmed_at, 'occurrence' AS origin
FROM occurrences o JOIN schedules s ON s.id = o.schedule_id;

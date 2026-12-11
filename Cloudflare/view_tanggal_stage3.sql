DROP VIEW tbreathe_data_bersama;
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

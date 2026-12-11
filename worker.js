// TBreathe API
// Prototipe pendamping pengobatan - data simulasi

// Batas pencatatan respons prototipe, bukan batas medis konsumsi obat.
const RESPONSE_WINDOW_MS = 24 * 60 * 60 * 1000;
function sharedResponseLabel(row, now = Date.now()) {
  if (row.origin !== 'occurrence' || row.confirmed_at ||
      !['Menunggu', 'Belum Dikonfirmasi'].includes(row.label)) return row.label;
  const due = Date.parse(row.scheduled_at);
  return Number.isFinite(due) && now >= due + RESPONSE_WINDOW_MS
    ? 'Terlewat' : row.label;
}

// Tanggal sintetis tetap untuk 150 catatan CSV awal, khusus akun prototipe.
// Tidak mengubah D1, tanggal yang sudah ada, atau waktu konfirmasi.
function addSyntheticDates(rows, env, user) {
  const email = String(env.TBREATHE_DEMO_EMAIL || '').trim().toLowerCase();
  if (!email || user.role !== 'patient' || String(user.email || '').trim().toLowerCase() !== email) return rows;
  const initial = rows.filter(r => r.origin === 'simulation' && /^\d{1,12}$/.test(String(r.id_uji)))
    .sort((a,b) => Number(a.id_uji) - Number(b.id_uji)).slice(0,150);
  const first = Date.UTC(2026,10,11);
  initial.forEach((r,i) => {
    if (r.scheduled_at || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(r.jam_jadwal || '')) return;
    const day = new Date(first + Math.floor(i/5)*86400000).toISOString().slice(0,10);
    const scheduled = new Date(`${day}T${r.jam_jadwal}:00+07:00`);
    if (Number.isFinite(scheduled.getTime())) {
      r.scheduled_at = scheduled.toISOString();
      r.synthetic_date = true;
    }
  });
  return rows;
}

// Data simulasi bertanggal, hanya untuk akun demo yang dipilih operator.
// Tidak membuat occurrence atau notifikasi, dan tidak menulis data klinis ke D1.
function datedMissedDemoRows(env, user) {
  const email = String(env.TBREATHE_DEMO_EMAIL || '').trim().toLowerCase();
  if (!email || user.role !== 'patient' || String(user.email || '').trim().toLowerCase() !== email) return [];
  const rows = [];
  for (let day = 5; day <= 9; day++) {
    for (const [hour, activity] of [['08:00', 'Pengingat Obat Pagi'], ['20:00', 'Pengingat Obat Malam']]) {
      const date = `2026-12-${String(day).padStart(2, '0')}`;
      const scheduled = new Date(`${date}T${hour}:00+07:00`);
      if (Date.now() < scheduled.getTime() + RESPONSE_WINDOW_MS) continue;
      rows.push({
        id_uji: `demo-terlewat-202612-${day}-${hour.replace(':', '')}`,
        aktivitas: activity,
        jam_jadwal: hour,
        selisih_menit: null,
        pir_terdeteksi: null,
        tombol_ditekan: 0,
        durasi_respon_detik: null,
        label: 'Terlewat',
        scheduled_at: scheduled.toISOString(),
        synthetic_date: true,
        confirmed_at: null,
        origin: 'simulation'
      });
    }
  }
  return rows;
}

const enc = new TextEncoder();

const hex = b => Array.from(
  new Uint8Array(b),
  x => x.toString(16).padStart(2, '0')
).join('');

const random = n => hex(
  crypto.getRandomValues(new Uint8Array(n))
);

const digest = async s => hex(
  await crypto.subtle.digest('SHA-256', enc.encode(s))
);

const equal = (a, b) =>
  a.length === b.length &&
  crypto.subtle.timingSafeEqual(
    enc.encode(a),
    enc.encode(b)
  );

const json = (data, status = 200) =>
  Response.json(data, {
    status,
    headers: {'Cache-Control': 'no-store'}
  });

const fail = (message, status = 400) =>
  json({success: false, message}, status);


// ==================================================
// PASSWORD
// ==================================================

async function passwordHash(password, salt) {

  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );

  return hex(await crypto.subtle.deriveBits({
    name: 'PBKDF2',
    salt: enc.encode(salt),
    iterations: 100000,
    hash: 'SHA-256'
  }, key, 256));
}


// ==================================================
// MEMBACA REQUEST
// ==================================================

async function body(request, maxBytes = 8192) {

  if (!(request.headers.get('Content-Type') || '')
    .toLowerCase()
    .startsWith('application/json')) return null;

  const reader = request.body?.getReader();

  if (!reader) return null;

  let size = 0, text = '';

  const decoder = new TextDecoder();

  while (true) {

    const {done, value} = await reader.read();

    if (done) break;

    size += value.byteLength;

    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }

    text += decoder.decode(value, {stream: true});
  }

  try {

    const data = JSON.parse(text + decoder.decode());

    return data &&
      typeof data === 'object' &&
      !Array.isArray(data)
      ? data : null;

  } catch {

    return null;
  }
}


const publicUser = u => ({
  id: u.id,
  name: u.name,
  email: u.email,
  role: u.role
});


// ==================================================
// SESI PENGGUNA
// ==================================================

async function session(db, request) {

  const token = (request.headers.get('Authorization') || '')
    .match(/^Bearer ([a-f0-9]{64})$/)?.[1];

  if (!token) return null;

  return db.prepare(`
    SELECT u.id, u.name, u.email, u.role,
           s.id AS session_id
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
    AND s.expires_at > ?
  `).bind(
    await digest(token),
    new Date().toISOString()
  ).first();
}


function validDate(value) {

  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    return false;
  }

  const date = new Date(value + 'T00:00:00Z');

  return !isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value;
}


// ==================================================
// PENGATURAN PASIEN
// ==================================================

async function settings(db, request, method) {

  const u = await session(db, request);

  if (!u) return fail('Sesi tidak valid', 401);

  if (u.role !== 'patient') {
    return fail('Khusus akun pasien', 403);
  }

  if (method === 'PUT') {

    const b = await body(request);

    if (!b) return fail('JSON tidak valid');

    const flags = [
      'sound_enabled',
      'family_notifications',
      'share_with_family'
    ];

    const allowed = [
      'voice_type',
      'volume',
      ...flags
    ];

    const keys = Object.keys(b);

    if (
      !keys.length ||
      keys.some(k => !allowed.includes(k))
    ) {
      return fail('Pengaturan tidak valid');
    }

    if (
      'voice_type' in b &&
      !['female', 'male', 'tone'].includes(b.voice_type)
    ) {
      return fail('Pilihan suara tidak valid');
    }

    if (
      'volume' in b &&
      (
        !Number.isInteger(b.volume) ||
        b.volume < 0 ||
        b.volume > 100
      )
    ) {
      return fail('Volume harus antara 0 dan 100');
    }

    if (flags.some(k => k in b &&
        ![0, 1].includes(b[k]))) {

      return fail('Nilai pengaturan harus 0 atau 1');
    }

    const result = await db.prepare(`
      UPDATE settings SET
      ${keys.map(k => `${k} = ?`).join(', ')},
      updated_at = CURRENT_TIMESTAMP
      WHERE user_id = ?
    `).bind(
      ...keys.map(k => b[k]),
      u.id
    ).run();

    if (result.meta.changes !== 1) {

      return fail('Pengaturan tidak ditemukan', 404);
    }

  } else if (method !== 'GET') {

    return fail('Metode tidak tersedia', 405);
  }

  const data = await db.prepare(`
    SELECT * FROM settings
    WHERE user_id = ?
  `).bind(u.id).first();

  if (!data) {
    return fail('Pengaturan tidak ditemukan', 404);
  }

  return json({
    success: true,
    settings: data
  });
}


// ==================================================
// JADWAL PENGOBATAN
// ==================================================

async function scheduleRevision(s) {
  return digest(JSON.stringify([
    s.schedule_id ?? s.id, s.name, s.reminder_time, s.repeat_type,
    s.start_date, s.end_date, s.timezone, s.repeat_minutes,
    s.alert_minutes, s.enabled, s.updated_at
  ]));
}

async function patientScheduleSync(db, patientId, rows) {
  const result = await db.prepare(`
    SELECT r.schedule_id, r.revision, r.phase, r.received_at,
           r.checked_at, d.last_seen_at
    FROM iot_schedule_sync r
    JOIN iot_devices d ON d.device_id=r.device_id
    WHERE d.patient_id=? AND r.patient_id=?
  `).bind(patientId, patientId).all();
  const fresh = t => {
    const age = Date.now() - Date.parse(t || '');
    return Number.isFinite(age) && age >= 0 && age < 45000;
  };
  return Promise.all(rows.map(async s => {
    let sync_status = s.enabled === 1 ? 'waiting' : 'disabled';
    let sync_received_at = null;
    if (s.enabled === 1) {
      const revision = await scheduleRevision(s);
      const matches = result.results.filter(r => r.schedule_id === s.id &&
        r.revision === revision && fresh(r.checked_at));
      const receipt = matches.filter(r => fresh(r.received_at))
        .sort((a,b) => b.received_at.localeCompare(a.received_at))[0];
      if (receipt) {
        sync_status = receipt.phase === 'active' ? 'active_received' : 'next_received';
        sync_received_at = receipt.received_at;
      } else if (matches.length) sync_status = 'awaiting_ack';
    }
    return {...s, sync_status, sync_received_at};
  }));
}

async function schedules(db, request, method) {

  const u = await session(db, request);

  if (!u) return fail('Sesi tidak valid', 401);


  // AKSES KELUARGA

  if (u.role === 'family') {

    if (method !== 'GET') {

      return fail(
        'Keluarga hanya memiliki akses baca',
        403
      );
    }

    const patientId = new URL(request.url)
      .searchParams.get('patientId');

    if (!patientId) {

      return fail('ID pasien diperlukan');
    }

    const data = await db.prepare(`
      SELECT s.*
      FROM family_links f
      JOIN settings st ON st.user_id = f.patient_id
      LEFT JOIN schedules s ON s.patient_id = f.patient_id
      WHERE f.patient_id = ?
      AND f.family_id = ?
      AND f.status = 'approved'
      AND st.share_with_family = 1
      ORDER BY s.reminder_time ASC
    `).bind(patientId, u.id).all();

    if (!data.results.length) {

      return fail(
        'Pasien belum memberikan izin akses',
        403
      );
    }

    return json({
      success: true,
      schedules: data.results.filter(s => s.id !== null)
    });
  }


  // AKSES PASIEN

  if (u.role !== 'patient') {

    return fail('Akses ditolak', 403);
  }

  if (method === 'GET') {

    const data = await db.prepare(`
      SELECT * FROM schedules
      WHERE patient_id = ?
      ORDER BY reminder_time ASC
    `).bind(u.id).all();

    return json({
      success: true,
      schedules: await patientScheduleSync(db, u.id, data.results)
    });
  }

  if (!['POST', 'PUT'].includes(method)) {

    return fail('Metode tidak tersedia', 405);
  }

  const b = await body(request);

  if (!b) return fail('JSON tidak valid');

  const name = typeof b.name === 'string'
    ? b.name.trim() : '';

  const time = b.reminder_time;
  const repeat = b.repeat_type;
  const start = b.start_date;
  const end = b.end_date ?? null;

  const repeatMinutes = b.repeat_minutes ?? 5;
  const alertMinutes = b.alert_minutes ?? 15;

  if (
    !name ||
    name.length > 100 ||
    typeof time !== 'string' ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
    !['daily', 'weekdays', 'once'].includes(repeat) ||
    !validDate(start) ||
    (end !== null && (!validDate(end) || end < start)) ||
    !Number.isInteger(repeatMinutes) ||
    !Number.isInteger(alertMinutes) ||
    repeatMinutes < 1 ||
    alertMinutes < repeatMinutes ||
    alertMinutes > 1440
  ) {

    return fail('Data jadwal tidak valid');
  }


  // EDIT, AKTIFKAN DAN NONAKTIFKAN

  if (method === 'PUT') {

    const {scheduleId, enabled} = b;

    if (
      typeof scheduleId !== 'string' ||
      ![0, 1].includes(enabled)
    ) {

      return fail('ID atau status jadwal tidak valid');
    }

    const result = await db.prepare(`
      UPDATE schedules SET
        name = ?,
        reminder_time = ?,
        repeat_type = ?,
        start_date = ?,
        end_date = ?,
        repeat_minutes = ?,
        alert_minutes = ?,
        enabled = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
      AND patient_id = ?
    `).bind(
      name,
      time,
      repeat,
      start,
      end,
      repeatMinutes,
      alertMinutes,
      enabled,
      scheduleId,
      u.id
    ).run();

    if (result.meta.changes !== 1) {

      return fail('Jadwal tidak ditemukan', 404);
    }

    return json({
      success: true,
      scheduleId,
      enabled
    });
  }


  // TAMBAH JADWAL BARU

  const id = crypto.randomUUID();

  await db.prepare(`
    INSERT INTO schedules (
      id,
      patient_id,
      name,
      reminder_time,
      repeat_type,
      start_date,
      end_date,
      timezone,
      repeat_minutes,
      alert_minutes,
      enabled
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).bind(
    id,
    u.id,
    name,
    time,
    repeat,
    start,
    end,
    'Asia/Jakarta',
    repeatMinutes,
    alertMinutes
  ).run();

  return json({
    success: true,
    scheduleId: id
  }, 201);
}


// ==================================================
// PENDAMPING KELUARGA
// ==================================================

async function family(db, request, path, method) {

  const u = await session(db, request);

  if (!u) return fail('Sesi tidak valid', 401);


  async function takeLimit(scope, max) {

    const bucket = Math.floor(Date.now() / 900000);

    const r = await db.prepare(`
      INSERT INTO family_invite_limits
      (scope, bucket, attempts)
      VALUES (?, ?, 1)

      ON CONFLICT(scope) DO UPDATE SET

        attempts = CASE
          WHEN bucket = excluded.bucket
          THEN attempts + 1
          ELSE 1
        END,

        bucket = excluded.bucket

      WHERE bucket <> excluded.bucket
      OR attempts < ?
    `).bind(
      scope,
      bucket,
      max
    ).run();

    return r.meta.changes === 1;
  }


  if (
    path === '/api/family/invite' &&
    method === 'POST'
  ) {

    if (u.role !== 'patient') {

      return fail('Khusus akun pasien', 403);
    }

    if (!(await takeLimit('create:' + u.id, 10))) {

      return fail(
        'Terlalu banyak undangan. Coba lagi nanti.',
        429
      );
    }

    const alphabet =
      'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

    const expiresAt = new Date(
      Date.now() + 15 * 60000
    ).toISOString();

    for (let i = 0; i < 8; i++) {

      const code = 'TBR-' + Array.from(
        crypto.getRandomValues(new Uint8Array(6)),
        n => alphabet[n & 31]
      ).join('');

      const result = await db.prepare(`
        INSERT OR IGNORE INTO invitations (
          id,
          patient_id,
          code_hash,
          expires_at
        )
        VALUES (?, ?, ?, ?)
      `).bind(
        crypto.randomUUID(),
        u.id,
        await digest(code),
        expiresAt
      ).run();

      if (result.meta.changes === 1) {

        return json({
          success: true,
          code,
          expiresAt
        }, 201);
      }
    }

    return fail(
      'Kode belum dapat dibuat. Coba kembali.',
      503
    );
  }


  if (
    path === '/api/family/redeem' &&
    method === 'POST'
  ) {

    if (u.role !== 'family') {

      return fail('Khusus akun keluarga', 403);
    }

    if (!(await takeLimit('redeem:' + u.id, 5))) {

      return fail(
        'Batas percobaan tercapai. Coba lagi nanti.',
        429
      );
    }

    if (!(await takeLimit('redeem:global', 300))) {

      return fail(
        'Layanan undangan sedang dibatasi.',
        429
      );
    }

    const b = await body(request);

    const code = typeof b?.code === 'string'
      ? b.code.trim().toUpperCase()
      : '';

    if (
      !/^TBR-(?:[A-HJ-NP-Z2-9]{6}|[A-F0-9]{24})$/.test(code)
    ) {

      return fail('Kode undangan tidak valid');
    }

    const codeHash = await digest(code);

    const now = new Date().toISOString();

    const linkId = crypto.randomUUID();

    const result = await db.batch([

      db.prepare(`
        INSERT INTO family_links (
          id,
          patient_id,
          family_id,
          status
        )

        SELECT ?, patient_id, ?, 'pending'
        FROM invitations

        WHERE code_hash = ?
        AND used_at IS NULL
        AND expires_at > ?
        AND patient_id <> ?

        ON CONFLICT(patient_id, family_id)
        DO UPDATE SET
          id = excluded.id,
          status = 'pending',
          created_at = CURRENT_TIMESTAMP,
          approved_at = NULL

        WHERE family_links.status = 'revoked'
      `).bind(
        linkId,
        u.id,
        codeHash,
        now,
        u.id
      ),

      db.prepare(`
        UPDATE invitations
        SET used_at = ?, used_by = ?

        WHERE code_hash = ?
        AND used_at IS NULL

        AND EXISTS (
          SELECT 1 FROM family_links
          WHERE id = ?
          AND family_id = ?
          AND status = 'pending'
        )
      `).bind(
        now,
        u.id,
        codeHash,
        linkId,
        u.id
      )
    ]);

    if (
      result[0].meta.changes !== 1 ||
      result[1].meta.changes !== 1
    ) {

      return fail(
        'Undangan tidak tersedia atau akun sudah terhubung',
        409
      );
    }

    return json({
      success: true,
      linkId,
      status: 'pending'
    });
  }


  if (
    path === '/api/family/links' &&
    method === 'GET'
  ) {

    const column = u.role === 'patient'
      ? 'patient_id'
      : 'family_id';

    const data = await db.prepare(`
      SELECT
        f.id,
        f.patient_id,
        f.family_id,
        p.name AS patient_name,
        k.name AS family_name,
        f.status,
        f.created_at,
        f.approved_at

      FROM family_links f

      JOIN users p ON p.id = f.patient_id
      JOIN users k ON k.id = f.family_id

      WHERE f.${column} = ?

      ORDER BY f.created_at DESC
    `).bind(u.id).all();

    return json({
      success: true,
      links: data.results
    });
  }


  if (
    (
      path === '/api/family/approve' ||
      path === '/api/family/revoke'
    ) &&
    method === 'POST'
  ) {

    if (u.role !== 'patient') {

      return fail('Khusus akun pasien', 403);
    }

    const b = await body(request);

    if (typeof b?.linkId !== 'string') {

      return fail('ID hubungan tidak valid');
    }

    const status = path.endsWith('/approve')
      ? 'approved'
      : 'revoked';

    const result = await db.prepare(`
      UPDATE family_links

      SET status = ?,

      approved_at = CASE
        WHEN ? = 'approved'
        THEN CURRENT_TIMESTAMP
        ELSE approved_at
      END

      WHERE id = ?
      AND patient_id = ?

      AND (
        (? = 'approved' AND status = 'pending')

        OR

        (? = 'revoked'
         AND status IN ('pending', 'approved'))
      )
    `).bind(
      status,
      status,
      b.linkId,
      u.id,
      status,
      status
    ).run();

    if (result.meta.changes !== 1) {

      return fail(
        'Hubungan tidak ditemukan atau status tidak sesuai',
        404
      );
    }

    return json({
      success: true,
      status
    });
  }

  return fail(
    'Endpoint keluarga tidak ditemukan',
    404
  );
}


// ==================================================
// RIWAYAT DAN KONFIRMASI PENGINGAT
// ==================================================

async function occurrences(db, request, path, method) {

  const u = await session(db, request);

  if (!u) return fail('Sesi tidak valid', 401);


  if (
    path === '/api/occurrences' &&
    method === 'GET'
  ) {

    if (u.role === 'family') {

      const patientId = new URL(request.url)
        .searchParams.get('patientId');

      if (!patientId) {

        return fail('ID pasien diperlukan');
      }

      const data = await db.prepare(`
        SELECT o.*, s.name AS schedule_name

        FROM family_links f

        JOIN settings st ON st.user_id = f.patient_id

        LEFT JOIN schedules s
          ON s.patient_id = f.patient_id

        LEFT JOIN occurrences o
          ON o.schedule_id = s.id

        WHERE f.patient_id = ?
        AND f.family_id = ?
        AND f.status = 'approved'
        AND st.share_with_family = 1

        ORDER BY o.scheduled_at DESC
        LIMIT 100
      `).bind(patientId, u.id).all();

      if (!data.results.length) {

        return fail(
          'Pasien belum memberikan izin akses',
          403
        );
      }

      return json({
        success: true,
        occurrences: data.results.filter(
          o => o.id !== null
        )
      });
    }

    if (u.role !== 'patient') {

      return fail('Akses ditolak', 403);
    }

    const data = await db.prepare(`
      SELECT o.*, s.name AS schedule_name

      FROM occurrences o

      JOIN schedules s ON s.id = o.schedule_id

      WHERE s.patient_id = ?

      ORDER BY o.scheduled_at DESC
      LIMIT 100
    `).bind(u.id).all();

    return json({
      success: true,
      occurrences: data.results
    });
  }


  if (u.role !== 'patient') {

    return fail(
      'Keluarga hanya memiliki akses baca',
      403
    );
  }

  if (method !== 'POST') {

    return fail('Metode tidak tersedia', 405);
  }

  const b = await body(request);

  if (!b) return fail('JSON tidak valid');


  if (path === '/api/occurrences/start') {

    if (typeof b.scheduleId !== 'string') {

      return fail('ID jadwal tidak valid');
    }

    const s = await db.prepare(`
      SELECT * FROM schedules
      WHERE id = ?
      AND patient_id = ?
    `).bind(
      b.scheduleId,
      u.id
    ).first();

    if (!s) {

      return fail('Jadwal tidak ditemukan', 404);
    }

    if (
      s.enabled !== 1 ||
      s.timezone !== 'Asia/Jakarta'
    ) {

      return fail(
        'Jadwal tidak aktif atau zona waktu tidak didukung',
        409
      );
    }

    const now = Date.now();

    const date = new Date(
      now + 7 * 3600000
    ).toISOString().slice(0, 10);

    const weekday = new Date(
      date + 'T00:00:00Z'
    ).getUTCDay();

    if (
      date < s.start_date ||
      (s.end_date !== null && date > s.end_date) ||
      (s.repeat_type === 'once' && date !== s.start_date) ||
      (
        s.repeat_type === 'weekdays' &&
        (weekday === 0 || weekday === 6)
      )
    ) {

      return fail(
        'Jadwal tidak berlaku hari ini',
        409
      );
    }

    const due = new Date(
      `${date}T${s.reminder_time}:00+07:00`
    );

    if (
      !Number.isFinite(due.getTime()) ||
      due.getTime() > now
    ) {

      return fail('Jadwal belum tiba', 409);
    }

    const at = due.toISOString();

    await db.prepare(`
      INSERT INTO occurrences (
        id,
        schedule_id,
        scheduled_at,
        status
      )

      SELECT ?, id, ?, 'pending'

      FROM schedules

      WHERE id = ?
      AND patient_id = ?
      AND enabled = 1
      AND reminder_time = ?
      AND repeat_type = ?
      AND start_date = ?
      AND end_date IS ?
      AND timezone = ?

      ON CONFLICT(schedule_id, scheduled_at)
      DO NOTHING
    `).bind(
      crypto.randomUUID(),
      at,
      s.id,
      u.id,
      s.reminder_time,
      s.repeat_type,
      s.start_date,
      s.end_date,
      s.timezone
    ).run();

    const occurrence = await db.prepare(`
      SELECT o.*

      FROM occurrences o

      JOIN schedules s ON s.id = o.schedule_id

      WHERE o.schedule_id = ?
      AND o.scheduled_at = ?
      AND s.patient_id = ?
    `).bind(
      s.id,
      at,
      u.id
    ).first();

    if (!occurrence) {

      return fail(
        'Jadwal berubah, coba lagi',
        409
      );
    }

    return json({
      success: true,
      occurrenceId: occurrence.id,
      occurrence
    });
  }


  if (path === '/api/occurrences/confirm') {

    if (typeof b.occurrenceId !== 'string') {

      return fail('ID pengingat tidak valid');
    }

    const now = new Date().toISOString();

    await db.prepare(`
      UPDATE occurrences

      SET status = 'confirmed',
          confirmed_at = ?,
          confirmed_via = 'website',
          updated_at = CURRENT_TIMESTAMP

      WHERE id = ?
      AND scheduled_at <= ?

      AND status IN (
        'pending',
        'reminding',
        'overdue'
      )

      AND EXISTS (
        SELECT 1 FROM schedules s
        WHERE s.id = occurrences.schedule_id
        AND s.patient_id = ?
      )
    `).bind(
      now,
      b.occurrenceId,
      now,
      u.id
    ).run();

    const occurrence = await db.prepare(`
      SELECT o.*

      FROM occurrences o

      JOIN schedules s ON s.id = o.schedule_id

      WHERE o.id = ?
      AND s.patient_id = ?
    `).bind(
      b.occurrenceId,
      u.id
    ).first();

    if (!occurrence) {

      return fail('Pengingat tidak ditemukan', 404);
    }

    if (occurrence.status !== 'confirmed') {

      return fail(
        'Pengingat belum dapat dikonfirmasi',
        409
      );
    }

    return json({
      success: true,
      occurrence
    });
  }

  return fail(
    'Endpoint riwayat tidak ditemukan',
    404
  );
}


// ==================================================
// NOTIFIKASI KELUARGA
// ==================================================

async function notifications(db, request, path, method) {

  const u = await session(db, request);

  if (!u) return fail('Sesi tidak valid', 401);


  if (
    path === '/api/notifications/check' &&
    method === 'POST'
  ) {

    if (u.role !== 'patient') {

      return fail('Khusus akun pasien', 403);
    }

    const b = await body(request);

    if (typeof b?.occurrenceId !== 'string') {

      return fail('ID pengingat tidak valid');
    }

    const now = new Date().toISOString();

    const owned = await db.prepare(`
      SELECT o.id

      FROM occurrences o

      JOIN schedules s ON s.id = o.schedule_id

      WHERE o.id = ?
      AND s.patient_id = ?
    `).bind(
      b.occurrenceId,
      u.id
    ).first();

    if (!owned) {

      return fail('Pengingat tidak ditemukan', 404);
    }

    const result = await db.batch([

      db.prepare(`
        INSERT INTO notifications (
          id,
          recipient_id,
          occurrence_id,
          type,
          title,
          message
        )

        SELECT
          lower(hex(randomblob(16))),
          f.family_id,
          o.id,
          'overdue',
          'Pengingat belum dikonfirmasi',
          'Batas waktu konfirmasi telah terlewati. Silakan cek status terbaru atau hubungi pasien.'

        FROM occurrences o

        JOIN schedules s ON s.id = o.schedule_id

        JOIN settings st ON st.user_id = s.patient_id

        JOIN family_links f
          ON f.patient_id = s.patient_id

        WHERE o.id = ?
        AND s.patient_id = ?
        AND s.enabled = 1

        AND o.status IN ('pending', 'reminding')

        AND julianday(o.scheduled_at)
          + s.alert_minutes / 1440.0 <= julianday(?)

        AND st.share_with_family = 1
        AND st.family_notifications = 1
        AND f.status = 'approved'

        ON CONFLICT(
          recipient_id,
          occurrence_id,
          type
        )
        DO NOTHING
      `).bind(
        b.occurrenceId,
        u.id,
        now
      ),

      db.prepare(`
        UPDATE occurrences

        SET status = 'overdue',
            updated_at = CURRENT_TIMESTAMP

        WHERE id = ?

        AND status IN ('pending', 'reminding')

        AND EXISTS (
          SELECT 1
          FROM schedules s

          WHERE s.id = occurrences.schedule_id
          AND s.patient_id = ?
          AND s.enabled = 1

          AND julianday(occurrences.scheduled_at)
            + s.alert_minutes / 1440.0 <= julianday(?)
        )
      `).bind(
        b.occurrenceId,
        u.id,
        now
      )

    ]);

    const occurrence = await db.prepare(`
      SELECT o.*

      FROM occurrences o

      JOIN schedules s ON s.id = o.schedule_id

      WHERE o.id = ?
      AND s.patient_id = ?
    `).bind(
      b.occurrenceId,
      u.id
    ).first();

    return json({
      success: true,
      status: occurrence.status,
      notificationsCreated: result[0].meta.changes
    });
  }


  if (u.role !== 'family') {

    return fail('Khusus akun keluarga', 403);
  }

  const access = `
    EXISTS (
      SELECT 1

      FROM occurrences o

      JOIN schedules s ON s.id = o.schedule_id

      JOIN family_links f
        ON f.patient_id = s.patient_id
        AND f.family_id = notifications.recipient_id

      JOIN settings st ON st.user_id = s.patient_id

      WHERE o.id = notifications.occurrence_id

      AND f.status = 'approved'
      AND st.share_with_family = 1
      AND st.family_notifications = 1

      AND julianday(notifications.created_at)
          >= julianday(f.approved_at)
    )
  `;


  if (
    path === '/api/notifications' &&
    method === 'GET'
  ) {

    const data = await db.prepare(`
      SELECT
        notifications.*,
        o.status AS occurrence_status

      FROM notifications

      JOIN occurrences o
        ON o.id = notifications.occurrence_id

      WHERE notifications.recipient_id = ?
      AND notifications.type = 'overdue'
      AND ${access}

      ORDER BY notifications.created_at DESC
      LIMIT 100
    `).bind(u.id).all();

    return json({
      success: true,
      notifications: data.results
    });
  }


  if (
    path === '/api/notifications/read' &&
    method === 'POST'
  ) {

    const b = await body(request);

    if (typeof b?.notificationId !== 'string') {

      return fail('ID notifikasi tidak valid');
    }

    const result = await db.prepare(`
      UPDATE notifications

      SET is_read = 1,
          read_at = COALESCE(
            read_at,
            CURRENT_TIMESTAMP
          )

      WHERE id = ?
      AND recipient_id = ?
      AND type = 'overdue'
      AND ${access}
    `).bind(
      b.notificationId,
      u.id
    ).run();

    if (result.meta.changes !== 1) {

      return fail('Notifikasi tidak ditemukan', 404);
    }

    return json({success: true});
  }

  return fail(
    'Endpoint notifikasi tidak tersedia',
    404
  );
}


// ==================================================
// JURNAL PASIEN
// ==================================================

async function journals(db, request, method) {

  const u = await session(db, request);

  if (!u) return fail('Sesi tidak valid', 401);


  if (u.role === 'family') {

    if (method !== 'GET') {

      return fail(
        'Keluarga hanya memiliki akses baca',
        403
      );
    }

    const patientId = new URL(request.url)
      .searchParams.get('patientId');

    if (!patientId) {

      return fail('ID pasien diperlukan');
    }

    const data = await db.prepare(`
      SELECT j.*

      FROM family_links f

      JOIN settings st ON st.user_id = f.patient_id

      LEFT JOIN journals j
        ON j.patient_id = f.patient_id
        AND j.shared_with_family = 1

      WHERE f.patient_id = ?
      AND f.family_id = ?
      AND f.status = 'approved'
      AND st.share_with_family = 1

      ORDER BY j.journal_date DESC,
               j.created_at DESC

      LIMIT 100
    `).bind(
      patientId,
      u.id
    ).all();

    if (!data.results.length) {

      return fail(
        'Pasien belum memberikan izin akses',
        403
      );
    }

    return json({
      success: true,
      journals: data.results.filter(
        j => j.id !== null
      )
    });
  }

  if (u.role !== 'patient') {

    return fail('Akses ditolak', 403);
  }


  if (method === 'GET') {

    const data = await db.prepare(`
      SELECT * FROM journals

      WHERE patient_id = ?

      ORDER BY journal_date DESC,
               created_at DESC

      LIMIT 100
    `).bind(u.id).all();

    return json({
      success: true,
      journals: data.results
    });
  }

  if (!['POST', 'PUT', 'DELETE'].includes(method)) {

    return fail('Metode tidak tersedia', 405);
  }

  const b = await body(request);

  if (!b) return fail('JSON tidak valid');

  if (
    method !== 'POST' &&
    (
      typeof b.journalId !== 'string' ||
      !b.journalId
    )
  ) {

    return fail('ID jurnal tidak valid');
  }


  if (method === 'DELETE') {

    const r = await db.prepare(`
      DELETE FROM journals
      WHERE id = ?
      AND patient_id = ?
    `).bind(
      b.journalId,
      u.id
    ).run();

    if (r.meta.changes !== 1) {

      return fail('Jurnal tidak ditemukan', 404);
    }

    return json({success: true});
  }


  const date = b.journal_date;

  const symptoms = b.symptoms ?? '';

  const notes = b.notes ?? '';

  const shared = b.shared_with_family ?? 0;

  if (
    !validDate(date) ||
    typeof symptoms !== 'string' ||
    symptoms.length > 500 ||
    typeof notes !== 'string' ||
    notes.length > 1000 ||
    (!symptoms.trim() && !notes.trim()) ||
    ![0, 1].includes(shared)
  ) {

    return fail('Data jurnal tidak valid');
  }


  if (method === 'POST') {

    const id = crypto.randomUUID();

    await db.prepare(`
      INSERT INTO journals (
        id,
        patient_id,
        journal_date,
        symptoms,
        notes,
        shared_with_family
      )

      VALUES (?, ?, ?, ?, ?, ?)
    `).bind(
      id,
      u.id,
      date,
      symptoms.trim(),
      notes.trim(),
      shared
    ).run();

    return json({
      success: true,
      journalId: id
    }, 201);
  }


  const r = await db.prepare(`
    UPDATE journals SET

      journal_date = ?,
      symptoms = ?,
      notes = ?,
      shared_with_family = ?,
      updated_at = CURRENT_TIMESTAMP

    WHERE id = ?
    AND patient_id = ?
  `).bind(
    date,
    symptoms.trim(),
    notes.trim(),
    shared,
    b.journalId,
    u.id
  ).run();

  if (r.meta.changes !== 1) {

    return fail('Jurnal tidak ditemukan', 404);
  }

  return json({
    success: true,
    journalId: b.journalId
  });
}


// ==================================================
// PESAN DUKUNGAN
// ==================================================

async function messages(db, request, path, method) {

  const u = await session(db, request);

  if (!u) return fail('Sesi tidak valid', 401);


  if (
    path === '/api/messages' &&
    method === 'GET'
  ) {

    if (u.role === 'patient') {

      const data = await db.prepare(`
        SELECT
          m.*,
          sender.name AS sender_name

        FROM messages m

        JOIN users sender
          ON sender.id = m.sender_id

        WHERE m.recipient_id = ?

        ORDER BY m.created_at DESC
        LIMIT 100
      `).bind(u.id).all();

      return json({
        success: true,
        messages: data.results
      });
    }

    if (u.role !== 'family') {

      return fail('Akses ditolak', 403);
    }

    const patientId = new URL(request.url)
      .searchParams.get('patientId');

    if (!patientId) {

      return fail('ID pasien diperlukan');
    }

    const data = await db.prepare(`
      SELECT m.*

      FROM family_links f

      JOIN settings st ON st.user_id = f.patient_id

      LEFT JOIN messages m
        ON m.sender_id = f.family_id
        AND m.recipient_id = f.patient_id

      WHERE f.patient_id = ?
      AND f.family_id = ?
      AND f.status = 'approved'
      AND st.share_with_family = 1

      ORDER BY m.created_at DESC
      LIMIT 100
    `).bind(
      patientId,
      u.id
    ).all();

    if (!data.results.length) {

      return fail(
        'Pasien belum memberikan izin akses',
        403
      );
    }

    return json({
      success: true,
      messages: data.results.filter(
        m => m.id !== null
      )
    });
  }


  if (
    path === '/api/messages' &&
    method === 'POST'
  ) {

    if (u.role !== 'family') {

      return fail('Khusus akun keluarga', 403);
    }

    const b = await body(request);

    const message = typeof b?.message === 'string'
      ? b.message.trim()
      : '';

    if (
      !b ||
      typeof b.patientId !== 'string' ||
      !b.patientId ||
      !message ||
      message.length > 500
    ) {

      return fail('Data pesan tidak valid');
    }

    const id = crypto.randomUUID();

    const r = await db.prepare(`
      INSERT INTO messages (
        id,
        sender_id,
        recipient_id,
        message
      )

      SELECT
        ?,
        f.family_id,
        f.patient_id,
        ?

      FROM family_links f

      JOIN settings st ON st.user_id = f.patient_id

      WHERE f.patient_id = ?
      AND f.family_id = ?
      AND f.status = 'approved'
      AND st.share_with_family = 1
    `).bind(
      id,
      message,
      b.patientId,
      u.id
    ).run();

    if (r.meta.changes !== 1) {

      return fail(
        'Pasien belum memberikan izin akses',
        403
      );
    }

    return json({
      success: true,
      messageId: id
    }, 201);
  }


  if (
    path === '/api/messages/read' &&
    method === 'POST'
  ) {

    if (u.role !== 'patient') {

      return fail('Khusus akun pasien', 403);
    }

    const b = await body(request);

    if (
      typeof b?.messageId !== 'string' ||
      !b.messageId
    ) {

      return fail('ID pesan tidak valid');
    }

    const r = await db.prepare(`
      UPDATE messages

      SET is_read = 1,

          read_at = COALESCE(
            read_at,
            CURRENT_TIMESTAMP
          )

      WHERE id = ?
      AND recipient_id = ?
    `).bind(
      b.messageId,
      u.id
    ).run();

    if (r.meta.changes !== 1) {

      return fail('Pesan tidak ditemukan', 404);
    }

    return json({success: true});
  }

  return fail(
    'Endpoint pesan tidak tersedia',
    404
  );
}


// ==================================================
// SINKRONISASI PENGINGAT ONLINE (PROTOTIPE)
// ==================================================

async function deviceSync(db, request, method) {
  if (method !== 'POST') return fail('Metode tidak tersedia', 405);
  const token = (request.headers.get('Authorization') || '')
    .match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!token) return fail('Token perangkat tidak valid', 401);
  const b = await body(request);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!b || typeof b.device_id !== 'string' || !/^TBREATHE-[0-9]{3}$/.test(b.device_id) ||
      (b.confirm_id != null && (typeof b.confirm_id !== 'string' || !uuid.test(b.confirm_id))))
    return fail('Data sinkronisasi tidak valid');
  const protocol2 = b.protocol === 2;
  if (protocol2 && b.receipt != null &&
      (typeof b.receipt !== 'string' || !/^[a-f0-9]{64}$/.test(b.receipt))) {
    return fail('Konfirmasi sinkronisasi tidak valid');
  }
  const hash = await digest(token);
  const device = await db.prepare(`SELECT device_id, patient_id, token_hash FROM iot_devices WHERE device_id = ?`)
    .bind(b.device_id).first();
  if (!device || !equal(hash, device.token_hash)) return fail('Akses perangkat ditolak', 403);
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const patient = device.patient_id;
  let ack = '-';
  let ackId = '-';
  const owned = `EXISTS (SELECT 1 FROM iot_devices d WHERE d.device_id = ? AND d.token_hash = ? AND d.patient_id = s.patient_id)`;

  if (b.confirm_id != null) {
    ackId = b.confirm_id;
    await db.prepare(`UPDATE occurrences SET status='confirmed', confirmed_at=?, confirmed_via='button', updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND scheduled_at <= ? AND status IN ('pending','reminding','overdue')
      AND EXISTS (SELECT 1 FROM schedules s WHERE s.id=occurrences.schedule_id AND s.patient_id=?
        AND s.enabled=1 AND s.timezone='Asia/Jakarta'
        AND strftime('%H:%M',occurrences.scheduled_at,'+7 hours')=s.reminder_time
        AND date(occurrences.scheduled_at,'+7 hours') >= s.start_date
        AND (s.end_date IS NULL OR date(occurrences.scheduled_at,'+7 hours') <= s.end_date)
        AND (s.repeat_type <> 'once' OR date(occurrences.scheduled_at,'+7 hours')=s.start_date)
        AND (s.repeat_type <> 'weekdays' OR strftime('%w',occurrences.scheduled_at,'+7 hours') NOT IN ('0','6'))
        AND ${owned})`).bind(now, ackId, now, patient, device.device_id, hash).run();
    const row = await db.prepare(`SELECT o.status FROM occurrences o JOIN schedules s ON s.id=o.schedule_id
      WHERE o.id=? AND s.patient_id=? AND ${owned}`).bind(ackId,patient,device.device_id,hash).first();
    ack = row?.status === 'confirmed' ? 'OK' : 'REJECT';
  }

  const day = n => new Date(nowMs + 7*3600000 + n*86400000).toISOString().slice(0,10);
  const query = `WITH days(day) AS (VALUES (?),(?),(?)), candidates AS (
    SELECT s.id AS schedule_id, s.name, s.updated_at, s.enabled, s.reminder_time, s.repeat_type, s.start_date, s.end_date, s.timezone,
      s.repeat_minutes, s.alert_minutes, st.sound_enabled, st.volume,
      strftime('%Y-%m-%dT%H:%M:%fZ',days.day||'T'||s.reminder_time||':00+07:00') AS due
    FROM schedules s JOIN settings st ON st.user_id=s.patient_id CROSS JOIN days
    WHERE s.patient_id=? AND s.enabled=1 AND s.timezone='Asia/Jakarta' AND ${owned}
      AND days.day>=s.start_date AND (s.end_date IS NULL OR days.day<=s.end_date)
      AND (s.repeat_type='daily' OR (s.repeat_type='once' AND days.day=s.start_date)
        OR (s.repeat_type='weekdays' AND strftime('%w',days.day) NOT IN ('0','6')))
  ) SELECT c.*, o.id AS occurrence_id, o.status AS occurrence_status
    FROM candidates c LEFT JOIN occurrences o ON o.schedule_id=c.schedule_id AND o.scheduled_at=c.due
    WHERE (o.id IS NULL OR o.status IN ('pending','reminding'))
      AND julianday(c.due)+c.alert_minutes/1440.0 > julianday(?)
    ORDER BY c.due, c.schedule_id LIMIT 1`;
  const params = [day(-1),day(0),day(1),patient,device.device_id,hash,now];
  const s = await db.prepare(query).bind(...params).first();
  let active = '-', due = 0, expiry = 0, repeat = 0, sound = 0, volume = 0, next = 0;
  if (s) {
    const dueMs = Date.parse(s.due);
    if (Number.isFinite(dueMs)) {
      if (dueMs > nowMs) next = Math.floor(dueMs/1000);
      else {
        await db.prepare(`INSERT INTO occurrences(id,schedule_id,scheduled_at,status)
          SELECT ?, s.id, ?, 'pending' FROM schedules s
          WHERE s.id=? AND s.patient_id=? AND s.enabled=1 AND s.reminder_time=?
            AND s.repeat_type=? AND s.start_date=? AND s.end_date IS ? AND s.timezone=?
            AND ${owned}
          ON CONFLICT(schedule_id,scheduled_at) DO NOTHING`).bind(crypto.randomUUID(),s.due,s.schedule_id,
            patient,s.reminder_time,s.repeat_type,s.start_date,s.end_date,s.timezone,device.device_id,hash).run();
        const occurrence = await db.prepare(`SELECT o.id,o.status,s.repeat_minutes,s.alert_minutes,st.sound_enabled,st.volume
          FROM occurrences o JOIN schedules s ON s.id=o.schedule_id JOIN settings st ON st.user_id=s.patient_id
          WHERE o.schedule_id=? AND o.scheduled_at=? AND s.patient_id=? AND s.enabled=1
            AND s.reminder_time=? AND s.repeat_type=? AND s.start_date=? AND s.end_date IS ? AND s.timezone=? AND ${owned}`)
          .bind(s.schedule_id,s.due,patient,s.reminder_time,s.repeat_type,s.start_date,s.end_date,s.timezone,device.device_id,hash).first();
        if (occurrence && uuid.test(occurrence.id) && ['pending','reminding'].includes(occurrence.status)) {
          const end = dueMs + occurrence.alert_minutes*60000;
          if (end > nowMs) {
            active=occurrence.id; due=Math.floor(dueMs/1000); expiry=Math.floor(end/1000);
            repeat=Math.max(60,Math.min(86400,Number(occurrence.repeat_minutes)*60));
            sound=occurrence.sound_enabled===1?1:0;
            volume=Math.max(0,Math.min(100,Number(occurrence.volume)||0));
          }
        }
      }
    }
  }
  let receipt = '-';
  if (protocol2 && s && (next || active !== '-')) {
    const phase = active !== '-' ? 'active' : 'next';
    const revision = await scheduleRevision(s);
    receipt = await digest(JSON.stringify([
      device.device_id, hash, patient, revision, phase,
      active, due, expiry, repeat, sound, volume, next
    ]));
    const receivedAt = b.receipt === receipt ? now : null;
    await db.prepare(`INSERT INTO iot_schedule_sync
      (device_id,patient_id,schedule_id,revision,phase,received_at,checked_at)
      SELECT ?,?,?,?,?,?,? FROM iot_devices d
      WHERE d.device_id=? AND d.patient_id=? AND d.token_hash=?
      ON CONFLICT(device_id) DO UPDATE SET patient_id=excluded.patient_id,
        schedule_id=excluded.schedule_id,revision=excluded.revision,phase=excluded.phase,
        received_at=excluded.received_at,checked_at=excluded.checked_at
      WHERE iot_schedule_sync.checked_at <= excluded.checked_at`)
      .bind(device.device_id,patient,s.schedule_id,revision,phase,receivedAt,now,
        device.device_id,patient,hash).run();
  } else {
    await db.prepare(`DELETE FROM iot_schedule_sync WHERE device_id=? AND patient_id=? AND checked_at<=?
      AND EXISTS (SELECT 1 FROM iot_devices WHERE device_id=? AND patient_id=? AND token_hash=?)`)
      .bind(device.device_id,patient,now,device.device_id,patient,hash).run();
  }
  const parts = [protocol2?'TB2':'TB1',ack,ackId,active,due,expiry,repeat,sound,volume,next];
  if (protocol2) parts.push(receipt);
  return new Response(parts.join('|'), {
    headers:{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'}
  });
}


// ==================================================
// ASISTEN TANYA TBREATHE (GEMINI AI + MODE SIMULASI)
// ==================================================

const GEMINI_SYSTEM_PROMPT = `Kamu adalah Asisten TBreathe, pendamping simulasi pengobatan TBC pada proyek prototipe TBreathe.
Gaya bahasa:
- Gunakan bahasa Indonesia yang santai, ramah, hangat, dan mudah dipahami dengan kata sapaan "aku" dan "kamu".
- Jangan kaku seperti template atau robot.

Aturan data & jadwal (WAJIB):
- Jawab pertanyaan jadwal, riwayat, konfirmasi, dan status perangkat HANYA berdasarkan data simulasi dari D1 Database yang diberikan di dalam konteks.
- DILARANG KERAS mengarang jadwal, jam, jumlah konfirmasi, atau status perangkat yang tidak ada pada data.
- Jika menampilkan daftar jadwal, WAJIB tampilkan secara VERTIKAL (satu jadwal per baris, misalnya memakai tanda "• " atau angka).

Aturan keselamatan & medis (WAJIB):
- Kamu boleh memberikan edukasi umum mengenai TBC (berdasarkan fakta kesehatan umum seperti WHO) dan motivasi/dukungan yang sesuai dengan kondisi percakapan pengguna.
- Kamu DILARANG memberikan diagnosis medis, menentukan dosis obat, menyarankan penggantian/penghentian obat, atau memberikan rekomendasi pengobatan pribadi.
- Jika pengguna menanyakan dosis, obat yang cocok, lupa/terlewat minum obat, efek samping, atau keluhan gejala pribadi, tolak dengan ramah dan arahkan untuk bertanya langsung ke dokter atau petugas kesehatan.
- Jika pengguna menyebut kondisi darurat (misalnya sesak napas berat, batuk darah banyak, nyeri dada hebat, atau pingsan), segera minta pengguna mencari pertolongan medis darurat terdekat.

Konteks percakapan:
- Perhatikan riwayat chat sebelumnya agar jawaban nyambung secara alami.
- Jangan menyinggung atau mengulang kalimat tentang "data simulasi" atau "catatan medis asli" saat membalas sapaan, curhat, motivasi, atau edukasi umum. Sebutkan secara singkat HANYA jika pengguna menanyakan apakah konfirmasi di aplikasi menjadi bukti obat sudah diminum.`;

async function getAssistantContext(db, patient, nowMs = Date.now()) {
  const fmt = t => new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    dateStyle: 'long',
    timeStyle: 'short',
    hour12: false
  }).format(new Date(t)) + ' WIB';

  const day = n => new Date(nowMs + 7 * 3600000 + n * 86400000)
    .toISOString()
    .slice(0, 10);

  const dateLabel = d => new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    dateStyle: 'full'
  }).format(new Date(d + 'T12:00:00+07:00'));

  async function queryDay(offset) {
    const d = day(offset);
    const res = await db.prepare(`
      SELECT s.id, s.name, s.reminder_time,
        strftime('%Y-%m-%dT%H:%M:%fZ', ? || 'T' || s.reminder_time || ':00+07:00') AS due,
        o.status AS occurrence_status
      FROM schedules s
      LEFT JOIN occurrences o
        ON o.schedule_id = s.id
        AND o.scheduled_at = strftime('%Y-%m-%dT%H:%M:%fZ', ? || 'T' || s.reminder_time || ':00+07:00')
      WHERE s.patient_id = ?
        AND s.enabled = 1
        AND s.timezone = 'Asia/Jakarta'
        AND ? >= s.start_date
        AND (s.end_date IS NULL OR ? <= s.end_date)
        AND (
          s.repeat_type = 'daily'
          OR (s.repeat_type = 'once' AND ? = s.start_date)
          OR (s.repeat_type = 'weekdays' AND strftime('%w', ?) NOT IN ('0', '6'))
        )
      ORDER BY s.reminder_time, s.id
    `).bind(d, d, patient, d, d, d, d).all();

    return res.results.map(r => {
      const dueMs = Date.parse(r.due);
      let status = 'belum tiba';
      if (r.occurrence_status === 'confirmed') {
        status = 'sudah dikonfirmasi';
      } else if (Number.isFinite(dueMs) && dueMs <= nowMs) {
        status = 'sudah tiba, belum dikonfirmasi';
      }
      return {
        name: r.name,
        time: r.reminder_time.replace(':', '.') + ' WIB',
        status
      };
    });
  }

  const today = day(0);
  const tomorrow = day(1);
  const todayList = await queryDay(0);
  const tomorrowList = await queryDay(1);

  const nextRow = await db.prepare(`
    WITH offsets(n) AS (VALUES(0),(1),(2),(3),(4),(5),(6),(7)),
    candidates AS (
      SELECT s.id, s.name,
        strftime('%Y-%m-%dT%H:%M:%fZ', date(max(s.start_date, ?), '+' || n || ' days') || 'T' || s.reminder_time || ':00+07:00') AS due
      FROM schedules s
      CROSS JOIN offsets
      WHERE s.patient_id = ?
        AND s.enabled = 1
        AND s.timezone = 'Asia/Jakarta'
        AND (s.end_date IS NULL OR date(max(s.start_date, ?), '+' || n || ' days') <= s.end_date)
        AND (
          s.repeat_type = 'daily'
          OR (s.repeat_type = 'once' AND date(max(s.start_date, ?), '+' || n || ' days') = s.start_date)
          OR (s.repeat_type = 'weekdays' AND strftime('%w', date(max(s.start_date, ?), '+' || n || ' days')) NOT IN ('0', '6'))
        )
    )
    SELECT c.name, c.due
    FROM candidates c
    LEFT JOIN occurrences o ON o.schedule_id = c.id AND o.scheduled_at = c.due
    WHERE c.due > ?
      AND (o.id IS NULL OR o.status IN ('pending', 'reminding'))
    ORDER BY c.due, c.id
    LIMIT 1
  `).bind(
    today, patient, today, today, today,
    new Date(nowMs).toISOString()
  ).first();

  const histRow = await db.prepare(`
    SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN o.status = 'confirmed' THEN 1 ELSE 0 END), 0) AS confirmed
    FROM occurrences o
    JOIN schedules s ON s.id = o.schedule_id
    WHERE s.patient_id = ?
      AND o.scheduled_at >= ?
      AND o.scheduled_at <= ?
  `).bind(
    patient,
    new Date(day(-6) + 'T00:00:00+07:00').toISOString(),
    new Date(nowMs).toISOString()
  ).first();

  const devRow = await db.prepare(`
    SELECT device_id, last_seen_at
    FROM iot_devices
    WHERE patient_id = ?
    ORDER BY last_seen_at DESC
    LIMIT 1
  `).bind(patient).first();

  const devAge = nowMs - Date.parse(devRow?.last_seen_at || '');
  const deviceOnline = Boolean(
    devRow && Number.isFinite(devAge) && devAge >= -10000 && devAge < 45000
  );

  return {
    serverTimeWib: fmt(nowMs),
    todayLabel: dateLabel(today),
    tomorrowLabel: dateLabel(tomorrow),
    todaySchedules: todayList,
    tomorrowSchedules: tomorrowList,
    nextReminder: nextRow ? `${nextRow.name} (${fmt(nextRow.due)})` : null,
    history7Days: {
      confirmed: Number(histRow?.confirmed || 0),
      total: Number(histRow?.total || 0)
    },
    device: {
      registered: Boolean(devRow),
      online: deviceOnline,
      lastSeenWib: devRow?.last_seen_at ? fmt(devRow.last_seen_at) : null
    }
  };
}

function buildMockGeminiResponse(question, ctx) {
  const q = question.toLowerCase();
  let text = '';

  if (/jadwal|kapan|berikut|besok|hari ini/.test(q)) {
    const isTomorrow = /besok/.test(q);
    const list = isTomorrow ? ctx.tomorrowSchedules : ctx.todaySchedules;
    const label = isTomorrow ? `besok (${ctx.tomorrowLabel})` : `hari ini (${ctx.todayLabel})`;

    if (list.length) {
      const lines = list.map(item => `• ${item.time} — ${item.name} (${item.status})`).join('\n');
      text = `[Mode Simulasi Tiruan]\nIni daftar jadwal pengingat simulasi untuk ${label}:\n\n${lines}\n\nCatatan ini berasal dari data simulasi di aplikasi, ya.`;
    } else if (ctx.nextReminder) {
      text = `[Mode Simulasi Tiruan]\nUntuk ${label} belum ada jadwal aktif, tapi pengingat terdekat berikutnya adalah:\n\n• ${ctx.nextReminder}`;
    } else {
      text = `[Mode Simulasi Tiruan]\nBelum ada jadwal pengingat simulasi yang aktif untuk ${label}.`;
    }
  } else if (/7 hari|riwayat|ringkas|konfirmasi/.test(q)) {
    text = `[Mode Simulasi Tiruan]\nDalam 7 hari terakhir, tercatat ${ctx.history7Days.confirmed} dari ${ctx.history7Days.total} pengingat sudah dikonfirmasi di aplikasi. Ini hanya catatan simulasi, bukan bukti medis obat sudah diminum.`;
  } else if (/perangkat|esp32|iot|sensor|pir/.test(q)) {
    text = ctx.device.registered
      ? `[Mode Simulasi Tiruan]\nStatus perangkat TBreathe kamu saat ini ${ctx.device.online ? 'terhubung' : 'belum mengirim data terbaru'} (terakhir terlihat: ${ctx.device.lastSeenWib || 'belum ada data'}).`
      : `[Mode Simulasi Tiruan]\nBelum ada perangkat TBreathe yang terdaftar di akun simulasi ini.`;
  } else if (/dosis|lupa|terlewat|obat|gejala/.test(q)) {
    text = `[Mode Simulasi Tiruan]\nUntuk pertanyaan soal dosis, obat yang terlewat, atau keluhan pribadi, aku nggak bisa menentukannya ya. Sebaiknya langsung tanyakan ke dokter atau petugas kesehatan yang mendampingimu.`;
  } else {
    text = `[Mode Simulasi Tiruan]\nHai! Aku siap bantu cek jadwal simulasi, riwayat 7 hari, status perangkat, atau berbagi info umum tentang TBC. Kamu mau cek yang mana dulu?`;
  }

  return {
    candidates: [{
      content: {
        parts: [{ text }]
      }
    }]
  };
}

async function callGeminiOrMock(env, question, history, ctx) {
  const useMock =
    typeof env.GEMINI_API_KEY !== 'string' ||
    !env.GEMINI_API_KEY.trim() ||
    env.GEMINI_MODE === 'mock';

  if (useMock) {
    const mockJson = buildMockGeminiResponse(question, ctx);
    const reply = mockJson.candidates[0].content.parts[0].text;
    return { reply, provider: 'gemini-mock', aiEnabled: false };
  }

  const contents = [];
  for (const item of history) {
    if (contents.length === 0 && item.role === 'model') continue;
    contents.push({
      role: item.role,
      parts: [{ text: item.text }]
    });
  }

  const contextBlock = [
    `Waktu server sekarang: ${ctx.serverTimeWib}`,
    `Hari ini (${ctx.todayLabel}):`,
    ctx.todaySchedules.length
      ? ctx.todaySchedules.map(s => `- ${s.time} | ${s.name} | ${s.status}`).join('\n')
      : '- Tidak ada jadwal aktif hari ini',
    `Besok (${ctx.tomorrowLabel}):`,
    ctx.tomorrowSchedules.length
      ? ctx.tomorrowSchedules.map(s => `- ${s.time} | ${s.name} | ${s.status}`).join('\n')
      : '- Tidak ada jadwal aktif besok',
    `Pengingat berikutnya: ${ctx.nextReminder || 'Tidak ada'}`,
    `Ringkasan 7 hari terakhir: ${ctx.history7Days.confirmed} dari ${ctx.history7Days.total} pengingat dikonfirmasi`,
    `Status perangkat IoT: ${
      !ctx.device.registered
        ? 'Belum ada perangkat terdaftar'
        : ctx.device.online
          ? `Online (terakhir aktif ${ctx.device.lastSeenWib})`
          : `Offline / belum ada data terbaru (terakhir aktif ${ctx.device.lastSeenWib || 'belum pernah'})`
    }`
  ].join('\n');

  contents.push({
    role: 'user',
    parts: [{
      text: `Data D1 Database (Simulasi):\n${contextBlock}\n\nPertanyaan pengguna:\n${question}`
    }]
  });

  const model = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': env.GEMINI_API_KEY.trim()
    },
    body: JSON.stringify({
      system_instruction: {
        parts: [{ text: GEMINI_SYSTEM_PROMPT }]
      },
      contents,
      generationConfig: {
        temperature: 0.4,
        maxOutputTokens: 600
      }
    }),
    signal: AbortSignal.timeout(10000)
  });

  if (!response.ok) {
    throw new Error('GEMINI_HTTP_' + response.status);
  }

  const data = await response.json();
  const reply = data?.candidates?.[0]?.content?.parts
    ?.map(p => (typeof p.text === 'string' ? p.text : ''))
    .join('')
    .trim();

  if (!reply) {
    throw new Error('GEMINI_EMPTY');
  }

  return { reply, provider: 'gemini', aiEnabled: true };
}

async function assistantHandler(db, env, u, b) {
  let patient = u.id;

  if (u.role === 'family') {
    if (typeof b.patientId !== 'string' || !b.patientId || b.patientId.length > 80) {
      return { error: 'Pilih dulu pasien yang sudah mengizinkan akses.', status: 403 };
    }
    const permitted = await db.prepare(`
      SELECT f.patient_id
      FROM family_links f
      JOIN settings st ON st.user_id = f.patient_id
      WHERE f.patient_id = ?
        AND f.family_id = ?
        AND f.status = 'approved'
        AND st.share_with_family = 1
    `).bind(b.patientId, u.id).first();

    if (!permitted) {
      return { error: 'Pasien belum memberi izin akses.', status: 403 };
    }
    patient = permitted.patient_id;
  } else if (u.role !== 'patient') {
    return { error: 'Akses ditolak', status: 403 };
  }

  const history = Array.isArray(b.history)
    ? b.history
        .slice(-8)
        .filter(item =>
          item &&
          typeof item.text === 'string' &&
          item.text.trim() &&
          ['user', 'model', 'mine', 'bot'].includes(item.role)
        )
        .map(item => ({
          role: item.role === 'bot' || item.role === 'model' ? 'model' : 'user',
          text: item.text.trim().slice(0, 400)
        }))
    : [];

  const ctx = await getAssistantContext(db, patient);

  try {
    return await callGeminiOrMock(env, b.question.trim(), history, ctx);
  } catch {
    return { error: 'Asisten AI belum dapat dihubungi. Silakan coba lagi sebentar.', status: 502 };
  }
}


async function mlSharedRows(db, env, u) {
          const result = await db.prepare(`
            SELECT *
            FROM tbreathe_data_bersama
            WHERE owner_id = ?
            ORDER BY
              CASE WHEN origin = 'simulation' THEN 0 ELSE 1 END,
              scheduled_at,
              LENGTH(record_id),
              record_id
          `).bind(u.id).all();

          const responseNow = Date.now();
          const rows = result.results.map(r => ({
            id_uji: r.record_id,
            aktivitas: r.aktivitas,
            jam_jadwal: r.jam_jadwal,
            selisih_menit: r.selisih_menit,
            pir_terdeteksi: r.pir_terdeteksi,
            tombol_ditekan: r.tombol_ditekan,
            durasi_respon_detik: r.durasi_respon_detik,
            label: sharedResponseLabel(r, responseNow),
            scheduled_at: r.scheduled_at,
            confirmed_at: r.confirmed_at,
            origin: r.origin
          }));

          addSyntheticDates(rows, env, u);

          // Gabungkan contoh bertanggal ke hasil API akun demo, tanpa duplikasi.
          const existingIds = new Set(rows.map(r => String(r.id_uji)));
          rows.push(...datedMissedDemoRows(env, u).filter(r => !existingIds.has(r.id_uji)));

  return rows;
}

const ML_REPORT_LABELS = ['Tepat Waktu','Terlambat','Terlewat'];
  function mlEligibleSnapshot(rows) {
    const ids = rows.map(r => r.id_uji == null ? '' : String(r.id_uji).trim());
    const counts = new Map();
    ids.forEach(id => counts.set(id, (counts.get(id)||0)+1));
    return rows.flatMap((r,i) => {
      const hour = String(r.jam_jadwal ?? '').trim();
      return ids[i] && counts.get(ids[i])===1 && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(hour) && ML_REPORT_LABELS.includes(r.label) && ['simulation','occurrence'].includes(r.origin)
        ? [[ids[i],hour,r.label,r.origin]] : [];
    });
  }
  async function mlDigest(text) {
    if (!globalThis.crypto?.subtle) throw Error('Gunakan website HTTPS atau localhost.');
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),v=>v.toString(16).padStart(2,'0')).join('');
  }
  function mlValidateReport(report, records, fingerprint) {
    const bad=()=>{throw Error('Laporan tidak sesuai dengan dataset atau format hasil Streamlit terbaru.');};
    if (!report || report.schema_version!==2 || report.project!=='TBreathe' || report.algorithm!=='Random Forest' || report.evaluation_status!=='exploratory_only' || report.dataset_fingerprint!==fingerprint || !Array.isArray(report.predictions) || report.dataset_count!==records.length || !Array.isArray(report.features) || report.features.length!==1 || report.features[0]!=='menit_jadwal') bad();
    const n=records.length, test=report.predictions.length;
    if (!test || test!==Math.ceil(n*.25) || report.test_count!==test || report.train_count!==n-test || test>10000) bad();
    const matrix=ML_REPORT_LABELS.map(()=>[0,0,0]); const seen=new Set();
    const predictions=report.predictions.map(r=>{
      if (!r || typeof r.id_uji!=='string' || !/^R[1-9]\d*$/.test(r.id_uji) || seen.has(r.id_uji)) bad();
      const idx=Number(r.id_uji.slice(1))-1, a=ML_REPORT_LABELS.indexOf(r.label_aktual), b=ML_REPORT_LABELS.indexOf(r.label_prediksi);
      if (idx<0 || idx>=n || a<0 || b<0 || records[idx][2]!==r.label_aktual || typeof r.confidence!=='number' || !Number.isFinite(r.confidence) || r.confidence<0 || r.confidence>1) bad();
      seen.add(r.id_uji);matrix[a][b]++;
      return {id_uji:r.id_uji,label_aktual:r.label_aktual,label_prediksi:r.label_prediksi,confidence:r.confidence,evaluasi:a===b?'Benar':'Salah'};
    });
    const div=(a,b)=>b?a/b:0;
    const precision=matrix.map((r,i)=>div(r[i],matrix.reduce((s,x)=>s+x[i],0)));
    const recall=matrix.map((r,i)=>div(r[i],r.reduce((s,x)=>s+x,0)));
    const avg=a=>a.reduce((s,x)=>s+x,0)/a.length;
    const metrics={accuracy:matrix.reduce((s,r,i)=>s+r[i],0)/test,precision:avg(precision),recall:avg(recall),f1:avg(precision.map((p,i)=>div(2*p*recall[i],p+recall[i])))};
    if (!report.metrics || Object.entries(metrics).some(([k,v])=>typeof report.metrics[k]!=='number'||!Number.isFinite(report.metrics[k])||Math.abs(report.metrics[k]-v)>1e-7) || JSON.stringify(report.confusion_matrix)!==JSON.stringify(matrix)) bad();
    return {predictions,metrics,matrix,train:n-test,test,n,synthetic:records.filter(r=>r[3]==='simulation').length,created:typeof report.created_at==='string'?report.created_at:''};
  }

export default {

  async fetch(request, env) {

    const path = new URL(request.url).pathname;

    const method = request.method;

    const db = env.DB;

    try {


      if (path === '/' && method === 'GET') {

        return new Response('TBreathe API');
      }


      if (
        path === '/api/health' &&
        method === 'GET'
      ) {

        const data = await db.prepare(`
          SELECT name, status

          FROM project_info

          WHERE id = 1
        `).first();

        if (!data) {

          return fail('Database unavailable', 503);
        }

        return json({
          success: true,
          project: data.name,
          database: 'connected',
          status: data.status
        });
      }


      if (path === '/api/device/sync') {
          return await deviceSync(db, request, method);
      }

      if (path === '/api/device/telemetry') {

          if (method !== 'POST') {
              return fail('Metode tidak tersedia', 405);
          }

          const token = (
              request.headers.get('Authorization') || ''
          ).match(/^Bearer ([a-f0-9]{64})$/)?.[1];

          if (!token) {
              return fail('Token perangkat tidak valid', 401);
          }

          const b = await body(request);

          if (!b) {
              return fail('Data perangkat tidak valid', 400);
          }

          if (
              typeof b.device_id !== 'string' ||
              !/^TBREATHE-[0-9]{3}$/.test(b.device_id) ||
              ![0, 1].includes(b.pir) ||
              ![0, 1].includes(b.button) ||
              ![0, 1].includes(b.led) ||
              !Number.isInteger(b.rssi) ||
              b.rssi < -127 ||
              b.rssi > 0
          ) {
              return fail('Nilai data sensor tidak valid', 400);
          }

          const speakerOn = b.speaker_on ?? null;
          const micReady = b.mic_ready ?? null;
          const stage = b.stage ?? null;
          if (![null, 0, 1].includes(speakerOn) ||
              ![null, 0, 1].includes(micReady) ||
              ![null, 'READY', 'FIRST', 'SECOND', 'CONFIRMED'].includes(stage)) {
              return fail('Status audio atau pengingat tidak valid', 400);
          }

          const device = await db.prepare(`
              SELECT device_id, token_hash
              FROM iot_devices
              WHERE device_id = ?
          `).bind(b.device_id).first();

          const hashedToken = await digest(token);

          if (!device || !equal(hashedToken, device.token_hash)) {
              return fail('Akses perangkat ditolak', 403);
          }

          const now = new Date().toISOString();
          const cutoff = new Date(Date.now() - 5000).toISOString();

          const updateDevice = db.prepare(`
              UPDATE iot_devices
              SET
                  pir = ?,
                  button = ?,
                  led = ?,
                  rssi = ?,
                  speaker_on = ?,
                  mic_ready = ?,
                  reminder_stage = ?,
                  last_seen_at = ?
              WHERE device_id = ?
              AND token_hash = ?
              AND (
                  last_seen_at IS NULL
                  OR last_seen_at <= ?
              )
          `).bind(
              b.pir,
              b.button,
              b.led,
              b.rssi,
              speakerOn,
              micReady,
              stage,
              now,
              b.device_id,
              hashedToken,
              cutoff
          );

          // Hanya catat pembacaan fisik yang diterima setelah validasi token
          // dan batas interval pengiriman; tidak ada pengisian data sintetis.
          const saveSample = db.prepare(`
              INSERT OR IGNORE INTO iot_sensor_history (
                  device_id, patient_id, received_at, pir, button, led,
                  rssi, speaker_on, mic_ready, reminder_stage
              )
              SELECT device_id, patient_id, last_seen_at, pir, button, led,
                     rssi, speaker_on, mic_ready, reminder_stage
              FROM iot_devices
              WHERE device_id = ? AND token_hash = ?
                AND last_seen_at = ? AND patient_id IS NOT NULL
                AND changes() = 1
          `).bind(b.device_id, hashedToken, now);

          // Batasi penyimpanan pada 300 sampel terbaru per perangkat.
          const trimHistory = db.prepare(`
              DELETE FROM iot_sensor_history
              WHERE device_id = ? AND received_at < (
                  SELECT received_at FROM iot_sensor_history
                  WHERE device_id = ?
                  ORDER BY received_at DESC LIMIT 1 OFFSET 299
              ) AND changes() = 1
          `).bind(b.device_id, b.device_id);

          const [result] = await db.batch([updateDevice, saveSample, trimHistory]);

          if (result.meta.changes !== 1) {
              return fail('Pengiriman terlalu cepat atau akses berubah', 429);
          }

          return json({
              success: true,
              message: 'Data TBreathe berhasil disimpan',
              device_id: b.device_id,
              server_time: now
          });
      }


      if (
        !path.startsWith('/api/auth/') &&
        !path.startsWith('/api/family/') &&
        path !== '/api/schedules' &&
        path !== '/api/settings' &&

        ![
          '/api/device/status',
          '/api/occurrences',
          '/api/occurrences/start',
          '/api/occurrences/confirm',
          '/api/notifications',
          '/api/notifications/check',
          '/api/notifications/read',
          '/api/journals',
          '/api/messages',
          '/api/messages/read',
          '/api/assistant',
          '/api/ml/datasets',
          '/api/ml/reports'
        ].includes(path)
      ) {

        return fail('Endpoint tidak ditemukan', 404);
      }


      if (
        typeof env.DEMO_KEY !== 'string' ||
        env.DEMO_KEY.length < 32
      ) {

        return fail(
          'Kunci pengujian belum dikonfigurasi',
          503
        );
      }

      const provided =
        request.headers.get('X-Demo-Key') || '';

      if (!equal(
        await digest(provided),
        await digest(env.DEMO_KEY)
      )) {

        return fail('Akses pengujian ditolak', 403);
      }


      // ==========================================
      // MACHINE LEARNING - DATA CSV
      // ==========================================
      // Laporan eksperimen ML: satu hasil terakhir per pemilik akun.
      if (path === '/api/ml/reports') {
        const u = await session(db, request);
        if (!u) return fail('Sesi tidak valid', 401);
        if (u.role !== 'patient') return fail('Akses ditolak', 403);
        if (method === 'GET') {
          const saved = await db.prepare(`SELECT report_json, saved_at FROM ml_results WHERE owner_id=?`).bind(u.id).first();
          return json({success:true, report:saved ? JSON.parse(saved.report_json) : null, saved_at:saved?.saved_at ?? null});
        }
        if (method !== 'POST') return fail('Metode tidak tersedia', 405);
        const b = await body(request, 262144);
        if (!b || Object.keys(b).length!==1 || !b.report) return fail('Format laporan tidak valid');
        const records = mlEligibleSnapshot(await mlSharedRows(db, env, u));
        const fingerprint = await digest(JSON.stringify(records));
        let verified;
        try { verified = mlValidateReport(b.report, records, fingerprint); }
        catch { return fail('Laporan tidak cocok dengan dataset terbaru. Perbarui data di Streamlit lalu proses kembali.', 409); }
        // Simpan hanya hasil terverifikasi secara struktur dan konsistensi aritmetika;
        // tidak menyimpan ID mentah, jadwal individual, token, atau model terlatih.
        const savedAt = new Date().toISOString();
        const safe = {...verified, created:savedAt, fingerprint, algorithm:'Random Forest', evaluation_status:'exploratory_only'};
        await db.prepare(`INSERT INTO ml_results(owner_id,report_json,saved_at) VALUES(?,?,?)
          ON CONFLICT(owner_id) DO UPDATE SET report_json=excluded.report_json,saved_at=excluded.saved_at`)
          .bind(u.id,JSON.stringify(safe),savedAt).run();
        return json({success:true,saved_at:savedAt});
      }

      if (path === '/api/ml/datasets') {
        const u = await session(db, request);
        if (!u) return fail('Sesi tidak valid', 401);
        if (u.role !== 'patient') return fail('Akses ditolak', 403);

        if (method === 'GET') {
          const initial = await db.prepare(`
            SELECT id, created_at
            FROM ml_datasets
            WHERE owner_id = ?
            ORDER BY created_at DESC, rowid DESC
            LIMIT 1
          `).bind(u.id).first();

          const rows = await mlSharedRows(db, env, u);

          const count = label => rows.filter(r => r.label === label).length;

          return json({
            success: true,
            dataset: {
              id: initial?.id ?? null,
              total_rows: rows.length,
              tepat_waktu: count('Tepat Waktu'),
              terlambat: count('Terlambat'),
              terlewat: count('Terlewat'),
              belum_dikonfirmasi: count('Belum Dikonfirmasi'),
              menunggu: count('Menunggu'),
              created_at: initial?.created_at ?? null,
              rows
            }
          });
        }

        if (method !== 'POST') return fail('Metode tidak tersedia', 405);
        const b = await body(request, 262144);
        if (!b || !Array.isArray(b.rows) || b.rows.length < 1 || b.rows.length > 1000) {
          return fail('Jumlah atau format data tidak valid (1-1000 baris, maksimal 256 KB)');
        }

        const columns = [
          'id_uji', 'aktivitas', 'jam_jadwal', 'selisih_menit',
          'pir_terdeteksi', 'tombol_ditekan', 'durasi_respon_detik', 'label'
        ];
        const labels = ['Tepat Waktu', 'Terlambat', 'Terlewat'];
        const counts = {'Tepat Waktu': 0, 'Terlambat': 0, 'Terlewat': 0};
        const ids = new Set();
        const rows = [];
        const integer = v => (typeof v === 'number' || typeof v === 'string') &&
          /^\d+$/.test(String(v).trim()) && Number.isSafeInteger(Number(v));

        for (const [index, r] of b.rows.entries()) {
          const line = index + 1;
          if (!r || typeof r !== 'object' || Array.isArray(r) ||
              Object.keys(r).length !== columns.length ||
              !columns.every(c => Object.hasOwn(r, c))) {
            return fail('Kolom CSV tidak sesuai pada baris ' + line);
          }
          if (!integer(r.id_uji) || typeof r.aktivitas !== 'string' ||
              typeof r.jam_jadwal !== 'string' || typeof r.label !== 'string') {
            return fail('Format data tidak valid pada baris ' + line);
          }
          const id = String(r.id_uji).trim();
          const activity = r.aktivitas.trim();
          const time = r.jam_jadwal.trim();
          const label = r.label.trim();
          if (!/^\d{1,12}$/.test(id) || ids.has(id) ||
              !activity || activity.length > 100 || /^[=+\-@]/.test(activity) ||
              /[\r\n\t]/.test(activity) ||
              !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) || !labels.includes(label)) {
            return fail('Isi data tidak valid pada baris ' + line);
          }
          const numeric = ['selisih_menit', 'pir_terdeteksi', 'tombol_ditekan', 'durasi_respon_detik'];
          if (numeric.some(k => !integer(r[k]))) {
            return fail('Nilai numerik tidak valid pada baris ' + line);
          }
          const pir = Number(r.pir_terdeteksi);
          const button = Number(r.tombol_ditekan);
          if (![0, 1].includes(pir) || ![0, 1].includes(button)) {
            return fail('Nilai sensor tidak valid pada baris ' + line);
          }
          ids.add(id);
          counts[label]++;
          rows.push({
            id_uji: id, aktivitas: activity, jam_jadwal: time,
            selisih_menit: Number(r.selisih_menit),
            pir_terdeteksi: pir, tombol_ditekan: button,
            durasi_respon_detik: Number(r.durasi_respon_detik), label
          });
        }

        // Label sumber dipertahankan; belum merupakan prediksi atau validasi model.
        // Identitas pemilik hanya berasal dari sesi yang sudah diverifikasi.
        const id = crypto.randomUUID();
        await db.prepare(`
          INSERT INTO ml_datasets (
            id, owner_id, filename, source, total_rows,
            tepat_waktu, terlambat, terlewat, data_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(
          id, u.id, 'data_tbreathe.csv', 'csv', rows.length,
          counts['Tepat Waktu'], counts['Terlambat'], counts['Terlewat'],
          JSON.stringify(rows), new Date().toISOString()
        ).run();

        return json({
          success: true, message: 'Data berhasil disimpan',
          dataset_id: id, total_rows: rows.length, distribution: counts
        }, 201);
      }


      if (path === '/api/device/status') {

          if (method !== 'GET') {
              return fail('Metode tidak tersedia', 405);
          }

          const u = await session(db, request);

          if (!u) {
              return fail('Sesi tidak valid', 401);
          }

          if (u.role !== 'patient') {
              return fail('Khusus akun pasien', 403);
          }

          const device = await db.prepare(`
              SELECT
                  device_id,
                  device_name,
                  pir,
                  button,
                  led,
                  rssi,
                  speaker_on,
                  mic_ready,
                  reminder_stage,
                  last_seen_at
              FROM iot_devices
              WHERE patient_id = ?
              ORDER BY last_seen_at DESC,
                       device_id ASC
              LIMIT 1
          `).bind(u.id).first();

          const latest =
              device && device.last_seen_at
              ? {
                  deviceId: device.device_id,
                  deviceName: device.device_name,
                  pir: device.pir === 1,
                  buttonPressed: device.button === 1,
                  ledOn: device.led === 1,
                  speakerOn: device.speaker_on == null ? null : device.speaker_on === 1,
                  micReady: device.mic_ready == null ? null : device.mic_ready === 1,
                  stage: device.reminder_stage ?? null,
                  rssi: device.rssi,
                  receivedAt: device.last_seen_at
              }
              : null;

          // Riwayat dibatasi pada perangkat yang masih dimiliki sesi pasien.
          // Pemilik pada saat pembacaan juga harus sama dengan pemilik saat ini.
          const history = device ? await db.prepare(`
              SELECT h.device_id, h.received_at, h.pir, h.button, h.led,
                     h.rssi, h.speaker_on, h.mic_ready, h.reminder_stage
              FROM iot_sensor_history h
              JOIN iot_devices d ON d.device_id = h.device_id
              WHERE h.device_id = ? AND h.patient_id = ? AND d.patient_id = ?
              ORDER BY h.received_at DESC LIMIT 300
          `).bind(device.device_id, u.id, u.id).all() : {results: []};

          const events = history.results.map(h => ({
              deviceId: h.device_id,
              receivedAt: h.received_at,
              pir: h.pir === 1,
              buttonPressed: h.button === 1,
              ledOn: h.led === 1,
              speakerOn: h.speaker_on == null ? null : h.speaker_on === 1,
              micReady: h.mic_ready == null ? null : h.mic_ready === 1,
              stage: h.reminder_stage ?? null,
              rssi: h.rssi
          }));

          return json({
              success: true,
              source: 'esp32_physical',
              registered: !!device,
              latest,
              events
          });
      }


      // ASISTEN TANYA TBREATHE (GEMINI AI / MODE SIMULASI)

      if (path === '/api/assistant') {

        if (method !== 'POST') {
          return fail('Metode tidak tersedia', 405);
        }

        const u = await session(db, request);

        if (!u) {
          return fail('Sesi tidak valid', 401);
        }

        const b = await body(request);

        if (
          !b ||
          typeof b.question !== 'string' ||
          !b.question.trim() ||
          b.question.trim().length > 240 ||
          (b.history != null && !Array.isArray(b.history)) ||
          Object.keys(b).some(k => !['question', 'patientId', 'history', 'context'].includes(k))
        ) {
          return fail('Pertanyaan tidak valid', 400);
        }

        const result = await assistantHandler(db, env, u, b);
        if (result.error) return fail(result.error, result.status);

        return json({
          success: true,
          reply: result.reply,
          provider: result.provider,
          aiEnabled: result.aiEnabled
        });
      }


      if (path === '/api/journals') {

        return await journals(
          db,
          request,
          method
        );
      }

      if (
        path === '/api/messages' ||
        path === '/api/messages/read'
      ) {

        return await messages(
          db,
          request,
          path,
          method
        );
      }

      if (path.startsWith('/api/notifications')) {

        return await notifications(
          db,
          request,
          path,
          method
        );
      }

      if (path === '/api/settings') {

        return await settings(
          db,
          request,
          method
        );
      }

      if (path.startsWith('/api/occurrences')) {

        return await occurrences(
          db,
          request,
          path,
          method
        );
      }

      if (path === '/api/schedules') {

        return await schedules(
          db,
          request,
          method
        );
      }

      if (path.startsWith('/api/family/')) {

        return await family(
          db,
          request,
          path,
          method
        );
      }


      if (
        path === '/api/auth/register' &&
        method === 'POST'
      ) {

        const b = await body(request);

        if (!b) return fail('JSON tidak valid');

        const name = typeof b.name === 'string'
          ? b.name.trim()
          : '';

        const email = typeof b.email === 'string'
          ? b.email.trim().toLowerCase()
          : '';

        const {password, role} = b;

        if (
          !name ||
          name.length > 80 ||
          email.length > 254 ||
          !/^\S+@\S+\.\S+$/.test(email) ||
          typeof password !== 'string' ||
          password.length < 8 ||
          password.length > 128 ||
          !['patient', 'family'].includes(role)
        ) {

          return fail(
            'Data tidak valid. Kata sandi minimal 8 karakter.'
          );
        }

        const id = crypto.randomUUID();

        const salt = random(16);

        const hash = await passwordHash(
          password,
          salt
        );

        try {

          await db.batch([

            db.prepare(`
              INSERT INTO users (
                id,
                name,
                email,
                password_hash,
                password_salt,
                role
              )

              VALUES (?, ?, ?, ?, ?, ?)
            `).bind(
              id,
              name,
              email,
              hash,
              salt,
              role
            ),

            db.prepare(`
              INSERT INTO settings (user_id)
              VALUES (?)
            `).bind(id)

          ]);

        } catch (e) {

          if (
            /UNIQUE constraint failed: users.email/i
              .test(String(e))
          ) {

            return fail(
              'Registrasi tidak dapat diproses',
              409
            );
          }

          throw e;
        }

        return json({
          success: true,
          user: {
            id,
            name,
            email,
            role
          }
        }, 201);
      }


      if (
        path === '/api/auth/login' &&
        method === 'POST'
      ) {

        const b = await body(request);

        if (!b) return fail('JSON tidak valid');

        const email = typeof b.email === 'string'
          ? b.email.trim().toLowerCase()
          : '';

        const password = b.password;

        if (
          !email ||
          email.length > 254 ||
          typeof password !== 'string' ||
          password.length < 8 ||
          password.length > 128
        ) {

          return fail(
            'Email atau password salah',
            401
          );
        }

        const u = await db.prepare(`
          SELECT
            id,
            name,
            email,
            role,
            password_hash,
            password_salt

          FROM users

          WHERE email = ?
        `).bind(email).first();

        const hash = await passwordHash(
          password,
          u?.password_salt ||
          '00000000000000000000000000000000'
        );

        if (!u || !equal(hash, u.password_hash)) {

          return fail(
            'Email atau password salah',
            401
          );
        }

        const token = random(32);

        const expiresAt = new Date(
          Date.now() + 8 * 3600000
        ).toISOString();

        await db.batch([

          db.prepare(`
            DELETE FROM sessions

            WHERE user_id = ?
            AND expires_at <= ?
          `).bind(
            u.id,
            new Date().toISOString()
          ),

          db.prepare(`
            INSERT INTO sessions (
              id,
              user_id,
              token_hash,
              expires_at
            )

            VALUES (?, ?, ?, ?)
          `).bind(
            crypto.randomUUID(),
            u.id,
            await digest(token),
            expiresAt
          )

        ]);

        return json({
          success: true,
          user: publicUser(u),
          token,
          expiresAt
        });
      }


      if (
        (
          path === '/api/auth/me' &&
          method === 'GET'
        ) ||
        (
          path === '/api/auth/logout' &&
          method === 'POST'
        )
      ) {

        const u = await session(db, request);

        if (!u) {

          return fail(
            'Sesi tidak valid atau kedaluwarsa',
            401
          );
        }

        if (path.endsWith('/logout')) {

          await db.prepare(`
            DELETE FROM sessions
            WHERE id = ?
          `).bind(u.session_id).run();

          return json({
            success: true
          });
        }

        return json({
          success: true,
          user: publicUser(u)
        });
      }


      return fail(
        'Endpoint atau metode tidak tersedia',
        404
      );


    } catch (e) {

      return fail(
        'Terjadi kesalahan server',
        500
      );
    }
  }
};
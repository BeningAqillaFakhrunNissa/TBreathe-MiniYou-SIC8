
/* TBreathe - prototipe privat, data simulasi saja. */

(async () => {

  'use strict';

  let account;

  try {
    account = await TBAuth.restore();
  } catch {
    return;
  }

  if (!account) {
    location.replace('login.html');
    return;
  }

  const mode = account.role;
  const shell = document.querySelector('.app-shell');

  shell.dataset.account = 'true';

  document.querySelector('#logout').onclick =
    () => TBAuth.logout();

  let currentView = mode === 'family' ? 'family' : 'home';

  let editId = '';
  let patientId = '';
  let invitation = null;
  let links = [];

  let chats = [{
    role: 'bot',
    text: 'Hai! Aku asisten TBreathe. Kamu bisa tanya soal jadwal pengingat simulasi, riwayat konfirmasi, status perangkat, atau info umum seputar TBC.'
  }];

  let assistantBusy = false;

  const DEFAULT = {
    schedules: [],
    occurrences: {},
    records: [],
    journals: [],
    support: [],
    notifications: [],
    consent: false,
    voiceEnabled: false,
    volume: 60,
    familyNotifications: false,
    report: null
  };

  const fresh = () => JSON.parse(JSON.stringify(DEFAULT));

  let state = fresh();
  let busy = false;
  let ready = false;
  let schedulePending = false;
  let polling = null;
  let occurrenceRowsCache = [];

  const spoken = new Set();


  // ============================================
  // KONEKSI API CLOUDFLARE
  // ============================================

  async function api(route, method = 'GET', data = null, id = '') {

    const q = new URLSearchParams({route});

    if (id) {
      q.set('patientId', id);
    }

    const headers = {
      Accept: 'application/json',
      Authorization: 'Bearer ' + TBAuth.token()
    };

    const options = {
      method,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(15000)
    };

    if (data !== null) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(data);
    }

    const r = await fetch(
      '/.netlify/functions/tbreathe?' + q,
      options
    );

    const d = await r.json();

    if (r.status === 401) {
      TBAuth.clear();
      location.replace('login.html');
      throw Error('Sesi berakhir.');
    }

    if (!r.ok || d.success !== true) {
      const err = Error(d.message || 'Permintaan gagal.');
      err.status = r.status;
      throw err;
    }

    return d;
  }


  // ============================================
  // PENGATURAN DASAR
  // ============================================

  const root = document.querySelector('#view-root');
  const insight = document.querySelector('#insight-root');

  const icons = name =>
    `<svg class="icon" aria-hidden="true">
      <use href="#i-${name}"/>
    </svg>`;

  const names = {
    home: 'Ringkasan hari ini',
    schedule: 'Jadwal pengobatan',
    activity: 'Riwayat aktivitas',
    monitor: 'Monitoring perangkat',
    ml: 'Analisis Machine Learning',
    journal: 'Jurnal gejala',
    education: 'Edukasi TBC',
    assistant: 'Tanya TBreathe',
    family: 'Pendamping keluarga',
    settings: 'Pengaturan'
  };

  const escapeHTML = value =>
    String(value ?? '').replace(
      /[&<>"']/g,
      ch => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
      })[ch]
    );

  const pad = n => String(n).padStart(2, '0');

  const WIB = 'Asia/Jakarta';

  function parseServerTime(value) {

    if (typeof value === 'string') {

      const v = value.trim();

      if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(v)) {

        return new Date(
          v.replace(' ', 'T') + 'Z'
        );
      }

      return new Date(v);
    }

    return new Date(value);
  }


  const localDay = d => {

    const p = Object.fromEntries(

      new Intl.DateTimeFormat('en-CA', {

        timeZone: WIB,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'

      }).formatToParts(d).map(
        x => [x.type, x.value]
      )
    );

    return p.year + '-' + p.month + '-' + p.day;
  };


  const today = () => localDay(new Date());


  const shortDate = value => {

    const d = parseServerTime(value);

    return Number.isNaN(d.getTime())

      ? '?'

      : new Intl.DateTimeFormat('id-ID', {

          timeZone: WIB,
          day: 'numeric',
          month: 'short'

        }).format(d);
  };


  const longDate = () =>

    new Intl.DateTimeFormat('id-ID', {

      timeZone: WIB,
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric'

    }).format(new Date());


  const localTime = value => {

    const d = parseServerTime(value);

    return Number.isNaN(d.getTime())

      ? '?'

      : new Intl.DateTimeFormat('id-ID', {

          timeZone: WIB,
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23'

        }).format(d).replace('.', ':');
  };


  const fullTime = value => {

    const d = parseServerTime(value);

    if (Number.isNaN(d.getTime())) {
      return '?';
    }

    return d.toLocaleDateString(
      'id-ID',
      {timeZone: WIB}
    ) + ' ' + localTime(d) + ' WIB';
  };

  const schedules = () =>
    Array.isArray(state.schedules)
      ? state.schedules
      : [];

  const occurrences = () =>
    Object.values(state.occurrences || {})
      .sort((a, b) => a.due - b.due);

  const activeToday = () =>
    occurrences().filter(
      o => o.day === today() && !o.cancelled
    );

  const pending = () =>
    activeToday().filter(
      o => !o.confirmedAt && !o.cancelled
    );

  const unresolvedAlerts = () =>
    occurrences().filter(
      o => !o.confirmedAt &&
           !o.cancelled &&
           o.alerted &&
           last7().some(d => localDay(d) === o.day)
    );

  const statusOf = (o, now = Date.now()) =>
    o.confirmedAt
      ? 'confirmed'
      : now < o.due
        ? 'upcoming'
        : o.alerted
          ? 'alert'
          : 'due';

  const status = () => {

    const a = activeToday();

    return pending().some(o => statusOf(o) === 'alert')
      ? 'alert'
      : pending().some(o => statusOf(o) === 'due')
        ? 'due'
        : pending().length
          ? 'upcoming'
          : a.some(o => o.confirmedAt)
            ? 'confirmed'
            : 'upcoming';
  };

  const dayAt = (d, time) =>
    new Date(d + 'T' + time + ':00+07:00').getTime();


  // ============================================
  // JADWAL PENGOBATAN
  // ============================================

  function matches(sch, day) {

    return sch.enabled &&
      day >= sch.start &&
      (!sch.end || day <= sch.end) &&
      (sch.repeat !== 'once' || day === sch.start) &&
      (
        sch.repeat !== 'weekdays' ||
        ![0, 6].includes(
          new Date(day + 'T12:00:00').getDay()
        )
      );
  }

  function scheduledToday() {

    const day = today();

    return schedules()
      .filter(x => matches(x, day))
      .map(x => ({
        ...x,
        due: dayAt(day, x.time),
        key: x.id + '@' + day
      }))
      .filter(x => x.due >= x.createdAt)
      .sort((a, b) => a.due - b.due);
  }

  function toSchedule(x) {

    return {
      id: x.id,
      name: x.name,
      time: x.reminder_time,
      repeat: x.repeat_type,
      start: x.start_date,
      end: x.end_date || '',
      repeatAt: x.repeat_minutes,
      grace: x.alert_minutes,
      enabled: !!x.enabled,
      syncStatus: x.sync_status || 'waiting',
      syncReceivedAt: x.sync_received_at || null,

      createdAt: x.created_at
        ? Date.parse(
            x.created_at.replace(' ', 'T') +
            (
              x.created_at.includes('Z') ||
              x.created_at.includes('+')
                ? ''
                : 'Z'
            )
          ) || 0
        : 0
    };
  }

  function schedulePayload(x) {

    return {
      name: x.name,
      reminder_time: x.time,
      repeat_type: x.repeat,
      start_date: x.start,
      end_date: x.end || null,
      repeat_minutes: x.repeatAt,
      alert_minutes: x.grace
    };
  }

  function setOccurrences(rows) {

    occurrenceRowsCache = rows.slice();
    state.occurrences = {};

    for (const x of rows) {

      const due = Date.parse(x.scheduled_at);

      if (!Number.isFinite(due)) continue;

      const day = localDay(new Date(due));

      const sch = schedules().find(
        a => a.id === x.schedule_id
      );

      const key = x.schedule_id + '@' + day;

      state.occurrences[key] = {
        key,
        id: x.schedule_id,
        serverId: x.id,

        name:
          x.schedule_name ||
          sch?.name ||
          'Pengingat',

        day,
        due,

        grace: sch?.grace || 15,
        repeatAt: sch?.repeatAt || 5,

        confirmedAt: x.confirmed_at
          ? Date.parse(x.confirmed_at)
          : null,

        alerted: x.status === 'overdue',
        started: true
      };
    }

    for (const x of scheduledToday()) {

      if (!state.occurrences[x.key]) {

        state.occurrences[x.key] = {
          key: x.key,
          id: x.id,
          name: x.name,
          day: today(),
          due: x.due,
          grace: x.grace,
          repeatAt: x.repeatAt,
          confirmedAt: null,
          alerted: false
        };
      }
    }
  }


  // ============================================
  // JURNAL, PESAN DAN RIWAYAT
  // ============================================

  function applyJournals(rows) {

    state.journals = rows.map(x => {

      let symptoms = {};

      try {
        symptoms = JSON.parse(x.symptoms || '{}');
      } catch {}

      if (!symptoms || typeof symptoms !== 'object') {
        symptoms = {};
      }

      return {
        id: x.id,
        time: x.created_at || x.journal_date,
        day: x.journal_date,
        symptoms,
        raw: x.symptoms || '',
        notes: x.notes || '',
        shared: !!x.shared_with_family
      };
    });

    state.report = state.journals[0]
      ? {journal: state.journals[0]}
      : null;
  }

  function applyMessages(rows) {

    state.support = rows.map(x => ({
      id: x.id,
      text: x.message,
      time: x.created_at,
      read: !!x.is_read
    }));
  }

  function historyRows() {

    state.records = occurrences()
      .filter(o => o.serverId)
      .flatMap(o => [

        {
          type: 'reminder',
          title: o.name,
          time: new Date(o.due).toISOString()
        },

        ...(o.confirmedAt ? [{
          type: 'confirmed',
          title: 'Konfirmasi: ' + o.name,
          time: new Date(o.confirmedAt).toISOString()
        }] : [])

      ])
      .sort(
        (a, b) => Date.parse(b.time) - Date.parse(a.time)
      );
  }


  // ============================================
  // MEMUAT DATA CLOUDFLARE
  // ============================================

  async function refresh(advance = false) {

    const l = await api('links');

    links = l.links || [];


    // AKUN PASIEN

    if (mode === 'patient') {

      const [st, sc, oc, j, m] = await Promise.all([
        api('settings'),
        api('schedules'),
        api('occurrences'),
        api('journals'),
        api('messages')
      ]);

      state.consent = !!st.settings.share_with_family;

      state.familyNotifications =
        !!st.settings.family_notifications;

      state.voiceEnabled =
        !!st.settings.sound_enabled;

      state.volume = st.settings.volume;

      state.schedules = sc.schedules.map(toSchedule);

      applyJournals(j.journals);
      applyMessages(m.messages);
      setOccurrences(oc.occurrences);


      // PEMERIKSAAN PENGINGAT

      if (advance) {

        let changed = false;

        for (const o of activeToday()) {

          if (
            !o.confirmedAt &&
            Date.now() >= o.due &&
            !o.serverId
          ) {

            const d = await api(
              'start',
              'POST',
              {scheduleId: o.id}
            );

            o.serverId = d.occurrenceId;

            changed = true;

            if (Date.now() < o.due + o.grace * 60000) {

              spoken.add(o.key + ':first');

              speak(
                'Waktunya mengikuti jadwal pengobatan. Silakan beri konfirmasi jika sudah.'
              );
            }
          }


          // PENGINGAT ULANG

          if (
            o.serverId &&
            !o.confirmedAt &&
            !o.alerted &&
            Date.now() >= o.due + o.repeatAt * 60000 &&
            Date.now() < o.due + o.grace * 60000 &&
            !spoken.has(o.key + ':repeat')
          ) {

            spoken.add(o.key + ':repeat');

            speak('Pengingat belum dikonfirmasi.');
          }


          // PEMERIKSAAN NOTIFIKASI KELUARGA

          if (
            o.serverId &&
            !o.confirmedAt &&
            !o.alerted &&
            Date.now() >= o.due + o.grace * 60000
          ) {

            await api(
              'check',
              'POST',
              {occurrenceId: o.serverId}
            );

            changed = true;
          }
        }

        if (changed) {

          const latest = await api('occurrences');

          setOccurrences(latest.occurrences);
        }
      }


    // AKUN KELUARGA

    } else {

      state = fresh();

      const approved = links.filter(
        x => x.status === 'approved'
      );

      if (!approved.some(x => x.patient_id === patientId)) {

        patientId = approved[0]?.patient_id || '';
      }

      if (patientId) {

        try {

          const [sc, oc, j, m, n] = await Promise.all(

            [
              'schedules',
              'occurrences',
              'journals',
              'messages',
              'notifications'
            ].map(r =>
              api(
                r,
                'GET',
                null,
                r === 'notifications' ? '' : patientId
              )
            )
          );

          state.consent = true;

          state.schedules = sc.schedules.map(toSchedule);

          setOccurrences(oc.occurrences);
          applyJournals(j.journals);
          applyMessages(m.messages);

          state.notifications =
            (n.notifications || []).filter(
              n => oc.occurrences.some(
                o => o.id === n.occurrence_id
              )
            );

        } catch (e) {

          state = fresh();

          if (e.status !== 403) throw e;
        }
      }
    }

    historyRows();
    if (mode === 'patient') await mlLoadData();

    ready = true;
  }


  // ============================================
  // MENJALANKAN OPERASI API
  // ============================================

  async function perform(fn, message = '') {

    if (busy || schedulePending) return;

    busy = true;

    try {

      await fn();

      await refresh(true);

      render();

      if (message) {
        toast(message, 'success');
      }

    } catch (e) {

      if (mode === 'family') {

        state = fresh();
        links = [];
        chats = chats.slice(0, 1);

        render();
      }

      toast(e.message, 'warn');

    } finally {

      busy = false;
    }
  }


  // Operasi jadwal: tunggu satu penyimpanan, bukan refresh seluruh akun.
  function renderSchedulePanels() {
    if (currentView !== 'schedule' || !root.querySelector('#schedule-form')) return;
    const template = document.createElement('template');
    template.innerHTML = viewSchedule();
    for (const id of ['schedule-list-panel', 'schedule-today-panel', 'schedule-previous-panel']) {
      const old = root.querySelector('#' + id);
      const next = template.content.querySelector('#' + id);
      if (old && next) {
        if (old.outerHTML !== next.outerHTML) old.replaceWith(next);
      } else if (old) {
        old.remove();
      } else if (next) {
        root.append(next);
      }
    }
    insight.innerHTML = rail();
  }

  // Operasi keluarga tanpa refresh seluruh akun.

  async function performFamilyQuick(
    fn, message, trigger
  ) {

    const restoreChecks = () => {

      for (const id of [
        'family-consent',
        'settings-consent',
        'family-notifications'
      ]) {

        const el = document.getElementById(id);

        if (el) {

          el.checked =
            id === 'family-notifications'
              ? state.familyNotifications
              : state.consent;
        }
      }
    };

    if (
      schedulePending ||
      (busy && !polling)
    ) {

      restoreChecks();

      toast(
        'Operasi lain masih berjalan.',
        'warn'
      );

      return;
    }

    schedulePending = true;

    const controls = [
      ...root.querySelectorAll(
        '#family-consent, ' +
        '#settings-consent, ' +
        '#family-notifications, ' +
        '[data-action="account-invite"]'
      )
    ].map(el => [el, el.disabled]);

    const label = trigger?.innerHTML;

    for (const [el] of controls) {
      el.disabled = true;
    }

    if (trigger) {

      trigger.setAttribute('aria-busy', 'true');

      if (trigger.tagName === 'BUTTON') {

        trigger.textContent =
          'Membuat kode...';
      }
    }

    toast(
      'Memproses permintaan...',
      'normal'
    );

    try {

      if (polling) await polling;

      busy = true;

      await fn();

      if (currentView === 'family') {

        render();

      } else {

        restoreChecks();
      }

      toast(message, 'success');

    } catch (e) {

      restoreChecks();

      toast(
        'Perubahan belum terkonfirmasi. ' +
        'Periksa kembali status: ' +
        e.message,
        'warn'
      );

    } finally {

      for (const [el, wasDisabled] of controls) {

        if (el.isConnected) {
          el.disabled = wasDisabled;
        }
      }

      if (trigger?.isConnected) {

        if (trigger.tagName === 'BUTTON') {

          trigger.innerHTML = label;
        }

        trigger.removeAttribute('aria-busy');
      }

      busy = false;

      schedulePending = false;
    }
  }

  // OPTIMASI PENGAJUAN DAN PERSETUJUAN AKSES

  async function performAccessQuick(
    action, payload, trigger
  ) {

    if (
      action === 'redeem'
        ? mode !== 'family'
        : mode !== 'patient'
    ) return;

    if (
      schedulePending ||
      (busy && !polling)
    ) {

      toast(
        'Operasi lain masih berlangsung.',
        'warn'
      );

      return;
    }

    schedulePending = true;

    const controls = Array.from(
      root.querySelectorAll(
        '.account-box button, ' +
        '.account-box input, ' +
        '.account-box select, ' +
        '#family-consent, ' +
        '#family-notifications'
      ),
      el => [el, el.disabled]
    );

    const oldLabel = trigger?.innerHTML;

    for (const [el] of controls) {

      el.disabled = true;
    }

    if (trigger) {

      trigger.setAttribute(
        'aria-busy',
        'true'
      );

      trigger.textContent =
        action === 'redeem'
          ? 'Mengajukan...'
          : action === 'approve'
            ? 'Menyetujui...'
            : 'Memperbarui...';
    }

    let saved = false;

    try {

      if (polling) await polling;

      busy = true;

      const result = await api(
        action,
        'POST',
        payload
      );

      saved = true;


      // AKUN KELUARGA

      if (action === 'redeem') {

        if (
          result.status !== 'pending' ||
          typeof result.linkId !== 'string'
        ) {

          throw Error(
            'Respons undangan tidak lengkap.'
          );
        }

        if (
          !links.some(
            x => x.id === result.linkId
          )
        ) {

          links = [

            {
              id: result.linkId,
              patient_name: 'Permintaan akses',
              status: 'pending'
            },

            ...links
          ];
        }


      // AKUN PASIEN

      } else {

        const expected =
          action === 'approve'
            ? 'approved'
            : 'revoked';

        if (result.status !== expected) {

          throw Error(
            'Status server tidak sesuai.'
          );
        }

        links = links.map(x =>

          x.id === payload.linkId

            ? {
                ...x,
                status: result.status
              }

            : x
        );
      }


      // PERBARUI TAMPILAN LANGSUNG

      render();

      toast(

        action === 'redeem'

          ? 'Permintaan akses dikirim. Menunggu persetujuan pasien.'

          : action === 'approve'

            ? 'Akses disetujui.'

            : 'Status akses diperbarui.',

        'success'
      );


    } catch (e) {

      if (
        mode === 'family' &&
        (e.status === 403 || e.status === 401)
      ) {

        state = fresh();

        links = [];

        chats = chats.slice(0, 1);

        render();
      }

      toast(

        saved ||
        e.name === 'TimeoutError' ||
        e.name === 'AbortError' ||
        e instanceof TypeError

          ? 'Periksa status akses setelah muat ulang sebelum mencoba lagi.'

          : e.message,

        'warn'
      );

    } finally {

      for (
        const [el, wasDisabled]
        of controls
      ) {

        if (el.isConnected) {

          el.disabled = wasDisabled;
        }
      }

      if (trigger?.isConnected) {

        trigger.innerHTML = oldLabel;

        trigger.removeAttribute(
          'aria-busy'
        );
      }

      busy = false;

      schedulePending = false;
    }
  }


  async function performDataQuick(
    fn, commit, message, trigger,
    label = 'Menyimpan...',
    paint = render,
    extraControls = ''
  ) {

    if (schedulePending || (busy && !polling)) {

      toast(
        'Operasi lain sedang berlangsung. Coba kembali.',
        'warn'
      );

      return;
    }

    schedulePending = true;

    const controls = [
      ...root.querySelectorAll(
        'form input, form select, form textarea, form button' +
        (extraControls ? ', ' + extraControls : '')
      )
    ].map(el => [el, el.disabled]);

    const oldLabel = trigger?.innerHTML;

    for (const [el] of controls) {
      el.disabled = true;
    }

    if (trigger) {
      trigger.disabled = true;
      trigger.textContent = label;
      trigger.setAttribute('aria-busy', 'true');
    }

    let saved = false;

    try {

      if (polling) await polling;

      busy = true;

      const result = await fn();

      saved = true;

      await commit(result);

      paint();

      toast(message, 'success');

    } catch (e) {

      if (
        mode === 'family' &&
        (e.status === 403 || e.status === 401)
      ) {

        state = fresh();
        links = [];
        chats = chats.slice(0, 1);

        render();
      }

      toast(

        saved ||
        e.name === 'TimeoutError' ||
        e.name === 'AbortError' ||
        e instanceof TypeError

          ? 'Periksa status setelah muat ulang sebelum mencoba lagi.'

          : e.message,

        'warn'
      );

    } finally {

      for (const [el, wasDisabled] of controls) {

        if (el.isConnected) {
          el.disabled = wasDisabled;
        }
      }

      if (trigger?.isConnected) {

        trigger.innerHTML = oldLabel;
        trigger.removeAttribute('aria-busy');

        if (!controls.some(([el]) => el === trigger)) {
          trigger.disabled = false;
        }
      }

      busy = false;
      schedulePending = false;
    }
  }

  async function performSchedule(x, oldId, enabled, trigger, resetForm) {
    if (mode !== 'patient') return;
    if (schedulePending || (busy && !polling)) {
      toast('Operasi lain masih berlangsung. Coba kembali setelah selesai.', 'warn');
      return;
    }
    schedulePending = true;
    const oldLabel = trigger?.innerHTML;
    const controls = Array.from(root.querySelectorAll(
      '#schedule-form input, #schedule-form select, #schedule-form button, ' +
      '[data-action="schedule-edit"], [data-action="schedule-toggle"]'
    ), el => [el, el.disabled]);
    for (const [el] of controls) el.disabled = true;
    if (trigger) {
      trigger.textContent = 'Menyimpan…';
      trigger.setAttribute('aria-busy', 'true');
    }
    let saved = false;
    try {
      // Jangan buang klik ketika pembaruan berkala sedang berjalan.
      if (polling) await polling;
      busy = true;
      const old = oldId ? schedules().find(v => v.id === oldId) : null;
      if (oldId && !old) throw Error('Jadwal tidak ditemukan. Muat ulang halaman.');
      const draft = !resetForm && old ? old : x;
      const payload = schedulePayload(draft);
      const result = await api('schedules', old ? 'PUT' : 'POST', old
        ? {...payload, scheduleId: old.id, enabled: enabled ? 1 : 0}
        : payload);
      saved = true;
      // Respons server merupakan konfirmasi penyimpanan, bukan prediksi lokal.
      const savedId = result.scheduleId;
      if (typeof savedId !== 'string' || !savedId || (old && savedId !== old.id)) {
        // Cadangan jika kontrak respons backend berubah.
        const sc = await api('schedules');
        state.schedules = sc.schedules.map(toSchedule);
      } else {
        const updated = {
          ...draft,
          id: savedId,
          enabled: old ? !!(result.enabled ?? enabled) : true,
          syncStatus: 'waiting', syncReceivedAt: null,
          // Waktu sementara untuk jadwal baru; polling mengambil created_at asli.
          createdAt: old ? old.createdAt : Math.floor(Date.now() / 1000) * 1000
        };
        state.schedules = [...schedules().filter(v => v.id !== savedId), updated]
          .sort((a, b) => a.time.localeCompare(b.time));
      }
      setOccurrences(occurrenceRowsCache);
      historyRows();
      if (resetForm) {
        editId = '';
        render();
      } else {
        renderSchedulePanels();
      }
      toast(resetForm ? 'Jadwal tersimpan.' : 'Status jadwal diperbarui.', 'success');
    } catch (e) {
      // Jangan mengulang POST otomatis: timeout tidak menjamin server gagal menyimpan.
      toast(saved
        ? 'Server menerima perubahan, tetapi tampilan belum diperbarui. Muat ulang untuk memeriksa.'
        : (e.name === 'TimeoutError' || e.name === 'AbortError' || e instanceof TypeError)
          ? 'Status penyimpanan belum diketahui. Muat ulang dan periksa jadwal sebelum mencoba lagi.'
          : e.message, 'warn');
    } finally {
      for (const [el, wasDisabled] of controls) {
        if (el.isConnected) el.disabled = wasDisabled;
      }
      if (trigger?.isConnected) {
        trigger.innerHTML = oldLabel;
        trigger.removeAttribute('aria-busy');
      }
      schedulePending = false;
      busy = false;
    }
  }


  // ============================================
  // KONFIRMASI PENGINGAT
  // ============================================

  // Konfirmasi cepat: simpan ke server, lalu pakai occurrence yang dikembalikan.
  // Tidak mengubah status menjadi confirmed sebelum server menyatakan berhasil.
  async function confirmOccurrence(key, trigger) {

    if (mode !== 'patient') return;
    const initial = state.occurrences[key];
    if (!initial || initial.confirmedAt || Date.now() < initial.due) return;

    await performDataQuick(async () => {
      // Ambil ulang objek setelah polling yang sedang berjalan selesai.
      const o = state.occurrences[key];
      if (!o || Date.now() < o.due) {
        throw Error('Pengingat tidak tersedia. Periksa kembali jadwal.');
      }
      let id = o.serverId;
      if (o.confirmedAt && id) {
        const existing = occurrenceRowsCache.find(x => x.id === id);
        if (existing?.status === 'confirmed') return {occurrence: existing};
      }
      if (!id) {
        // Endpoint start hanya membuat pengingat pada hari ini.
        if (o.day !== today()) throw Error('Pengingat sebelumnya tidak tersedia di server.');
        const result = await api('start', 'POST', {scheduleId: o.id});
        id = result.occurrenceId;
        if (typeof id !== 'string' || !id) throw Error('ID pengingat belum tersedia.');
        if (result.occurrence?.status === 'confirmed') return {occurrence: result.occurrence};
      }
      return api('confirm', 'POST', {occurrenceId: id});
    }, async result => {
      const row = result.occurrence;
      const original = state.occurrences[key];
      const due = Date.parse(row?.scheduled_at);
      const confirmed = Date.parse(row?.confirmed_at);
      if (!original || typeof row?.id !== 'string' ||
          row.schedule_id !== original.id || row.status !== 'confirmed' ||
          !Number.isFinite(due) || !Number.isFinite(confirmed) ||
          due !== original.due ||
          (original.serverId && original.serverId !== row.id)) {
        throw Error('Respons konfirmasi belum lengkap. Muat ulang untuk memeriksa.');
      }
      const previous = occurrenceRowsCache.find(x => x.id === row.id);
      const updated = {...previous, ...row, schedule_name: row.schedule_name || previous?.schedule_name || original.name};
      setOccurrences([...occurrenceRowsCache.filter(x => x.id !== row.id), updated]);
      historyRows();
      await mlLoadData();
    }, 'Konfirmasi tercatat.', trigger, 'Mengonfirmasi...', () => {
      // Jangan menghapus isian formulir jadwal saat konfirmasi dari halaman jadwal.
      if (currentView === 'schedule' && root.querySelector('#schedule-form')) renderSchedulePanels();
      else render();
    }, '[data-action="confirm-occ"]');
  }


  // ============================================
  // NAVIGASI DAN STATUS
  // ============================================

  Object.assign(names, {
    'fam-schedule': 'Jadwal pasien',
    'fam-history': 'Riwayat & grafik',
    'fam-device': 'Perangkat',
    'fam-support': 'Pesan dukungan',
    'fam-journal': 'Jurnal dibagikan'
  });

  const familyViews = new Set([
    'family',
    'assistant',
    'education',
    'fam-schedule',
    'fam-history',
    'fam-device',
    'fam-support',
    'fam-journal'
  ]);

  function allowed(view) {

    return mode === 'patient'
      ? !view.startsWith('fam-')
      : familyViews.has(view);
  }

  function occurrenceRows(items, controls = false) {

    return items.length
      ? items.map(o => `

        <div class="tb-dose">

          <div>
            <b>${escapeHTML(o.name)}</b>
            <small>
              ${localTime(o.due)} · ${escapeHTML(o.day)}
            </small>
          </div>

          <span class="tag tag-${
            mode === 'patient' ? sharedColor(sharedOccurrenceLabel(o)) : responseWindowExpired(o) ? 'red' : statusOf(o) === 'confirmed' ? 'green' : statusOf(o) === 'alert' ? 'amber' : 'blue'
          }">
            ${escapeHTML(mode === 'patient' ? sharedOccurrenceLabel(o) : responseWindowExpired(o) ? 'Terlewat' : statusLabel(statusOf(o)))}
          </span>

          ${
            controls &&
            !o.confirmedAt &&
            Date.now() >= o.due
              ? `<button class="outline-btn btn-small"
                         data-action="confirm-occ"
                         data-key="${escapeHTML(o.key)}">
                   ${icons('check')} Konfirmasi
                 </button>`
              : ''
          }

        </div>

      `).join('')

      : '<div class="empty-state">Belum ada jadwal untuk hari ini.</div>';
  }

  const statusLabel = s => ({
    confirmed: 'Sudah dikonfirmasi',
    upcoming: 'Belum waktunya',
    due: 'Menunggu konfirmasi',
    late: 'Belum dikonfirmasi',
    alert: 'Belum dikonfirmasi'
  })[s];

  function iconType(type) {

    return ({
      confirmed: 'check-circle',
      reminder: 'bell',
      alert: 'alert',
      sensor: 'activity',
      followup: 'users'
    })[type] || 'info';
  }


  // ============================================
  // NOTIFIKASI TAMPILAN DAN SUARA
  // ============================================

  function toast(message, kind = 'normal') {

    const el = document.createElement('div');

    el.className = 'toast ' + kind;
    el.textContent = message;

    document.querySelector('#toast-root').append(el);

    setTimeout(() => el.remove(), 4400);
  }

  function speak(text, forced = false, volume = state.volume) {

    if (!forced && !state.voiceEnabled) return;

    if (!('speechSynthesis' in window)) {

      toast(
        'Browser ini belum mendukung pembacaan suara.',
        'warn'
      );

      return;
    }

    speechSynthesis.cancel();

    const utter = new SpeechSynthesisUtterance(text);

    utter.lang = 'id-ID';
    utter.rate = 0.94;
    utter.volume = Math.max(0, Math.min(100, Number(volume))) / 100;

    const voices = speechSynthesis.getVoices();

    const indonesian = voices.find(
      x => x.lang?.toLowerCase().startsWith('id')
    );

    if (indonesian) {
      utter.voice = indonesian;
    }

    speechSynthesis.speak(utter);
  }

  function stageLabel(stage) {

    return ({
      READY: 'Siap',
      FIRST: 'Pengingat pertama',
      SECOND: 'Pengingat lanjutan',
      FAMILY: 'Perlu tindak lanjut',
      CONFIRMED: 'Dikonfirmasi pengguna'
    })[stage] || 'Belum ada data';
  }

  function setView(view) {

    if (schedulePending) return;
    if (!names[view] || !allowed(view)) return;

    currentView = view;
    if(view==='ml' && mode==='patient') void mlLoadData();

    document.querySelector('#sidebar')
      .classList.remove('open');

    render();

    root.focus({preventScroll: true});

    window.scrollTo({
      top: 0,
      behavior: 'smooth'
    });
  }


  // ============================================
  // GRAFIK DAN RIWAYAT AKTIVITAS
  // ============================================

  function last7() {

    const noon = Date.parse(
      today() + 'T12:00:00+07:00'
    );

    return Array.from(

      {length: 7},

      (_, i) => new Date(
        noon - (6 - i) * 86400000
      )
    );
  }

  function confirmationChart() {

    const days = last7();

    return `

      <div class="chart-row">

        ${days.map(day => {

          const a = occurrences().filter(
            o => o.day === localDay(day) &&
                 !o.cancelled &&
                 o.due <= Date.now()
          );

          const n = a.filter(o => o.confirmedAt).length;

          const pct = a.length
            ? Math.round(n / a.length * 100)
            : 0;

          const label = new Intl.DateTimeFormat(
            'id-ID',
            {weekday: 'short', timeZone: WIB}
          ).format(day);

          return `

            <div class="chart-item">

              <div class="chart-bar"
                   title="${n}/${a.length} konfirmasi tercatat">

                <div class="chart-fill"
                     style="height:${pct}%">
                </div>

              </div>

              <small>${label} · ${n}/${a.length}</small>

            </div>

          `;

        }).join('')}

      </div>

      <div class="chart-caption">
        Konfirmasi pengingat tercatat,
        bukan bukti obat diminum.
      </div>

    `;
  }

  function recentRows(limit = 4) {

    const rows = mode === 'patient' && mlState.data ? sharedRows().filter(r => r.origin === 'occurrence' && r.scheduled_at && parseServerTime(r.scheduled_at).getTime() <= Date.now()).sort((a,b) => parseServerTime(b.confirmed_at || b.scheduled_at) - parseServerTime(a.confirmed_at || a.scheduled_at)).slice(0, limit).map(r => ({title: r.aktivitas + ' · ' + r.label, time: r.confirmed_at || r.scheduled_at, type: r.confirmed_at ? 'confirmed' : r.label === 'Belum Dikonfirmasi' ? 'alert' : 'reminder'})) : state.records.slice(0, limit);

    if (!rows.length) {

      return `

        <div class="empty-state">
          ${icons('activity')}
          <b>Belum ada aktivitas</b>
          <span>Riwayat muncul setelah ada aktivitas.</span>
        </div>

      `;
    }

    return `

      <div class="latest-list">

        ${rows.map(e => {

          const time = new Date(e.time);

          const className =
            e.type === 'confirmed'
              ? 'green'
              : e.type === 'alert'
                ? 'red'
                : '';

          return `

            <div class="event-row">

              <span class="event-dot ${className}">
                ${icons(iconType(e.type))}
              </span>

              <div>
                <strong>${escapeHTML(e.title)}</strong>
                <small>${escapeHTML(shortDate(e.time))}</small>
              </div>

              <span class="time">
                ${localTime(time)}
              </span>

            </div>

          `;

        }).join('')}

      </div>

    `;
  }

  function statusTag(s = status()) {

    return `

      <span class="tag tag-${
        s === 'confirmed'
          ? 'green'
          : s === 'alert'
            ? 'red'
            : s === 'upcoming'
              ? 'blue'
              : 'amber'
      }">

        ${icons(
          s === 'confirmed'
            ? 'check-circle'
            : s === 'alert'
              ? 'alert'
              : 'clock'
        )}

        ${statusLabel(s)}

      </span>

    `;
  }


  // ============================================
  // MONITORING PERANGKAT FISIK
  // ============================================

  const PHYSICAL_URL = mode === 'patient'
    ? 'deviceStatus'
    : '';

  let physical = {
    latest: null,
    events: [],
    error: '',
    loaded: false
  };

  let physicalBusy = false;

  // Waktu sensor ditampilkan dalam WIB, termasuk detik; API tetap UTC.
  function sensorTimeWIB(value) {
    if (value == null || value === '') return '—';
    const d = parseServerTime(value);
    if (!Number.isFinite(d.getTime())) return '—';
    const date = new Intl.DateTimeFormat('id-ID', {
      timeZone: WIB, day: '2-digit', month: '2-digit', year: 'numeric'
    }).format(d);
    const time = new Intl.DateTimeFormat('id-ID', {
      timeZone: WIB, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).format(d).replace(/\./g, ':');
    return `${date} ${time} WIB`;
  }

  const physicalFresh = () => {

    const t = Date.parse(
      physical.latest?.receivedAt
    );

    return !physical.error &&
      Number.isFinite(t) &&
      Date.now() - t >= -10000 &&
      Date.now() - t < 45000;
  };

  const physicalLabel = () =>
    !PHYSICAL_URL
      ? 'API belum diatur'
      : physical.error
        ? 'Koneksi gagal'
        : physicalFresh()
          ? 'Terhubung'
          : physical.latest
            ? 'Data tidak terbaru'
            : 'Menunggu data';

  function binaryLabel(value, yes, no) {

    return value === true
      ? yes
      : value === false
        ? no
        : 'Belum ada data';
  }

  function physicalPanel(compact = false) {

    const d = physical.latest || {};

    const cells = [

      [
        'Sensor PIR',
        binaryLabel(
          d.pir,
          'Gerakan terdeteksi',
          'Tidak ada gerakan'
        )
      ],

      [
        'Push button',
        binaryLabel(d.buttonPressed, 'Ditekan', 'Dilepas')
      ],

      [
        'LED',
        binaryLabel(d.ledOn, 'Menyala', 'Mati')
      ],

      [
        'Speaker (perintah)',
        binaryLabel(d.speakerOn, 'Aktif', 'Tidak aktif')
      ],

      [
        'Microphone',
        binaryLabel(
          d.micReady,
          'Siap menurut firmware',
          'Belum siap'
        )
      ],

      [
        'Pengingat',
        d.stage ? stageLabel(d.stage) : 'Belum ada data'
      ]
    ];

    return `

      <section class="panel panel-pad device-panel">

        <div class="section-title">

          <div>
            <h3>${icons('wifi')} Monitoring ESP32 fisik</h3>
            <p class="sub">Data perangkat fisik TBreathe</p>
          </div>

          <span class="tag ${
            physicalFresh() ? 'tag-green' : 'tag-amber'
          }">
            ${escapeHTML(physicalLabel())}
          </span>

        </div>

        ${
          physical.error
            ? `<div class="device-error">
                 ${escapeHTML(physical.error)}
               </div>`
            : ''
        }

        <div class="device-grid">

          ${(
            compact
              ? [
                  cells[5],
                  cells[1],
                  cells[0],
                  ['Status perangkat', physicalLabel()]
                ]
              : cells
          ).map(([label, value]) => `

            <div class="device-cell">
              <span>${escapeHTML(label)}</span>
              <b>${escapeHTML(value)}</b>
            </div>

          `).join('')}

        </div>

        <div class="device-bottom">

          <small>
            Pembaruan terakhir:
            ${escapeHTML(sensorTimeWIB(d.receivedAt))}
            ${
              d.receivedAt && !physicalFresh()
                ? ' · data lama'
                : ''
            }
          </small>

          <button class="outline-btn btn-small"
                  data-action="physical-refresh">
            ${icons('refresh')} Segarkan
          </button>

        </div>

        <div class="device-note">
          Status speaker adalah perintah firmware,
          bukan bukti suara terdengar.
          Konfirmasi tombol bukan bukti obat ditelan.
          Tidak untuk data pasien asli.
        </div>

      </section>

    `;
  }

  async function fetchPhysical(manual = false) {

    if (!PHYSICAL_URL) {

      if (manual) {
        toast(
          'Monitoring perangkat khusus akun pasien.',
          'warn'
        );
      }

      return;
    }

    if (physicalBusy) return;

    physicalBusy = true;

    try {

      const d = await api(
        'deviceStatus',
        'GET'
      );

      if (d.source !== 'esp32_physical') {

        throw new Error(
          'Endpoint belum mengidentifikasi sumber ESP32 fisik'
        );
      }

      physical = {
        loaded: true,

        latest: d.latest &&
                typeof d.latest === 'object'
                  ? d.latest
                  : null,

        events: Array.isArray(d.events)
          ? d.events.filter(
              e => e && typeof e === 'object'
            )
          : [],

        error: ''
      };

      if (manual) {
        toast('Data perangkat diperbarui.', 'success');
      }

    } catch (e) {

      physical = {
        ...physical,
        loaded: true,
        error: String(
          e.message || 'Koneksi gagal'
        ).slice(0, 160)
      };

      if (manual) {
        toast(physical.error, 'warn');
      }

    } finally {

      physicalBusy = false;

      if (
        ['home', 'monitor'].includes(currentView) &&
        !document.activeElement?.closest('form')
      ) {

        render();
      }
    }
  }


  // ============================================
  // HALAMAN MONITORING
  // ============================================

  function viewMonitor() {

    return `

      <div class="page-intro">
        <h2>Monitoring perangkat</h2>
        <p>
          Pembacaan ESP32 fisik melalui API
          jika perangkat sudah terhubung.
        </p>
      </div>

      ${physicalPanel()}

      <section class="panel panel-pad">

        <div class="section-title">
          <h3>Riwayat sensor perangkat</h3>
        </div>

        ${physical.events.length ? `

          <div class="table-wrap">

            <table class="history-table">

              <thead>
                <tr>
                  <th>Waktu (WIB)</th>
                  <th>PIR</th>
                  <th>Tombol</th>
                </tr>
              </thead>

              <tbody>

                ${physical.events.slice(0, 30).map(e => `

                  <tr>
                    <td>${escapeHTML(sensorTimeWIB(e.receivedAt))}</td>

                    <td>
                      ${binaryLabel(e.pir, 'Gerakan', 'Diam')}
                    </td>

                    <td>
                      ${binaryLabel(
                        e.buttonPressed,
                        'Ditekan',
                        'Dilepas'
                      )}
                    </td>
                  </tr>

                `).join('')}

              </tbody>

            </table>

          </div>

        ` : `

          <div class="empty-state">
            ${icons('activity')}
            <b>Belum ada data sensor fisik</b>
            <span>
              Riwayat muncul setelah backend menerima data ESP32.
            </span>
          </div>

        `}

      </section>

      ${sensorChart()}

    `;
  }


  // ============================================
  // HALAMAN MACHINE LEARNING
  // ============================================


  // TB_ML_DATA_V1

  const mlCols = [
    'id_uji',
    'aktivitas',
    'jam_jadwal',
    'selisih_menit',
    'pir_terdeteksi',
    'tombol_ditekan',
    'durasi_respon_detik',
    'label'
  ];

  const mlLabels = [
    'Tepat Waktu',
    'Terlambat',
    'Terlewat'
  ];

  const mlState = {
    data: null,
    busy: false,
    last: 0,
    query: '',
    filter: '',
    page: 0,
    historyPage: 0,
    historyPeriod: 'all',
    historyOffset: 0,
    dashboardPeriod: 'day',
    dashboardOffset: 0,
    dashboardPage: 0,
    message: ''
  };

  const sharedLabels = [...mlLabels, 'Belum Dikonfirmasi', 'Menunggu'];
  const sharedRows = () => mode === 'patient' ? (mlState.data?.rows || []) : [];
  // Riwayat menggunakan waktu jadwal (WIB); data tanpa tanggal di akhir.
  function responseTimestamp(row) {
    if (!row.scheduled_at) return null;
    const t = parseServerTime(row.scheduled_at).getTime();
    return Number.isFinite(t) ? t : null;
  }
  function newestResponseRows(rows) {
    return rows.slice().sort((a,b) => {
      const x = responseTimestamp(a), y = responseTimestamp(b);
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
      if (x !== y) return y - x;
      const ca = a.confirmed_at ? parseServerTime(a.confirmed_at).getTime() : 0;
      const cb = b.confirmed_at ? parseServerTime(b.confirmed_at).getTime() : 0;
      return (Number.isFinite(cb) ? cb : 0) - (Number.isFinite(ca) ? ca : 0);
    });
  }
  const dayMs = 86400000;
  const periodNames = {day:'Hari ini', week:'Mingguan', month:'Bulanan', all:'Semua data'};
  function responsePeriod(period, offset=0, now=Date.now()) {
    const base = Date.parse(localDay(new Date(now))+'T00:00:00+07:00');
    let start = base, end = base+dayMs;
    if (period === 'week') {
      const weekday = new Date(base+7*3600000).getUTCDay();
      start = base-((weekday+6)%7)*dayMs+offset*7*dayMs;
      end = start+7*dayMs;
    } else if (period === 'month') {
      const local = new Date(base+7*3600000);
      const year=local.getUTCFullYear(), month=local.getUTCMonth()+offset;
      start=Date.UTC(year,month,1)-7*3600000;
      end=Date.UTC(year,month+1,1)-7*3600000;
    } else {
      start += offset*dayMs; end = start+dayMs;
    }
    return {start,end};
  }
  function rowsForResponsePeriod(rows, period, offset=0, now=Date.now()) {
    if (period === 'all') return rows.slice();
    const {start,end}=responsePeriod(period,offset,now);
    return rows.filter(r => {
      const t=responseTimestamp(r);
      return t!==null && t>=start && t<end && t<=now;
    });
  }
  function responsePeriodText(bounds) {
    const fmt = new Intl.DateTimeFormat('id-ID',{day:'numeric',month:'short',year:'numeric',timeZone:WIB});
    return bounds.end-bounds.start===dayMs ? fmt.format(bounds.start) : `${fmt.format(bounds.start)} – ${fmt.format(bounds.end-1)}`;
  }
  function responsePeriodButtons(action, selected, allowAll=false) {
    return `<div class="button-row" style="flex-wrap:wrap;gap:8px" role="group" aria-label="Periode data">${(allowAll?['all','day','week','month']:['day','week','month']).map(p=>`<button type="button" class="${selected===p?'primary-btn':'outline-btn'} btn-small" data-action="${action}" data-key="${p}" aria-pressed="${selected===p}">${periodNames[p]}</button>`).join('')}</div>`;
  }
  function responsePeriodChart(rows, period, bounds) {
    const groups=[];
    const step=period==='day'?6*3600000:period==='week'?dayMs:7*dayMs;
    for(let t=bounds.start;t<bounds.end;t+=step){
      const end=Math.min(t+step,bounds.end);
      const part=rows.filter(r=>{const v=responseTimestamp(r);return v!==null&&v>=t&&v<end;});
      const n=part.filter(r=>r.label==='Tepat Waktu'||r.label==='Terlambat').length;
      const missed=part.filter(r=>r.label==='Terlewat').length;
      const pending=part.length-n-missed;
      const label=period==='day'?`${pad(new Date(t+7*3600000).getUTCHours())}.00–${end===bounds.end?'24':pad(new Date(end+7*3600000).getUTCHours())}.00`:period==='week'?new Intl.DateTimeFormat('id-ID',{weekday:'short',timeZone:WIB}).format(t):`${new Date(t+7*3600000).getUTCDate()}–${new Date(end-1+7*3600000).getUTCDate()}`;
      groups.push({n,missed,pending,label,total:part.length});
    }
    const max=Math.max(1,...groups.map(g=>g.total));
    return `<div style="display:grid;grid-template-columns:repeat(${groups.length},minmax(48px,1fr));gap:10px;overflow-x:auto;margin-top:14px">${groups.map(g=>`<div style="min-width:0;text-align:center"><div class="sub" style="margin-bottom:4px">${g.total}</div><div style="height:104px;display:flex;align-items:flex-end;justify-content:center;background:#f2f7fa;border-radius:8px;padding:4px" role="img" aria-label="${escapeHTML(g.label)}: ${g.n} dikonfirmasi, ${g.missed} terlewat, ${g.pending} menunggu"><div style="height:${g.total/max*100}%;width:60%;max-width:38px;display:flex;flex-direction:column-reverse;border-radius:5px;overflow:hidden">${g.total?`<div style="height:${g.n/g.total*100}%;background:#78c8bc"></div><div style="height:${g.pending/g.total*100}%;background:#e6bd79"></div><div style="height:${g.missed/g.total*100}%;background:#d99292"></div>`:''}</div></div><small class="sub" style="font-size:11px">${escapeHTML(g.label)}</small></div>`).join('')}</div><div class="button-row" style="flex-wrap:wrap;gap:14px;margin-top:12px;font-size:12px"><span><span style="color:#238e72">●</span> Dikonfirmasi</span><span><span style="color:#b17b28">●</span> Belum dikonfirmasi / menunggu</span><span><span style="color:#bc6561">●</span> Terlewat</span></div>`;
  }
  function dashboardActivityList(rows, period, offset, bounds) {
    const size = period === 'day' ? Math.max(1, rows.length) : 10;
    const pages = Math.max(1, Math.ceil(rows.length / size));
    mlState.dashboardPage = Math.max(0, Math.min(mlState.dashboardPage, pages - 1));
    const start = mlState.dashboardPage * size;
    const heading = period === 'day' ? (offset === 0 ? 'Daftar aktivitas hari ini' : 'Daftar aktivitas harian') : period === 'week' ? 'Daftar aktivitas mingguan' : 'Daftar aktivitas bulanan';
    return `<div id="tb-dashboard-activity" style="margin-top:20px"><div class="section-title" style="flex-wrap:wrap;gap:8px"><div><h3>${heading}</h3><p class="sub">${escapeHTML(responsePeriodText(bounds))} · ${rows.length} catatan · terbaru ke terlama</p></div><button class="section-link" type="button" data-action="dashboard-history">Buka riwayat ${icons('arrow')}</button></div>${rows.length ? `<div class="table-wrap"><table class="history-table"><thead><tr><th>No.</th><th>Aktivitas</th><th>Tanggal jadwal</th><th>Jadwal</th><th>Konfirmasi</th><th>Status</th></tr></thead><tbody>${rows.slice(start,start+size).map((r,i)=>`<tr><td>${start+i+1}</td><td>${sharedDisplay(displayActivity(r))}${r.origin==='simulation'?'<div class="sub" style="font-size:11px">Data sintetis</div>':''}</td><td>${escapeHTML(shortDate(r.scheduled_at))}</td><td>${sharedDisplay(r.jam_jadwal)}</td><td>${r.confirmed_at?escapeHTML(fullTime(r.confirmed_at)):'—'}</td><td><span class="tag tag-${sharedColor(r.label)}">${sharedDisplay(r.label)}</span></td></tr>`).join('')}</tbody></table></div><div class="button-row" style="justify-content:space-between;margin-top:12px;flex-wrap:wrap"><span class="sub">${start+1}–${Math.min(start+size,rows.length)} dari ${rows.length} data</span>${pages>1?`<div class="button-row"><button type="button" class="outline-btn btn-small" data-action="dashboard-list-prev" ${mlState.dashboardPage===0?'disabled':''}>Sebelumnya</button><button type="button" class="outline-btn btn-small" data-action="dashboard-list-next" ${mlState.dashboardPage>=pages-1?'disabled':''}>Berikutnya</button></div>`:''}</div>`:'<div class="empty-state"><b>Tidak ada aktivitas pada periode ini.</b></div>'}</div>`;
  }
  function responseDashboard() {
    const period=mlState.dashboardPeriod, offset=mlState.dashboardOffset;
    const bounds=responsePeriod(period,offset);
    const all=sharedRows();
    const rows=newestResponseRows(rowsForResponsePeriod(all,period,offset));
    const count=l=>rows.filter(r=>r.label===l).length;
    const confirmed=count('Tepat Waktu')+count('Terlambat');
    const undated=all.filter(r=>responseTimestamp(r)===null).length;
    const synthetic=rows.filter(r=>r.origin==='simulation').length;
    const actual=rows.filter(r=>r.origin==='occurrence').length;
    const metrics=[['Total catatan',rows.length,'clock'],['Dikonfirmasi',confirmed,'check-circle'],['Terlewat',count('Terlewat'),'alert']];
    return `<section class="panel panel-pad" style="margin-top:18px"><div class="section-title" style="flex-wrap:wrap;gap:10px"><div><h3>Dashboard respons pengingat</h3><p class="sub">${escapeHTML(responsePeriodText(bounds))} · WIB</p></div>${responsePeriodButtons('dashboard-period',period)}</div><div class="button-row" style="margin:10px 0 16px;flex-wrap:wrap"><button class="outline-btn btn-small" data-action="dashboard-previous" type="button">‹ Periode sebelumnya</button><button class="outline-btn btn-small" data-action="dashboard-next" type="button" ${offset>=0?'disabled':''}>Berikutnya ›</button>${offset!==0?'<button class="section-link" data-action="dashboard-current" type="button">Kembali ke sekarang</button>':''}</div>${mlState.message?`<p class="sub">${escapeHTML(mlState.message)}</p>`:''}${mlState.data?`<div class="stat-grid" style="margin:0 0 14px">${metrics.map(([label,n,icon])=>`<div class="panel stat-card"><div class="stat-head"><span class="stat-icon">${icons(icon)}</span></div><span class="stat-sub">${label}</span><div class="stat-value">${n}</div></div>`).join('')}</div><div class="device-grid">${sharedLabels.map(l=>`<div class="device-cell"><span>${l}</span><b>${count(l)}</b></div>`).join('')}</div><p class="sub" style="margin:12px 0">Konfirmasi: ${rows.length?Math.round(confirmed/rows.length*100)+'%':'—'} dari catatan pada periode ini. Sumber: ${actual} catatan pengingat, ${synthetic} data sintetis (termasuk tanggal contoh). ${undated} catatan tanpa tanggal hanya tersedia pada riwayat seluruh data.</p>${rows.length?responsePeriodChart(rows,period,bounds):'<div class="empty-state"><b>Belum ada catatan pada periode ini.</b></div>'}${dashboardActivityList(rows,period,offset,bounds)}<p class="sub" style="margin-top:12px">Catatan respons pengingat, bukan bukti konsumsi obat.</p>`:'<p class="sub">Data belum tersedia.</p>'}</section>`;
  }

  const sharedCount = label => sharedRows().filter(r => r.label === label).length;
  const sharedPending = () => sharedRows().filter(r => !mlLabels.includes(r.label)).length;
  const sharedOrigin = r => r.origin === 'simulation' ? 'Data sintetis' : r.origin === 'occurrence' ? 'Pengingat' : 'Tidak diketahui';
  const sharedNote = () => `Data prototipe: ${sharedRows().filter(r => r.origin === 'simulation').length} data sintetis dan ${sharedRows().filter(r => r.origin === 'occurrence').length} catatan pengingat. Bukan bukti konsumsi obat.`;
  const displayActivity = r => r.origin === 'simulation' ? String(r.aktivitas ?? '').replace(/\s*\((?:simulasi|demo)\)\s*/gi, ' ').trim() : r.aktivitas;
  const sharedDisplay = v => v == null || v === '' ? '—' : escapeHTML(v);
  const responseWindowMs = 24 * 60 * 60 * 1000;
  function responseWindowExpired(o, now = Date.now()) {
    return !!o.serverId && !o.cancelled && !o.confirmedAt &&
      Number.isFinite(o.due) && now >= o.due + responseWindowMs;
  }
  function sharedOccurrenceLabel(o) {
    const r = sharedRows().find(r => r.origin === 'occurrence' && r.id_uji === 'respons-' + o.serverId);
    if (r && r.confirmed_at) return r.label;
    if (responseWindowExpired(o)) return 'Terlewat';
    if (r && !o.confirmedAt) return r.label;
    if (o.confirmedAt) return o.confirmedAt - o.due <= o.grace * 60000 ? 'Tepat Waktu' : 'Terlambat';
    return o.alerted ? 'Belum Dikonfirmasi' : statusOf(o) === 'upcoming' ? 'Belum waktunya' : 'Menunggu';
  }
  const sharedColor = label => label === 'Tepat Waktu' ? 'green' : label === 'Terlewat' ? 'red' : ['Terlambat','Belum Dikonfirmasi'].includes(label) ? 'amber' : 'blue';
  const sharedDay = r => r.scheduled_at ? fullTime(r.scheduled_at) : '—';
  function sharedCountsHTML() {
    if (!mlState.data) return `<p>${escapeHTML(mlState.message || 'Memuat data...')}</p>`;
    return `<div class="device-grid">${sharedLabels.map(l => `<div class="device-cell"><span>${l}</span><b>${sharedCount(l)}</b></div>`).join('')}</div><p class="sub" style="margin-top:10px">${escapeHTML(sharedNote())}</p>`;
  }


  // Hasil eksperimen Streamlit; tidak ada prediksi klinis/live atau model palsu.
  let mlReport = null, mlReportPage = 0, mlReportNotice = '';
  function mlEligibleSnapshot(rows) {
    const ids = rows.map(r => r.id_uji == null ? '' : String(r.id_uji).trim());
    const counts = new Map();
    ids.forEach(id => counts.set(id, (counts.get(id)||0)+1));
    return rows.flatMap((r,i) => {
      const hour = String(r.jam_jadwal ?? '').trim();
      return ids[i] && counts.get(ids[i])===1 && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(hour) && mlLabels.includes(r.label) && ['simulation','occurrence'].includes(r.origin)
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
    const matrix=mlLabels.map(()=>[0,0,0]); const seen=new Set();
    const predictions=report.predictions.map(r=>{
      if (!r || typeof r.id_uji!=='string' || !/^R[1-9]\d*$/.test(r.id_uji) || seen.has(r.id_uji)) bad();
      const idx=Number(r.id_uji.slice(1))-1, a=mlLabels.indexOf(r.label_aktual), b=mlLabels.indexOf(r.label_prediksi);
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
  async function mlLoadReport() {
    if (mode!=='patient' || currentView!=='ml' || !mlState.data) return;
    try {
      const response=await api('mlReports');
      const r=response.report;
      if (!r) {mlReport=null; mlReportNotice='Belum ada hasil tersimpan. Jalankan Proses dataset di Streamlit.';return;}
      if(r.algorithm!=='Random Forest'||r.evaluation_status!=='exploratory_only'||!Array.isArray(r.predictions)||!Array.isArray(r.matrix)||!r.metrics) throw Error('Format hasil ML tidak sesuai.');
      const current=await mlDigest(JSON.stringify(mlEligibleSnapshot(sharedRows())));
      if (mlReport?.fingerprint!==r.fingerprint || mlReport?.created!==r.created) mlReportPage=0;
      mlReport=r;
      mlReportNotice=current===r.fingerprint?'Hasil terakhir tersimpan di Cloudflare D1. Sesuai data layak ML saat ini.':'Hasil pelatihan sebelumnya — dataset telah berubah. Proses dataset kembali di Streamlit untuk memperbarui hasil.';
    } catch(e) {mlReportNotice='Gagal mengambil hasil ML: '+e.message+(mlReport?' (menampilkan hasil terakhir)':'');}
  }
  function mlPaintReport() {
    if(currentView!=='ml'||mode!=='patient')return;
    const pred=mlPanelByTitle(/^Prediksi model$/i), ev=mlPanelByTitle(/^Evaluasi model$/i), cm=mlPanelByTitle(/^Confusion matrix$/i), output=mlPanelByTitle(/^Hasil prediksi Machine Learning$/i);
    if(!pred||!ev||!cm||!output)return;

    const r=mlReport, pct=v=>typeof v==='number'?(100*v).toFixed(1)+'%':'—';
    const cell=(label,value)=>`<div class="device-cell"><span>${escapeHTML(label)}</span><b>${escapeHTML(String(value))}</b></div>`;
    const last=r?.predictions[r.predictions.length-1];
    pred.innerHTML=`<div class="section-title" style="flex-wrap:wrap;gap:8px"><h3>Prediksi model</h3><span class="tag tag-${r?'green':'amber'}">${r?'Evaluasi tersedia':'Menunggu hasil Streamlit'}</span></div><div class="ml-grid ml-two">${cell('Contoh prediksi data uji',last?.label_prediksi??'Belum tersedia')}${cell('Confidence data uji',pct(last?.confidence))}${cell('Accuracy data uji',pct(r?.metrics.accuracy))}${cell('Data latih',r?r.train:'—')}${cell('Data uji',r?r.test:'—')}${cell('Algoritma','Random Forest')}</div><div class="button-row" style="flex-wrap:wrap;margin-top:14px"><button type="button" class="outline-btn" id="ml-report-refresh">Perbarui hasil ML</button></div><p class="sub" role="status">${escapeHTML(mlReportNotice||'Hasil pelatihan Streamlit diambil otomatis dari Cloudflare D1.')}</p><p class="sub">${r?`Snapshot: ${r.n} baris layak ML · ${r.synthetic} data sintetis · ${r.n-r.synthetic} catatan pengingat. `:''}Contoh prediksi berasal dari data uji, bukan prediksi live, diagnosis, atau bukti konsumsi obat. ${r?`Tersimpan: ${escapeHTML(fullTime(r.created))}.`:``}</p>`;
    pred.querySelector('#ml-report-refresh').onclick=()=>mlLoadData();
    ev.innerHTML=`<div class="section-title"><h3>Evaluasi model</h3><span class="sub">Random Forest</span></div><div class="ml-grid ml-two">${[['Accuracy','accuracy'],['Precision','precision'],['Recall','recall'],['F1-Score','f1']].map(([l,k])=>cell(l,pct(r?.metrics[k]))).join('')}</div><p class="sub">${r?'Split baris stratified 75:25; Precision, Recall, dan F1 macro. Fitur: menit jadwal. Evaluasi eksploratif, bukan uji sesi independen.':'Menunggu laporan pelatihan Streamlit.'}</p>`;
    cm.innerHTML=`<div class="section-title"><h3>Confusion matrix</h3></div><div class="table-wrap"><table class="history-table"><thead><tr><th>Aktual / Prediksi</th>${mlLabels.map(l=>`<th>${l}</th>`).join('')}</tr></thead><tbody>${mlLabels.map((l,i)=>`<tr><td>${l}</td>${mlLabels.map((_,j)=>`<td class="${i===j?'ml-diagonal':''}">${r?r.matrix[i][j]:'—'}</td>`).join('')}</tr>`).join('')}</tbody></table></div><p class="sub">${r?`${r.test} data uji · baris aktual, kolom prediksi.`:'Menunggu hasil evaluasi model.'}</p>`;
    const n=r?.predictions.length||0,pages=Math.max(1,Math.ceil(n/10));mlReportPage=Math.max(0,Math.min(mlReportPage,pages-1));const start=mlReportPage*10;
    output.innerHTML=`<div class="section-title" style="flex-wrap:wrap"><h3>Hasil prediksi Machine Learning</h3><button class="outline-btn" type="button" id="ml-result-export" ${r?'':'disabled'}>Ekspor hasil</button></div><div class="table-wrap"><table class="history-table"><thead><tr>${['ID','Label aktual','Hasil prediksi','Confidence','Evaluasi'].map(l=>`<th>${l}</th>`).join('')}</tr></thead><tbody>${r?r.predictions.slice(start,start+10).map(p=>`<tr><td>${p.id_uji}</td><td><span class="tag tag-${sharedColor(p.label_aktual)}">${p.label_aktual}</span></td><td><span class="tag tag-${sharedColor(p.label_prediksi)}">${p.label_prediksi}</span></td><td>${pct(p.confidence)}</td><td>${p.evaluasi}</td></tr>`).join(''):'<tr><td colspan="5">Belum ada hasil prediksi.</td></tr>'}</tbody></table></div>${r?`<div class="button-row" style="justify-content:space-between;margin-top:12px;flex-wrap:wrap"><span class="sub">${start+1}–${Math.min(n,start+10)} dari ${n} data uji</span><div class="button-row"><button type="button" class="outline-btn btn-small" id="ml-result-prev" ${mlReportPage===0?'disabled':''}>Sebelumnya</button><button type="button" class="outline-btn btn-small" id="ml-result-next" ${mlReportPage>=pages-1?'disabled':''}>Berikutnya</button></div></div>`:''}`;
    if(r){output.querySelector('#ml-result-prev').onclick=()=>{mlReportPage--;mlPaintReport();};output.querySelector('#ml-result-next').onclick=()=>{mlReportPage++;mlPaintReport();};output.querySelector('#ml-result-export').onclick=()=>{const cols=['id_uji','label_aktual','label_prediksi','confidence','evaluasi'];const csv=[cols.join(','),...r.predictions.map(p=>cols.map(k=>String(p[k])).join(','))].join('\n');const url=URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='TBreathe-hasil-prediksi.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};}
  }

  // MENCARI PANEL ML

  function mlPanelByTitle(pattern) {

    const h = [
      ...root.querySelectorAll('h2,h3,h4')
    ].find(x => pattern.test(x.textContent.trim()));

    return h?.closest('.panel');
  }


  // TAMPILAN DATA

  function mlMountData() {

    if (currentView !== 'ml' || mode !== 'patient') return;

    let p = mlPanelByTitle(
      /^(Data|Dataset(?: pengujian| training| ML)?|Pengelolaan dataset|Riwayat dataset|Data dataset|Data training)$/i
    );

    if (!p) {
      p = document.createElement('section');
      p.className = 'panel panel-pad';
      p.style.marginTop = '18px';
      root.append(p);
    }

    p.id = 'tb-ml-data';

    p.innerHTML = `

      <div class="section-title"
           style="flex-wrap:wrap;gap:8px">

        <h3>Data</h3>

        <div class="button-row" style="gap:8px">

          

          <button type="button"
                  class="outline-btn btn-small"
                  id="ml-export">
            Ekspor CSV
          </button>

        </div>
      </div>

      

      <form id="ml-controls"
            style="display:flex;gap:8px;flex-wrap:wrap;margin:12px 0">

        <input id="ml-search"
               placeholder="Cari data..."
               aria-label="Cari data"
               style="flex:1;min-width:140px;padding:9px;border:1px solid #e9edf3;border-radius:8px">

        <select id="ml-filter"
                aria-label="Filter status"
                style="padding:9px;border:1px solid #e9edf3;border-radius:8px">

          <option value="">Semua kondisi</option>

          ${sharedLabels.map(l => `
            <option>${l}</option>
          `).join('')}

        </select>

      </form>

      <p id="ml-message"
         class="sub"
         role="status"></p>

      <div class="table-wrap">

        <table class="history-table">

          <thead>
            <tr>
              <th>No.</th>
              <th>Aktivitas</th>
              <th>Jadwal</th>
              <th>Selisih (menit)</th>
              <th>PIR</th>
              <th>Tombol</th>
              <th>Durasi (detik)</th>
              <th>Status</th>
              <th>Tanggal jadwal</th>
            </tr>
          </thead>

          <tbody id="ml-rows"></tbody>

        </table>

      </div>

      <div class="button-row"
           style="justify-content:space-between;margin-top:12px;flex-wrap:wrap">

        <span class="sub" id="ml-total"></span>

        <div class="button-row">

          <button type="button"
                  class="outline-btn btn-small"
                  id="ml-prev">
            Sebelumnya
          </button>

          <button type="button"
                  class="outline-btn btn-small"
                  id="ml-next">
            Berikutnya
          </button>

        </div>

      </div>
    `;

    const q = id => p.querySelector('#' + id);

    q('ml-search').value = mlState.query;
    q('ml-filter').value = mlState.filter;

    q('ml-controls').onsubmit =
      e => e.preventDefault();

    q('ml-search').oninput = e => {
      mlState.query = e.target.value;
      mlState.page = 0;
      mlPaintData();
    };

    q('ml-filter').onchange = e => {
      mlState.filter = e.target.value;
      mlState.page = 0;
      mlPaintData();
    };

    q('ml-prev').onclick = () => {
      mlState.page--;
      mlPaintData();
    };

    q('ml-next').onclick = () => {
      mlState.page++;
      mlPaintData();
    };









    // EKSPOR CSV

    q('ml-export').onclick = () => exportCSV();

    mlPaintData();


  }


  // MENGAMBIL DATA DARI D1

  async function mlLoadData() {

    if (mode !== 'patient' || mlState.busy) return;

    mlState.busy = true;
    mlState.message = 'Memuat data...';

    mlPaintData();

    try {

      const d = await api('mlDatasets');

      if (!Array.isArray(d.dataset?.rows)) throw Error('Format data gabungan belum tersedia.');
      const seen = new Set();
      const rows = d.dataset.rows.filter(r => {
        if (!r || r.id_uji == null || seen.has(String(r.id_uji))) return false;
        seen.add(String(r.id_uji));
        return true;
      });
      mlState.data = {...d.dataset, rows, total_rows: rows.length};
      mlState.message = '';
      if(currentView==='ml') await mlLoadReport();

    } catch (err) {

      mlState.message = 'Gagal memperbarui: ' + err.message + (mlState.data ? ' (menampilkan data terakhir)' : '');

    } finally {

      mlState.busy = false;
      mlState.last = Date.now();

      mlPaintData();
    }
  }


  // TABEL DAN DISTRIBUSI RESPONS


  // TB_ML_GRAPH_V1

  function mlPaintGraphs(all) {

    const panel = mlPanelByTitle(/^Grafik respons$/i);

    if (!panel || panel.querySelector('#tb-ml-data')) return;

    if (!all.length) {
      panel.innerHTML = '<div class="section-title"><h3>Grafik respons</h3></div><p class="sub">Belum ada data.</p>';
      return;
    }

    const colors = [
      '#238e72',
      '#b17b28',
      '#bc6561'
    ];

    const counts = mlLabels.map(
      label => all.filter(r => r.label === label).length
    );

    const max = Math.max(1, ...counts);

    const bars = mlLabels.map((label, i) => {

      const height = counts[i] / max * 120;
      const x = 55 + i * 105;

      return `
        <rect x="${x}" y="${155-height}"
              width="48" height="${height}"
              rx="6" fill="${colors[i]}" opacity=".8"/>

        <text x="${x+24}" y="${148-height}"
              text-anchor="middle"
              font-size="13" fill="#385468">
          ${counts[i]}
        </text>

        <text x="${x+24}" y="175"
              text-anchor="middle"
              font-size="10" fill="#748497">
          ${label}
        </text>
      `;

    }).join('');

    const points = all.map((r, i) => ({
      i,
      value: r.selisih_menit == null || r.selisih_menit === '' ? NaN : Number(r.selisih_menit),
      label: r.label,
      confirmed: ['Tepat Waktu','Terlambat'].includes(r.label) && (r.origin === 'occurrence' ? !!r.confirmed_at : Number(r.tombol_ditekan) === 1)
    })).filter(p =>
      p.confirmed &&
      p.label !== 'Terlewat' &&
      Number.isFinite(p.value) &&
      p.value >= 0
    );

    const maxY = Math.max(
      1, ...points.map(p => p.value)
    );

    const dots = points.map(p => {

      const x = 38 + p.i /
        Math.max(1, all.length - 1) * 326;

      const y = 155 - p.value / maxY * 120;

      const color = colors[
        mlLabels.indexOf(p.label)
      ] || '#2e7eb3';

      return `
        <circle cx="${x}" cy="${y}" r="3"
                fill="${color}" opacity=".8">
          <title>
            Data ${p.i+1}: ${p.value} menit
          </title>
        </circle>
      `;

    }).join('');

    panel.innerHTML = `

      <div class="section-title">
        <h3>Grafik respons</h3>
      </div>

      <div style="
        display:grid;
        grid-template-columns:
          repeat(auto-fit,minmax(min(100%,280px),1fr));
        gap:16px">

        <div>
          <h4>Distribusi kelas</h4>

          <div style="
            border:1px solid #e9edf3;
            border-radius:12px;
            padding:12px">

            <svg viewBox="0 0 390 190"
                 style="width:100%;display:block"
                 role="img"
                 aria-label="Distribusi kelas respons">

              <line x1="32" y1="155"
                    x2="365" y2="155"
                    stroke="#dce5ed"/>

              ${bars}

            </svg>

          </div>
        </div>

        <div>
          <h4>Selisih respons</h4>

          <div style="
            border:1px solid #e9edf3;
            border-radius:12px;
            padding:12px">

            ${points.length ? `

              <svg viewBox="0 0 390 190"
                   style="width:100%;display:block"
                   role="img"
                   aria-label="Selisih waktu respons dalam menit">

                ${[0,1,2,3,4].map(i => {

                  const y = 155 - i * 30;

                  return `
                    <line x1="38" y1="${y}"
                          x2="364" y2="${y}"
                          stroke="#e9edf3"/>

                    <text x="30" y="${y+4}"
                          font-size="10"
                          text-anchor="end"
                          fill="#748497">
                      ${(maxY*i/4).toFixed(1)}
                    </text>
                  `;

                }).join('')}

                ${dots}

                <text x="200" y="180"
                      text-anchor="middle"
                      font-size="11"
                      fill="#748497">
                  Urutan data
                </text>

              </svg>

            ` : '<p>Belum ada respons terkonfirmasi.</p>'}

          </div>
        </div>

      </div>

      <p class="sub" style="margin-top:10px">
        Selisih dalam menit;
        hanya catatan respons terkonfirmasi dengan selisih tersedia. Grafik kelas tidak memasukkan ${sharedPending()} catatan yang belum memiliki label akhir.
      </p>

    `;
  }

  function mlPaintData() {

    if (currentView !== 'ml') return;

    const p = root.querySelector('#tb-ml-data');

    if (!p) return;

    const q = id => p.querySelector('#' + id);

    const all = sharedRows();
    mlPaintGraphs(all);
    mlPaintReport();

    const search = mlState.query.trim().toLowerCase();

    const rows = all.filter(r =>

      (!mlState.filter || r.label === mlState.filter) &&

      mlCols.some(c =>
        String(r[c] ?? '').toLowerCase().includes(search)
      )
    );

    const pages = Math.max(
      1, Math.ceil(rows.length / 10)
    );

    mlState.page = Math.max(
      0, Math.min(mlState.page, pages - 1)
    );

    const start = mlState.page * 10;

    q('ml-rows').innerHTML = rows.length

      ? rows.slice(start, start + 10).map(r => `

          <tr>
            <td>${all.indexOf(r) + 1}</td>
            ${mlCols.slice(1).map(c => `<td>${sharedDisplay(c === 'aktivitas' ? displayActivity(r) : r[c])}${c === 'aktivitas' && r.origin === 'simulation' ? '<div class="sub" style="font-size:11px">Data sintetis</div>' : ''}</td>`).join('')}
            <td>${r.scheduled_at ? escapeHTML(sharedDay(r)) : '—'}</td>
          </tr>

        `).join('')

      : '<tr><td colspan="9">Belum ada data.</td></tr>';

    q('ml-message').textContent = [mlState.message, mlState.data ? sharedNote() : ''].filter(Boolean).join(' · ');

    q('ml-total').textContent = rows.length

      ? `${start + 1}-${Math.min(start + 10, rows.length)} dari ${rows.length} data`

      : '0 data';



    q('ml-export').disabled =
      mlState.busy || !all.length;

    q('ml-prev').disabled = mlState.page === 0;

    q('ml-next').disabled = mlState.page >= pages - 1;


    // DISTRIBUSI RESPONS

    let panel = mlPanelByTitle(
      /^Distribusi (?:respons|kelas|data|label)(?:.*)?$/i
    );

    if (!panel || panel === p || panel.contains(p)) {

      panel = root.querySelector('#tb-ml-distribution');

      if (!panel) {

        panel = document.createElement('section');

        panel.className = 'panel panel-pad';
        panel.id = 'tb-ml-distribution';
        panel.style.marginBottom = '18px';

        p.before(panel);
      }
    }

    const colors = [
      ['#e8f8f0', '#238e72'],
      ['#fff6e6', '#b17b28'],
      ['#fff0ec', '#bc6561']
    ];

    const counts = mlLabels.map(
      l => all.filter(r => r.label === l).length
    );

    panel.innerHTML = `

      <div class="section-title">

        <h3>Distribusi respons</h3>

        <span class="sub">
          ${all.length ? all.length + ' data' : 'Belum ada data'}
        </span>

      </div>

      <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px">

        ${mlLabels.map((l, i) => {

          const percent = all.length

            ? 100 * counts[i] / all.length

            : 0;

          return `

            <div style="
              background:${colors[i][0]};
              color:${colors[i][1]};
              padding:14px;
              border-radius:12px;
              min-width:0;
              overflow-wrap:anywhere">

              <span>${l}</span>

              <b style="display:block;font-size:24px">
                ${all.length ? counts[i] : '—'}
              </b>

              <small>
                ${all.length ? percent.toFixed(1) + '%' : '—'}
              </small>

              <div style="height:6px;background:#ffffff88;border-radius:4px;margin-top:8px">

                <div style="
                  height:6px;
                  width:${percent}%;
                  background:${colors[i][1]};
                  border-radius:4px">
                </div>

              </div>

            </div>

          `;
        }).join('')}

      </div>
      <p class="sub" style="margin-top:10px">${all.length ? `Belum Dikonfirmasi: ${sharedCount('Belum Dikonfirmasi')} · Menunggu: ${sharedCount('Menunggu')}. Persentase dihitung dari ${all.length} data.` : ''}</p>
    `;
  }


  // MEMPERTAHANKAN HALAMAN ML SEBELUMNYA

  function viewML() {

    queueMicrotask(mlMountData);

    return tbMlOriginalView();
  }

  function tbMlOriginalView() {

    const labels = [
      'Tepat Waktu',
      'Terlambat',
      'Terlewat'
    ];

    const cell = (label, value = '&mdash;') => `
      <div class="device-cell">
        <span>${label}</span>
        <b>${value}</b>
      </div>
    `;

    const empty = (title, detail) => `
      <div class="empty-state">
        ${icons('activity')}
        <b>${title}</b>
        <span>${detail}</span>
      </div>
    `;

    const table = (headers, message) => `
      <div class="table-wrap">
        <table class="history-table">
          <thead>
            <tr>
              ${headers.map(h => `<th>${h}</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td colspan="${headers.length}"
                  style="text-align:center;padding:28px">
                ${message}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    `;

    return `
      <div class="tb-ml">

        <style>

          .tb-ml {
            display:grid;
            gap:18px;
            min-width:0;
          }

          .tb-ml .panel {
            min-width:0;
            margin:0;
          }

          .tb-ml .ml-grid {
            display:grid;
            gap:16px;
            align-items:stretch;
            margin-top:0;
          }

          .tb-ml .ml-two {
            grid-template-columns:repeat(2,minmax(0,1fr));
          }

          .tb-ml .ml-three {
            grid-template-columns:repeat(3,minmax(0,1fr));
          }

          .tb-ml .device-cell {
            box-sizing:border-box;
            min-width:0;
            overflow-wrap:anywhere;
          }

          .tb-ml .ml-response {
            min-height:110px;
            display:flex;
            flex-direction:column;
            justify-content:space-between;
            border:0;
          }

          .tb-ml .ml-response span {
            font-size:12px;
            line-height:1.5;
            color:inherit;
            margin:0;
          }

          .tb-ml .ml-response b {
            font-size:26px;
            color:inherit;
          }

          .tb-ml .ml-green {
            background:#e7f4eb;
            color:#32816d;
          }

          .tb-ml .ml-amber {
            background:#fdf2dc;
            color:#947023;
          }

          .tb-ml .ml-red {
            background:#fbeaec;
            color:#b34f55;
          }

          .tb-ml .ml-heading {
            flex-wrap:wrap;
          }

          .tb-ml .ml-actions {
            display:flex;
            align-items:center;
            gap:8px;
            flex-wrap:wrap;
          }

          .tb-ml .ml-actions .outline-btn {
            padding:7px 12px;
            min-height:32px;
            text-decoration:none;
            font-size:12px;
          }

          .tb-ml button:disabled,
          .tb-ml input:disabled,
          .tb-ml select:disabled {
            opacity:.58;
            cursor:not-allowed;
          }

          .tb-ml .ml-tools {
            display:flex;
            gap:10px;
            flex-wrap:wrap;
            margin-bottom:14px;
          }

          .tb-ml .ml-tools input,
          .tb-ml .ml-tools select {
            border:1px solid #dbe5ed;
            border-radius:9px;
            background:#fff;
            color:inherit;
            padding:9px 11px;
            font:inherit;
            font-size:12px;
            min-width:0;
          }

          .tb-ml .ml-tools input {
            flex:1 1 180px;
          }

          .tb-ml .ml-footer {
            display:flex;
            align-items:center;
            justify-content:space-between;
            gap:8px;
            flex-wrap:wrap;
            margin-top:14px;
          }

          .tb-ml .ml-chart {
            min-height:150px;
            border:1px solid #e2eef7;
            border-radius:12px;
            display:grid;
            align-content:center;
          }

          .tb-ml .history-table th {
            white-space:nowrap;
          }

          .tb-ml .ml-dataset .history-table {
            min-width:800px;
          }

          .tb-ml .table-wrap {
            overflow-x:auto;
          }

          .tb-ml .ml-matrix .history-table td:not(:first-child) {
            text-align:center;
            background:#f7fafd;
          }

          .tb-ml .ml-matrix .history-table td.ml-diagonal {
            background:#e7f1f9;
          }

          @media(max-width:760px) {

            .tb-ml .ml-grid {
              gap:10px;
            }

            .tb-ml .ml-response {
              padding:12px;
              min-height:100px;
            }

          }

          @media(max-width:520px) {

            .tb-ml .ml-three,
            .tb-ml .ml-charts {
              grid-template-columns:1fr;
            }

            .tb-ml .ml-response {
              min-height:88px;
            }

          }

        </style>

        <div class="page-intro" style="margin:0">
          <h2>Analisis Machine Learning</h2>
          <p>Analisis pola respons terhadap pengingat.</p>
        </div>

        <!-- PREDIKSI MODEL -->

        <section class="panel panel-pad">

          <div class="section-title">
            <h3>Prediksi model</h3>
            <span class="tag tag-amber">Belum dilatih</span>
          </div>

          <div class="ml-grid ml-two">

            ${cell('Prediksi terakhir','Belum tersedia')}
            ${cell('Confidence')}
            ${cell('Accuracy')}
            ${cell('Data latih','Belum tersedia')}

          </div>

          <p class="sub">
            Prediksi respons bukan diagnosis
            atau bukti konsumsi obat.
          </p>

        </section>

        <!-- DISTRIBUSI RESPONS -->

        <section class="panel panel-pad">

          <div class="section-title">
            <h3>Distribusi respons</h3>
            <span class="sub">Belum ada data</span>
          </div>

          <div class="ml-grid ml-three">

            ${labels.map((label,i) => `

              <div class="device-cell ml-response
                ${['ml-green','ml-amber','ml-red'][i]}">

                <span>${label}</span>
                <b>&mdash;</b>
                <span>Persentase: &mdash;</span>

              </div>

            `).join('')}

          </div>

        </section>

        <!-- EVALUASI MODEL -->

        <section class="panel panel-pad">

          <div class="section-title">
            <h3>Evaluasi model</h3>
            <span class="sub">Random Forest</span>
          </div>

          <div class="ml-grid ml-two">

            ${[
              'Accuracy',
              'Precision',
              'Recall',
              'F1-Score'
            ].map(x => cell(x)).join('')}

          </div>

        </section>

        <!-- GRAFIK RESPONS -->

        <section class="panel panel-pad">

          <div class="section-title">
            <h3>Grafik respons</h3>
          </div>

          <div class="ml-grid ml-two ml-charts">

            <div>
              <h4>Distribusi kelas</h4>

              <div class="ml-chart">
                ${empty(
                  'Belum ada data',
                  'Grafik muncul setelah data tersedia.'
                )}
              </div>
            </div>

            <div>
              <h4>Riwayat respons</h4>

              <div class="ml-chart">
                ${empty(
                  'Belum ada riwayat',
                  'Menunggu data respons.'
                )}
              </div>
            </div>

          </div>

        </section>

        <!-- CONFUSION MATRIX -->

        <section class="panel panel-pad ml-matrix">

          <div class="section-title">
            <h3>Confusion matrix</h3>
          </div>

          <div class="table-wrap">

            <table class="history-table">

              <thead>
                <tr>
                  <th>Aktual / Prediksi</th>

                  ${labels.map(l => `
                    <th>${l}</th>
                  `).join('')}

                </tr>
              </thead>

              <tbody>

                ${labels.map((l,i) => `

                  <tr>
                    <td>${l}</td>

                    ${labels.map((_,j) => `
                      <td class="${i===j?'ml-diagonal':''}">
                        &mdash;
                      </td>
                    `).join('')}

                  </tr>

                `).join('')}

              </tbody>

            </table>

          </div>

          <p class="sub">
            Menunggu hasil evaluasi model.
          </p>

        </section>

        <!-- DATA RESPONS -->

        <section class="panel panel-pad ml-dataset">

          <div class="section-title ml-heading">

            <div>
              <h3>Data</h3>
              <p class="sub">Belum ada data &middot; 8 kolom</p>
            </div>

            <div class="ml-actions">

              

              <button class="outline-btn"
                      type="button"
                      disabled>
                Ekspor CSV
              </button>

            </div>

          </div>

          <div class="ml-tools">

            <input type="search"
                   aria-label="Cari data"
                   placeholder="Cari data..."
                   disabled>

            <select aria-label="Filter kondisi" disabled>

              <option>Semua kondisi</option>

              ${labels.map(l => `
                <option>${l}</option>
              `).join('')}

            </select>

          </div>

          ${table(
            [
              'ID',
              'Aktivitas',
              'Jadwal',
              'Selisih (menit)',
              'PIR',
              'Tombol',
              'Respons (detik)',
              'Label'
            ],
            'Belum ada data yang terhubung.'
          )}

          <div class="ml-footer">

            <span class="sub">0 data</span>

            <div class="ml-actions">

              <button class="outline-btn"
                      type="button"
                      disabled>
                Sebelumnya
              </button>

              <button class="outline-btn"
                      type="button"
                      disabled>
                Berikutnya
              </button>

            </div>

          </div>

          <p class="sub">
            Gunakan catatan prototipe anonim.
            Ekspor, pencarian dan filter aktif
            setelah integrasi data selesai.
          </p>

        </section>

        <!-- HASIL PREDIKSI -->

        <section class="panel panel-pad">

          <div class="section-title ml-heading">

            <h3>Hasil prediksi Machine Learning</h3>

            <div class="ml-actions">

              <button class="outline-btn"
                      type="button"
                      disabled>
                Ekspor hasil
              </button>

            </div>

          </div>

          ${table(
            [
              'ID',
              'Label aktual',
              'Hasil prediksi',
              'Confidence',
              'Evaluasi'
            ],
            'Belum ada hasil prediksi.'
          )}

          <p class="sub">
            Hasil ditampilkan setelah training
            dan evaluasi terhubung.
          </p>

        </section>

      </div>
    `;
  }


  // ============================================
  // PENGINGAT BERIKUTNYA
  // ============================================

  function countdownText(o) {

    const m = Math.round(
      (o.due - Date.now()) / 60000
    );

    return m <= 0
      ? 'Sekarang'
      : m < 60
        ? `dalam ${m} menit`
        : `dalam ${Math.floor(m / 60)} jam ${m % 60} menit`;
  }

  function nextCard() {

    const now = Date.now();

    const list = pending()
      .slice()
      .sort((a, b) => a.due - b.due);

    const o = list.find(x => now >= x.due) || list[0];

    if (!o) {

      return `

        <section class="panel panel-pad next-card">

          <div class="section-title">

            <div>

              <h3>Pengingat berikutnya</h3>

              <p class="sub">

                ${
                  schedules().length
                    ? 'Semua pengingat hari ini sudah dikonfirmasi atau belum ada yang tersisa.'
                    : 'Belum ada jadwal. Tambahkan jadwal agar pengingat berjalan saat halaman aktif.'
                }

              </p>

            </div>

          </div>

          <button class="outline-btn" data-view="schedule">
            ${icons('calendar')} Kelola jadwal
          </button>

        </section>

      `;
    }

    const isDue = now >= o.due;

    return `

      <section class="panel panel-pad next-card ${
        isDue ? 'is-due' : ''
      }">

        <div class="section-title">

          <div>

            <h3>Pengingat berikutnya</h3>

            <p class="sub">
              ${escapeHTML(o.name)} · ${localTime(o.due)}
            </p>

          </div>

          ${statusTag(statusOf(o))}

        </div>

        <div class="next-main">

          <div>

            <span class="next-label">
              ${isDue ? 'Menunggu konfirmasi Anda' : 'Dimulai'}
            </span>

            <strong class="next-time"
                    id="next-countdown"
                    data-due="${o.due}">

              ${isDue ? 'Sekarang' : countdownText(o)}

            </strong>

          </div>

          ${
            isDue

              ? `<button class="primary-btn next-confirm"
                         data-action="confirm-occ"
                         data-key="${escapeHTML(o.key)}">

                   ${icons('check')} Saya sudah konfirmasi

                 </button>`

              : ''
          }

        </div>

        <p class="sub">
          Konfirmasi adalah catatan dari pengguna,
          bukan bukti obat sudah diminum.
        </p>

      </section>

    `;
  }


  // ============================================
  // HALAMAN RINGKASAN PASIEN
  // ============================================

  function viewHome() {

    return `

      <div class="welcome-line">

        <strong>
          Halo, selamat datang!
          <span aria-hidden="true">✳</span>
        </strong>

        <span>${longDate()}</span>

      </div>

      <section class="hero">

        <div class="hero-copy">

          <span class="micro-tag">
            TBreathe · SAHABAT PENGOBATAN
          </span>

          <h2>
            Hari yang baik dimulai dari langkah kecil.
          </h2>

          <p>
            Atur pengingat, catat konfirmasi,
            dan tetap terhubung dengan pendamping
            yang kamu pilih.
          </p>

        </div>

        <div class="hero-art" aria-hidden="true">

          <span class="spark-1">${icons('spark')}</span>

          <div class="device">

            <div class="device-top"></div>

            <div class="device-screen">

              ${icons('heart')}

              <span>TBreathe<br/>you're cared for</span>

            </div>

            <div class="device-led"></div>

          </div>

          <span class="spark-2">${icons('spark')}</span>

        </div>

      </section>

      ${supportBanner()}

      <div class="stat-grid">

        <section class="panel stat-card">

          <div class="stat-head">

            <span class="stat-icon">
              ${icons('clock')}
            </span>

          </div>

          <span class="stat-sub">Jadwal hari ini</span>

          <div class="stat-value">
            ${activeToday().length}
          </div>

          <span class="stat-note">
            Jadwal tersimpan di akun
          </span>

        </section>

        <section class="panel stat-card">

          <div class="stat-head">

            <span class="stat-icon green">
              ${icons('check-circle')}
            </span>

          </div>

          <span class="stat-sub">
            Konfirmasi hari ini
          </span>

          <div class="stat-value">
            ${activeToday().filter(o => o.confirmedAt).length}
            /${activeToday().length}
          </div>

          <span class="stat-note">
            Berdasarkan input pengguna
          </span>

        </section>

        <section class="panel stat-card">

          <div class="stat-head">

            <span class="stat-icon green">
              ${icons('users')}
            </span>

          </div>

          <span class="stat-sub">
            Pendamping keluarga
          </span>

          <div class="stat-value">
            ${state.consent ? 'Diizinkan' : 'Belum aktif'}
          </div>

          <span class="stat-note">
            Kelola izin di pengaturan
          </span>

        </section>

      </div>

      <div class="two-columns">

        <section class="panel panel-pad">

          <div class="section-title">

            <h3>Jadwal hari ini</h3>

            <button class="section-link" data-view="schedule">
              Kelola ${icons('arrow')}
            </button>

          </div>

          ${occurrenceRows(activeToday(), true)}

        </section>

        <section class="panel panel-pad">

          <div class="section-title">

            <h3>Aktivitas terbaru</h3>

            <button class="section-link" data-view="activity">
              Lihat semua ${icons('arrow')}
            </button>

          </div>

          ${recentRows(3)}

        </section>

      </div>

      ${nextCard()}

      <section class="panel panel-pad"
               style="margin-top:18px">

        <div class="section-title">

          <div>
            <h3>Ringkasan respons</h3>
            <p class="sub">Seluruh catatan pengingat</p>
          </div>

          <span class="tag tag-blue">${mlState.data ? sharedRows().length + ' data' : '—'}</span>

        </div>

        ${sharedCountsHTML()}

      </section>

      ${physicalPanel(true)}

      ${responseDashboard()}

    `;
  }


  // ============================================
  // HALAMAN JADWAL PENGOBATAN
  // ============================================

  function viewSchedule() {

    const e = schedules().find(x => x.id === editId);

    const opts = (a, v) =>
      a.map(([k, l]) => `

        <option value="${k}"
                ${String(k) === String(v) ? 'selected' : ''}>

          ${l}

        </option>

      `).join('');

    return `

      <div class="page-intro">

        <h2>Jadwal pengobatan</h2>

        <p>
          Atur jadwal pengingat.
          Gunakan data simulasi selama pengujian.
        </p>

      </div>

      <section class="panel panel-pad">

        <div class="section-title">
          <h3>${e ? 'Edit jadwal' : 'Tambah jadwal'}</h3>
        </div>

        <form id="schedule-form">

          <div class="form-grid">

            <div class="field">

              <label for="med-name">
                Nama pengingat
              </label>

              <input id="med-name"
                     name="name"
                     maxlength="60"
                     required
                     value="${escapeHTML(e?.name || '')}"
                     placeholder="Pengingat obat pagi">

            </div>

            <div class="field">

              <label for="schedule-time">
                Jam pengingat (WIB)
              </label>

              <input type="time"
                     id="schedule-time"
                     name="time"
                     required
                     value="${escapeHTML(e?.time || '08:00')}">

            </div>

            <div class="field">

              <label for="repeat">
                Pengulangan
              </label>

              <select id="repeat" name="repeat">

                ${opts([
                  ['daily', 'Setiap hari'],
                  ['weekdays', 'Senin–Jumat'],
                  ['once', 'Sekali']
                ], e?.repeat || 'daily')}

              </select>

            </div>

            <div class="field">

              <label for="start">Tanggal mulai</label>

              <input type="date"
                     id="start"
                     name="start"
                     required
                     value="${escapeHTML(e?.start || today())}">

            </div>

            <div class="field">

              <label for="end">
                Tanggal akhir (opsional)
              </label>

              <input type="date"
                     id="end"
                     name="end"
                     value="${escapeHTML(e?.end || '')}">

            </div>

            <div class="field">

              <label for="repeat-at">
                Pengingat ulang setelah
              </label>

              <select id="repeat-at" name="repeatAt">

                ${opts([
                  [1, '1 menit'],
                  [5, '5 menit'],
                  [10, '10 menit']
                ], e?.repeatAt || 5)}

              </select>

            </div>

            <div class="field">

              <label for="grace">
                Peringatan keluarga setelah
              </label>

              <select id="grace" name="grace">

                ${opts([
                  [5, '5 menit'],
                  [10, '10 menit'],
                  [15, '15 menit'],
                  [30, '30 menit']
                ], e?.grace || 15)}

              </select>

            </div>

          </div>

          <p class="sub" style="margin-top:12px">

            Jadwal tersimpan di server. ESP32 menerima jadwal berikutnya
            atau pengingat aktif secara berkala. Status diperbarui setelah
            perangkat mengonfirmasi penerimaan; jadwal lain menunggu giliran.
            Mode offline belum aktif.

          </p>

          <div class="button-row" style="margin-top:16px">

            <button class="primary-btn" type="submit">
              ${icons('check')} Simpan jadwal
            </button>

            ${
              e
                ? `<button type="button"
                           class="outline-btn"
                           data-action="schedule-cancel">
                     Batal edit
                   </button>`
                : ''
            }

          </div>

        </form>

      </section>

      <section id="schedule-list-panel" class="panel panel-pad"
               style="margin-top:18px">

        <div class="section-title">
          <h3>Jadwal tersimpan</h3>
        </div>

        ${schedules().length

          ? schedules().map(x => `

            <div class="tb-dose">

              <div>

                <b>
                  ${escapeHTML(x.name)} · ${escapeHTML(x.time)}
                </b>

                <small>

                  ${({
                    daily: 'Setiap hari',
                    weekdays: 'Senin–Jumat',
                    once: 'Sekali'
                  })[x.repeat]}

                  · ${escapeHTML(x.start)}

                  ${x.end ? ' s.d. ' + escapeHTML(x.end) : ''}

                  · ${x.enabled ? 'Aktif' : 'Nonaktif'}

                  · ${escapeHTML(window.TBApi.scheduleSyncLabel(x))}

                </small>

              </div>

              <div class="button-row">

                <button class="outline-btn btn-small"
                        data-action="schedule-edit"
                        data-key="${escapeHTML(x.id)}">
                  Edit
                </button>

                <button class="outline-btn btn-small"
                        data-action="schedule-toggle"
                        data-key="${escapeHTML(x.id)}">
                  ${x.enabled ? 'Nonaktifkan' : 'Aktifkan'}
                </button>

              </div>

            </div>

          `).join('')

          : `<div class="empty-state">
               Belum ada jadwal. Tambahkan jadwal di atas.
             </div>`
        }

      </section>

      <section id="schedule-today-panel" class="panel panel-pad"
               style="margin-top:18px">

        <div class="section-title">
          <h3>Pengingat hari ini</h3>
        </div>

        ${occurrenceRows(activeToday(), true)}

      </section>

      ${
        unresolvedAlerts().some(o => o.day !== today())

          ? `<section id="schedule-previous-panel" class="panel panel-pad"
                      style="margin-top:18px">

               <h3>Konfirmasi jadwal sebelumnya</h3>

               ${occurrenceRows(
                 unresolvedAlerts().filter(o => o.day !== today()),
                 true
               )}

             </section>`

          : ''
      }

    `;
  }


  // ============================================
  // HALAMAN RIWAYAT AKTIVITAS
  // ============================================

  function viewActivity() {
    const rows = newestResponseRows(rowsForResponsePeriod(sharedRows(),mlState.historyPeriod,mlState.historyOffset));
    const pages = Math.max(1, Math.ceil(rows.length / 10));
    mlState.historyPage = Math.max(0, Math.min(mlState.historyPage, pages-1));
    const start = mlState.historyPage * 10;
    return `
      <div class="page-intro"><h2>Riwayat aktivitas</h2><p>Catatan respons pengingat · terbaru ke terlama berdasarkan waktu jadwal.</p></div>
      <section class="panel panel-pad">
        <div class="section-title"><div><h3>Aktivitas tercatat</h3><p class="sub">${mlState.data ? rows.length + ' data' : '—'}</p></div>
          <button class="outline-btn btn-small" data-action="export" ${rows.length ? '' : 'disabled'}>${icons('download')} Ekspor CSV periode</button>
        </div>
        ${responsePeriodButtons('history-period',mlState.historyPeriod,true)}
        <p class="sub" style="margin:10px 0">${mlState.historyPeriod==='all'?'Seluruh tanggal · catatan tanpa tanggal di akhir':escapeHTML(responsePeriodText(responsePeriod(mlState.historyPeriod,mlState.historyOffset)))+' · WIB'}</p>
        ${mlState.historyPeriod!=='all'?`<div class="button-row" style="margin-bottom:12px;flex-wrap:wrap"><button class="outline-btn btn-small" data-action="history-period-previous">‹ Periode sebelumnya</button><button class="outline-btn btn-small" data-action="history-period-next" ${mlState.historyOffset>=0?'disabled':''}>Berikutnya ›</button></div>`:''}
        ${mlState.message ? `<p class="sub">${escapeHTML(mlState.message)}</p>` : ''}
        ${rows.length ? `<div class="table-wrap"><table class="history-table"><thead><tr><th>No.</th><th>Aktivitas</th><th>Tanggal jadwal</th><th>Jadwal</th><th>Konfirmasi</th><th>Status</th></tr></thead><tbody>
        ${rows.slice(start,start+10).map((r,i) => `<tr><td>${start+i+1}</td><td>${sharedDisplay(displayActivity(r))}${r.origin === 'simulation' ? '<div class="sub" style="font-size:11px">Data sintetis</div>' : ''}</td><td>${r.scheduled_at ? escapeHTML(shortDate(r.scheduled_at)) : '—'}</td><td>${sharedDisplay(r.jam_jadwal)}</td><td>${r.confirmed_at ? escapeHTML(fullTime(r.confirmed_at)) : '—'}</td><td><span class="tag tag-${sharedColor(r.label)}">${sharedDisplay(r.label)}</span></td></tr>`).join('')}
        </tbody></table></div><div class="button-row" style="justify-content:space-between;margin-top:12px;flex-wrap:wrap"><span class="sub">${start+1}–${Math.min(start+10,rows.length)} dari ${rows.length} data</span><div class="button-row"><button class="outline-btn btn-small" data-action="history-prev" ${mlState.historyPage===0?'disabled':''}>Sebelumnya</button><button class="outline-btn btn-small" data-action="history-next" ${mlState.historyPage>=pages-1?'disabled':''}>Berikutnya</button></div></div>` : `<div class="empty-state">${icons('activity')}<b>${mlState.data?'Belum ada riwayat':'Data belum tersedia'}</b></div>`}
      </section>
      <div class="note" style="margin-top:17px">${icons('info')} ${escapeHTML(sharedNote())} Tanggal pada data sintetis dapat berupa tanggal contoh. Waktu konfirmasi yang tidak tersedia tetap kosong.</div>
    `;
  }


  // ============================================
  // ASISTEN TBREATHE
  // ============================================

  function reply(text) {

    const q = text.toLowerCase();

    if (mode === 'family' && !state.consent) {

      return 'Izin pasien belum diberikan.';
    }

    if (/dosis|ganti obat|lupa|terlewat|putus/.test(q)) {

      return 'Hubungi petugas kesehatan untuk arahan jadwal atau dosis yang terlewat. TBreathe tidak menentukan terapi.';
    }

    if (/jadwal|kapan|berikut/.test(q)) {

      return pending()
        .map(
          o => o.name + ' pukul ' + localTime(o.due)
        )
        .join('; ') ||
        'Tidak ada pengingat yang menunggu konfirmasi hari ini.';
    }

    if (/7 hari|tujuh hari|minggu/.test(q)) {

      const days = new Set(last7().map(localDay));

      const rows = occurrences().filter(o =>
        days.has(o.day) &&
        !o.cancelled &&
        o.due <= Date.now()
      );

      const confirmed = rows.filter(
        o => o.confirmedAt
      ).length;

      return 'Dalam 7 hari terakhir, ' +
        confirmed + ' dari ' + rows.length +
        ' pengingat yang telah tiba tercatat dikonfirmasi dalam data yang tersedia. Ini bukan bukti obat ditelan.';
    }

    if (
      /keluarga|pendamping|pmo|notifikasi|status|konfirmasi|riwayat|minggu|ringkas/.test(q)
    ) {

      return 'Konfirmasi tercatat: ' +
        occurrences().filter(o => o.confirmedAt).length +
        '. Ini bukan bukti obat ditelan.';
    }

    if (/pir|gerak|sensor|perangkat/.test(q)) {

      return 'Status perangkat: ' +
        physicalLabel() +
        '. PIR hanya mendeteksi gerakan.';
    }

    return '';
  }

  async function sendAssistant(question) {

    const q = String(question || '').trim().slice(0, 240);

    if (!q || assistantBusy) return;

    if (mode === 'family' && !state.consent) {
      toast('Izin pasien belum diberikan.', 'warn');
      return;
    }

    const selectedPatient = patientId;

    const history = chats
      .slice(1)
      .slice(-8)
      .filter(c => c && typeof c.text === 'string' && c.text.trim())
      .map(c => ({
        role: c.role === 'bot' ? 'model' : 'user',
        text: c.text.trim().slice(0, 400)
      }));

    const payload = {
      question: q,
      history
    };

    if (mode === 'family' && selectedPatient) {
      payload.patientId = selectedPatient;
    }

    const message = {
      role: 'bot',
      text: 'Menghubungi asisten TBreathe...'
    };

    assistantBusy = true;

    chats.push(
      {role: 'mine', text: q},
      message
    );

    if (currentView === 'assistant') render();

    try {

      const result = await api(
        'assistant',
        'POST',
        payload
      );

      if (
        !['gemini', 'gemini-mock'].includes(result.provider) ||
        typeof result.reply !== 'string' ||
        !result.reply.trim()
      ) {
        throw Error('Respons asisten tidak sesuai.');
      }

      if (
        chats.includes(message) &&
        (mode !== 'family' ||
          (state.consent && patientId === selectedPatient))
      ) {
        message.text = result.reply.trim();
      }

    } catch (error) {

      if (
        chats.includes(message) &&
        (mode !== 'family' ||
          (state.consent && patientId === selectedPatient))
      ) {
        message.text =
          error && error.status === 403 && error.message
            ? error.message
            : 'Koneksi asisten belum berhasil. Silakan coba lagi sebentar, ya.';
      }

    } finally {

      if (
        mode === 'family' &&
        (!state.consent || patientId !== selectedPatient)
      ) {
        if (chats.includes(message)) {
          chats = chats.slice(0, 1);
        }
      }

      assistantBusy = false;

      if (currentView === 'assistant') render();
    }
  }


  function viewAssistant() {

    return `

      <div class="page-intro">

        <h2>Tanya TBreathe</h2>

        <p>
          Tanya seputar jadwal simulasi, riwayat, perangkat, atau edukasi umum TBC.
        </p>

      </div>

      <section class="panel chat-panel">

        <div class="chat-head">

          <div class="chat-mascot">
            ${icons('spark')}
          </div>

          <div>

            <strong>Asisten TBreathe</strong>

            <small>
              Didukung Gemini AI (Data Simulasi)
            </small>

          </div>

        </div>

        <div class="chat-body" id="chat-body">

          ${chats.map(c => `

            <div class="chat-bubble ${c.role === 'bot' ? 'bot' : 'mine'}">${escapeHTML(c.text).trim().replace(/\n/g, '<br>')}</div>

          `).join('')}

        </div>

        <div class="chat-footer">

          <div class="suggested-prompts">

            <button class="suggestion"
                    data-question="Kapan jadwal berikutnya?">
              Jadwal berikutnya
            </button>

            <button class="suggestion"
                    data-question="Ringkas riwayat 7 hari">
              Ringkasan 7 hari
            </button>

            <button class="suggestion"
                    data-question="Bagaimana jika lupa jadwal pengobatan?">
              Lupa pengobatan
            </button>

          </div>

          <form id="chat-form" class="chat-composer">

            <input class="chat-input"
                   id="chat-input"
                   name="question"
                   placeholder="Ketik pertanyaan tentang TBreathe..."
                   maxlength="240"
                   required
                   autocomplete="off"
                   aria-label="Tulis pesan untuk TBreathe" ${assistantBusy ? 'disabled' : ''}>

            <button class="send-btn"
                    type="submit"
                    aria-label="Kirim pesan" ${assistantBusy ? 'disabled' : ''}>

              ${icons('send')}

            </button>

          </form>

        </div>

      </section>

      <div class="note" style="margin-top:15px">

        ${icons('shield')}

        Jangan masukkan data kesehatan asli
        atau informasi rahasia.

      </div>

    `;
  }

  // ============================================
  // PEMBATASAN AKSES KELUARGA
  // ============================================

  function famPage(h, p, inner) {

    return `

      <div class="page-intro">
        <h2>${h}</h2>
        <p>${p}</p>
      </div>

      ${
        state.consent

          ? inner

          : `<section class="panel panel-pad">

               <div class="empty-state">

                 ${icons('shield')}

                 <b>Izin pasien belum diberikan</b>

                 <span>
                   Informasi disembunyikan.
                   Persetujuan hanya dapat diubah
                   melalui akun pasien.
                 </span>

               </div>

             </section>`
      }

    `;
  }


  // ============================================
  // JADWAL PASIEN - KELUARGA
  // ============================================

  function viewFamSchedule() {

    const rep = {
      daily: 'Setiap hari',
      weekdays: 'Senin–Jumat',
      once: 'Sekali'
    };

    return famPage(

      'Jadwal pasien',

      'Hanya untuk dilihat. Jadwal diatur oleh pasien sesuai petunjuk tenaga kesehatan.',

      `

        <section class="panel panel-pad">

          <div class="section-title">

            <h3>Daftar jadwal</h3>

            <span class="tag tag-neutral">
              BACA-SAJA
            </span>

          </div>

          ${schedules().length

            ? schedules().map(x => `

              <div class="tb-dose">

                <div>

                  <b>
                    ${escapeHTML(x.name)}
                    · ${escapeHTML(x.time)}
                  </b>

                  <small>

                    ${rep[x.repeat] || ''}

                    · ${escapeHTML(x.start)}

                    ${x.end ? ' s.d. ' + escapeHTML(x.end) : ''}

                    · ${x.enabled ? 'Aktif' : 'Nonaktif'}

                  </small>

                </div>

              </div>

            `).join('')

            : `<div class="empty-state">
                 Pasien belum memiliki jadwal.
               </div>`
          }

        </section>

        <section class="panel panel-pad"
                 style="margin-top:18px">

          <div class="section-title">
            <h3>Pengingat hari ini</h3>
          </div>

          ${occurrenceRows(activeToday())}

        </section>

      `
    );
  }


  // ============================================
  // RIWAYAT DAN GRAFIK - KELUARGA
  // ============================================

  function viewFamHistory() {

    const past = occurrences()
      .filter(o => !o.cancelled && o.due <= Date.now())
      .sort((a, b) => b.due - a.due)
      .slice(0, 30);

    return famPage(

      'Riwayat & grafik',

      'Catatan konfirmasi pengingat pasien. Hanya untuk dilihat.',

      `

        <section class="panel panel-pad">

          <div class="section-title">
            <h3>Ringkasan 7 hari</h3>
          </div>

          ${confirmationChart()}

        </section>

        <section class="panel panel-pad"
                 style="margin-top:18px">

          <div class="section-title">
            <h3>Riwayat pengingat</h3>
          </div>

          ${
            past.length

              ? occurrenceRows(past)

              : `<div class="empty-state">
                   Belum ada riwayat pengingat.
                 </div>`
          }

          <div class="note" style="margin-top:12px">

            ${icons('info')}

            Konfirmasi adalah catatan dari pasien,
            bukan bukti obat sudah diminum.

          </div>

        </section>

      `
    );
  }


  // ============================================
  // PERANGKAT - KELUARGA
  // ============================================

  function viewFamDevice() {

    return famPage(

      'Perangkat',

      'Status perangkat per pasien belum terintegrasi.',

      `

        <section class="panel panel-pad">

          <div class="empty-state">
            Menunggu koneksi perangkat yang terverifikasi.
          </div>

        </section>

      `
    );
  }


  // ============================================
  // PESAN DUKUNGAN - KELUARGA
  // ============================================

  function viewFamSupport() {

    const list = state.support || [];

    return famPage(

      'Pesan dukungan',

      'Kirim pesan singkat untuk pasien.',

      `

        <section class="panel panel-pad">

          <div class="section-title">
            <h3>Kirim pesan dukungan</h3>
          </div>

          <form id="support-form">

            <div class="field">

              <label for="support-message">
                Pesan untuk pasien
              </label>

              <input id="support-message"
                     name="message"
                     maxlength="200"
                     required
                     placeholder="Semangat menjalani pengobatan!">

            </div>

            <button class="primary-btn"
                    style="margin-top:12px"
                    type="submit">

              ${icons('send')} Kirim pesan

            </button>

          </form>

          <p class="sub" style="margin-top:12px">

            Pesan tersedia di akun pasien,
            bukan SMS atau WhatsApp.

          </p>

        </section>

        <section class="panel panel-pad"
                 style="margin-top:18px">

          <div class="section-title">
            <h3>Pesan terkirim</h3>
          </div>

          ${list.length

            ? list.slice(0, 10).map(m => `

              <div class="tb-dose">

                <div>

                  <b>${escapeHTML(m.text)}</b>

                  <small>

                    ${escapeHTML(shortDate(m.time))}

                    · ${
                      m.read
                        ? 'Sudah dibaca pasien'
                        : 'Belum dibaca'
                    }

                  </small>

                </div>

              </div>

            `).join('')

            : '<p class="sub">Belum ada pesan terkirim.</p>'
          }

        </section>

      `
    );
  }


  // ============================================
  // JURNAL DIBAGIKAN - KELUARGA
  // ============================================

  function viewFamJournal() {

    return famPage(

      'Jurnal dibagikan',

      'Hanya catatan yang dibagikan oleh pasien.',

      `

        <section class="panel panel-pad">

          <div class="section-title">
            <h3>Jurnal pasien</h3>
          </div>

          ${state.journals.length

            ? state.journals.map(j => `

              <div class="tb-journal-entry">
                ${journalSummary(j)}
              </div>

            `).join('')

            : `<p class="sub">
                 Belum ada jurnal yang dibagikan pasien.
               </p>`
          }

          <div class="note">

            Catatan ini bukan penilaian klinis.

          </div>

        </section>

      `
    );
  }


  // ============================================
  // PENDAMPING KELUARGA
  // ============================================

  function viewFamily() {

    if (mode === 'patient') {

      return `

        <div class="page-intro">

          <h2>Pendamping keluarga / PMO</h2>

          <p>
            Kelola undangan dan persetujuan
            akses akun keluarga.
          </p>

        </div>

        <section class="panel panel-pad">

          <div class="section-title">

            <h3>Izin berbagi status</h3>

            <span class="tag ${
              state.consent ? 'tag-green' : 'tag-neutral'
            }">

              ${state.consent ? 'Diizinkan' : 'Belum diizinkan'}

            </span>

          </div>

          <div class="privacy-row">

            <input type="checkbox"
                   id="family-consent"
                   ${state.consent ? 'checked' : ''}>

            <label for="family-consent">

              Izinkan keluarga yang disetujui
              melihat informasi yang dibagikan.

            </label>

          </div>

          <div class="privacy-row">

            <input type="checkbox"
                   id="family-notifications"
                   ${state.familyNotifications ? 'checked' : ''}>

            <label for="family-notifications">
              Aktifkan notifikasi keluarga dalam aplikasi.
            </label>

          </div>

        </section>

        ${supportBanner()}

      `;
    }


    return famPage(

      'Ringkasan keluarga / PMO',

      'Pantau konfirmasi dan berikan dukungan. Jadwal tidak dapat diubah dari akun keluarga.',

      `

        <section class="panel panel-pad">

          <div class="section-title">
            <h3>Notifikasi keluarga</h3>
          </div>

          ${state.notifications.length

            ? state.notifications.map(n => `

              <div class="family-status is-alert">

                <div>

                  <b>${escapeHTML(n.title)}</b>

                  <p>${escapeHTML(n.message)}</p>

                  ${
                    !n.is_read

                      ? `<button class="outline-btn btn-small"
                                 data-action="read-notification"
                                 data-key="${escapeHTML(n.id)}">

                           Tandai dibaca

                         </button>`

                      : ''
                  }

                </div>

              </div>

            `).join('')

            : '<p class="sub">Tidak ada notifikasi.</p>'
          }

        </section>

        <section class="panel panel-pad"
                 style="margin-top:18px">

          <h3>Jadwal hari ini</h3>

          ${occurrenceRows(activeToday())}

        </section>

        <section class="panel panel-pad"
                 style="margin-top:18px">

          <div class="button-row">

            <button class="outline-btn" data-view="fam-history">
              ${icons('activity')} Riwayat & grafik
            </button>

            <button class="outline-btn" data-view="fam-device">
              ${icons('wifi')} Perangkat
            </button>

            <button class="outline-btn" data-view="fam-support">
              ${icons('heart')} Kirim dukungan
            </button>

          </div>

        </section>

      `
    );
  }


  // ============================================
  // HALAMAN PENGATURAN
  // ============================================

  function viewSettings() {

    return `

      <div class="page-intro">

        <h2>Pengaturan TBreathe</h2>

        <p>Sesuaikan pengaturan akun TBreathe.</p>

      </div>

      <section class="panel panel-pad">

        <div class="section-title">

          <h3>Suara & pengingat</h3>

          ${icons('volume')}

        </div>

        <form id="settings-form">

          <div class="toggle-row">

            <div>

              <b>Pengingat suara browser</b>

              <small>
                Gunakan Text-to-Speech browser,
                bukan suara Gemini
              </small>

            </div>

            <input class="switch"
                   type="checkbox"
                   id="voice-enabled"
                   name="voiceEnabled"
                   ${state.voiceEnabled ? 'checked' : ''}>

          </div>

          <div class="field" style="margin-top:16px">

            <label for="volume-range">

              Volume suara:

              <strong id="volume-readout">
                ${state.volume}%
              </strong>

            </label>

            <input type="range"
                   min="0"
                   max="100"
                   step="5"
                   id="volume-range"
                   name="volume"
                   value="${state.volume}">

          </div>

          <div style="margin-top:16px" class="button-row">

            <button class="primary-btn" type="submit">

              ${icons('check')} Simpan pengaturan

            </button>

            <button class="outline-btn"
                    type="button"
                    data-action="voice-test">

              ${icons('volume')} Tes suara browser

            </button>

          </div>

        </form>

      </section>

      <section class="panel panel-pad"
               style="margin-top:17px">

        <div class="section-title">
          <h3>Privasi dan data</h3>
        </div>

        <div class="toggle-row">

          <div>

            <b>Persetujuan pendamping keluarga</b>

            <small>
              Izinkan keluarga yang telah disetujui
            </small>

          </div>

          <input class="switch"
                 type="checkbox"
                 id="settings-consent"
                 ${state.consent ? 'checked' : ''}>

        </div>

        <div class="note" style="margin-top:18px">

          ${icons('info')}

          Gunakan data simulasi selama pengujian
          prototipe privat.

        </div>

      </section>

    `;
  }


  // ============================================
  // PANEL KANAN
  // ============================================

  function rail() {

    if (mode === 'family' && !state.consent) {

      return `

        <section class="panel rail-card">

          <div class="rail-heading">
            ${icons('shield')} Privasi pasien
          </div>

          <p class="sub">
            Menunggu izin berbagi dari akun pasien.
          </p>

        </section>

      `;
    }

    
    const a = activeToday();


    const n = a.filter(o => o.confirmedAt).length;

    const pct = a.length
      ? Math.round(n / a.length * 100)
      : 0;

    return `

      <section class="panel rail-card">

        <div class="rail-heading">
          ${icons('calendar')} Ringkasan hari ini
        </div>

        <span class="rail-date">
          ${longDate()}
        </span>

        <div class="ring-wrap">

          <div class="progress-ring"
               style="background:conic-gradient(
                 #8bd1cb 0 ${pct}%,
                 #e8f3f9 ${pct}% 100%
               )">

            <div class="ring-label">

              <strong>${n}/${a.length}</strong>

              <small>jadwal dikonfirmasi</small>

            </div>

          </div>

        </div>

        <div class="rail-tip">

          <strong>Konfirmasi pengguna</strong>

          <p>
            Catatan pengingat,
            bukan verifikasi konsumsi obat.
          </p>

        </div>

      </section>

      <section class="panel rail-card">

        <div class="rail-heading">
          ${icons('spark')} Akses cepat
        </div>

        <div class="quick-items">

          ${
            mode === 'patient'

              ? `<button class="nav-item" data-view="schedule">
                   ${icons('calendar')} Kelola jadwal
                 </button>`

              : ''
          }

          <button class="nav-item" data-view="assistant">
            ${icons('chat')} Tanya TBreathe
          </button>

          <button class="nav-item" data-view="family">
            ${icons('users')} Pendamping keluarga
          </button>

        </div>

      </section>

      <section class="panel rail-card">

        <div class="rail-heading">
          ${icons('shield')} Status sistem
        </div>

        <div class="quick-items">

          <div class="quick-item">

            ${icons('check-circle')}

            <div>
              <b>Akun TBreathe</b>
              <small>Bukan sistem klinis</small>
            </div>

          </div>

          <div class="quick-item">

            ${icons('wifi')}

            <div>
              <b>${escapeHTML(physicalLabel())}</b>
              <small>Data perangkat fisik</small>
            </div>

          </div>

        </div>

      </section>

    `;
  }


  // ============================================
  // JURNAL GEJALA
  // ============================================

  const symptomFields = [
    ['cough', 'Batuk'],
    ['breath', 'Keluhan pernapasan'],
    ['sweat', 'Keringat malam'],
    ['appetite', 'Keluhan nafsu makan']
  ];

  const symptomOptions = [
    'Tidak diisi',
    'Tidak ada keluhan',
    'Ringan',
    'Sedang',
    'Berat'
  ];

  function journalSummary(j) {

    return j

      ? `

        <div class="device-grid">

          ${symptomFields.map(([k, label]) => `

            <div class="device-cell">

              <span>${label}</span>

              <b>
                ${escapeHTML(j.symptoms[k] || 'Tidak diisi')}
              </b>

            </div>

          `).join('')}

        </div>

        <p class="sub">

          Dicatat:

          ${escapeHTML(
            fullTime(j.time)
          )}

        </p>

      `

      : '<p class="sub">Belum ada jurnal.</p>';
  }

  function viewJournal() {

    return `

      <div class="page-intro">

        <h2>Jurnal gejala harian</h2>

        <p>
          Catatan mandiri, bukan hasil sensor atau diagnosis.
          Gunakan data simulasi selama pengujian.
        </p>

      </div>

      <section class="panel panel-pad">

        <div class="section-title">

          <h3>
            ${icons('calendar')} Catat jurnal
          </h3>

        </div>

        <form id="journal-form">

          <div class="form-grid">

            ${symptomFields.map(([k, label]) => `

              <div class="field">

                <label for="sym-${k}">
                  ${label}
                </label>

                <select name="${k}" id="sym-${k}">

                  ${symptomOptions.map(
                    o => `<option>${o}</option>`
                  ).join('')}

                </select>

              </div>

            `).join('')}

          </div>

          <div class="button-row" style="margin-top:16px">

            <button class="primary-btn" type="submit">

              ${icons('check')} Simpan jurnal

            </button>

            <button class="outline-btn"
                    type="button"
                    data-action="report-family">

              ${icons('send')} Bagikan jurnal terbaru

            </button>

          </div>

        </form>

      </section>

      <section id="journal-history-panel"
               class="panel panel-pad"
               style="margin-top:18px">

        <div class="section-title">
          <h3>Riwayat jurnal</h3>
        </div>

        ${(state.journals || []).length

          ? state.journals.slice(0, 10).map(j => `

            <div class="tb-journal-entry">

              ${journalSummary(j)}

            </div>

          `).join('')

          : `<div class="empty-state">
               Belum ada jurnal tersimpan.
             </div>`
        }

      </section>

    `;
  }

  async function shareReport() {

    if (!state.consent) {

      toast(
        'Aktifkan izin berbagi terlebih dahulu.',
        'warn'
      );

      return;
    }

    const j = state.journals[0];

    if (!j) {

      toast(
        'Simpan jurnal terlebih dahulu.',
        'warn'
      );

      return;
    }

    await performDataQuick(

      () => {

        if (!state.consent) {

          throw Error(
            'Aktifkan izin berbagi terlebih dahulu.'
          );
        }

        const latest = state.journals.find(
          x => x.id === j.id
        );

        if (!latest) {
          throw Error('Jurnal tidak ditemukan.');
        }

        return api('journals', 'PUT', {

          journalId: latest.id,
          journal_date: latest.day,
          symptoms: latest.raw,
          notes: latest.notes,
          shared_with_family: 1

        });
      },

      () => {

        state.journals = state.journals.map(

          x => x.id === j.id

            ? {...x, shared: true}

            : x
        );

        state.report = state.journals[0]

          ? {journal: state.journals[0]}

          : null;
      },

      'Jurnal dibagikan.',

      root.querySelector(
        '[data-action="report-family"]'
      ),

      'Membagikan...'
    );
  }


  // ============================================
  // PESAN DUKUNGAN PASIEN
  // ============================================

  function supportBanner() {

    const msg = state.support.find(m => !m.read);

    return msg

      ? `

        <section class="panel panel-pad">

          <div class="section-title">

            <h3>
              ${icons('heart')} Pesan dukungan keluarga
            </h3>

          </div>

          <p>${escapeHTML(msg.text)}</p>

          <button class="outline-btn btn-small"
                  style="margin-top:10px"
                  data-action="read-support"
                  data-key="${escapeHTML(msg.id)}">

            Tandai dibaca

          </button>

        </section>

      `

      : '';
  }


  // ============================================
  // EDUKASI TBC
  // ============================================

  function viewEducation() {

    return `

      <div class="page-intro">

        <h2>Edukasi TBC</h2>

        <p>
          Informasi pendamping,
          bukan diagnosis atau rekomendasi dosis.
        </p>

      </div>

      <section class="panel panel-pad">

        <div class="section-title">
          <h3>Pengobatan dan dukungan</h3>
        </div>

        <div class="steps">

          <div class="step">

            <span class="step-num">01</span>

            <div>

              <b>Ikuti jadwal dari tenaga kesehatan</b>

              <small>
                Jangan mengubah dosis
                atau menghentikan terapi sendiri.
              </small>

            </div>

          </div>

          <div class="step">

            <span class="step-num">02</span>

            <div>

              <b>Catat kendala dan konfirmasi</b>

              <small>
                Diskusikan keluhan dan jadwal terlewat
                dengan petugas kesehatan.
              </small>

            </div>

          </div>

          <div class="step">

            <span class="step-num">03</span>

            <div>

              <b>Dukungan keluarga dengan izin</b>

              <small>
                Jaga privasi dan dukung pasien
                tanpa menyalahkan.
              </small>

            </div>

          </div>

        </div>

      </section>

      <section class="panel panel-pad"
               style="margin-top:18px">

        <div class="section-title">
          <h3>Informasi bantuan</h3>
        </div>

        <p>
          Untuk keluhan berat atau kesulitan bernapas,
          segera cari bantuan medis.

          Jangan mengandalkan prediksi TBreathe
          untuk keputusan darurat.
        </p>

        <p class="sub" style="margin-top:10px">

          Materi edukasi prototipe perlu ditinjau
          tenaga kesehatan sebelum penggunaan nyata.

        </p>

      </section>

    `;
  }


  // ============================================
  // GRAFIK SENSOR PIR
  // ============================================

  function sensorChart() {

    const e = physical.events
      .filter(
        x => typeof x.pir === 'boolean' &&
             Number.isFinite(Date.parse(x.receivedAt))
      )
      .slice(0, 30)
      .reverse();

    return `

      <section class="panel panel-pad"
               style="margin-top:18px">

        <div class="section-title">

          <h3>Grafik historis PIR</h3>

          <button class="outline-btn btn-small"
                  data-action="export-sensor">

            ${icons('download')} CSV sensor

          </button>

        </div>

        ${e.length ? `

          <div class="tb-sensor-chart"
               role="img"
               aria-label="Grafik sampel PIR">

            ${e.map(x => `

              <div class="tb-sample"
                   title="${escapeHTML(sensorTimeWIB(x.receivedAt))}: ${
                     x.pir ? '1' : '0'
                   }">

                <span style="height:${x.pir ? 100 : 5}%">
                </span>

              </div>

            `).join('')}

          </div>

          <p class="sub">

            ${e.length} sampel terakhir

            · 1 = gerakan

            · 0 = tidak terdeteksi

            · urutan lama ke baru · WIB.

          </p>

          <p class="sub">${escapeHTML(sensorTimeWIB(e[0].receivedAt))} — ${escapeHTML(sensorTimeWIB(e[e.length-1].receivedAt))}. Arahkan kursor pada batang untuk melihat waktu tiap sampel. CSV sensor tetap memakai UTC.

          </p>

        ` : `

          <div class="empty-state">

            Menunggu data sensor asli.
            Grafik tidak diisi angka acak.

          </div>

        `}

      </section>

    `;
  }

  function exportSensor() {

    const events = physical.events.filter(
      x => Number.isFinite(Date.parse(x.receivedAt)) &&
           typeof x.pir === 'boolean'
    );

    if (!events.length) {

      toast(
        'Belum ada data sensor fisik untuk diekspor.',
        'warn'
      );

      return;
    }

    const cell = x =>
      typeof x === 'boolean' ? (x ? 1 : 0) : '';

    const rows = events.map(x => [

      new Date(x.receivedAt).toISOString(),

      cell(x.pir),

      cell(x.buttonPressed),

      cell(x.ledOn),

      cell(x.speakerOn),

      cell(x.micReady)

    ].join(','));

    const url = URL.createObjectURL(

      new Blob([

        [
          'received_at,pir,button_pressed,led_on,speaker_on,mic_ready',
          ...rows
        ].join('\n')

      ], {type: 'text/csv'})
    );

    const a = document.createElement('a');

    a.href = url;
    a.download = 'tbreathe-sensor-raw.csv';

    a.click();

    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }


  // ============================================
  // HUBUNGKAN AKUN PASIEN DAN KELUARGA
  // ============================================

  function accountPanel() {

    if (mode === 'patient') {

      return `

        <section class="panel panel-pad account-box">

          <div class="section-title">

            <h3>
              ${icons('users')} Hubungkan akun keluarga
            </h3>

          </div>

          <p class="sub">

            Buat kode sekali pakai dan setujui
            permintaan keluarga.

          </p>

          <div class="note" style="margin:14px 0">

            ${
              invitation &&
              Date.parse(invitation.expiresAt) > Date.now()

                ? `<small>Kode undangan (15 menit)</small>

                   <div class="invite-code">
                     ${escapeHTML(invitation.code)}
                   </div>`

                : 'Belum ada kode undangan aktif.'
            }

          </div>

          <button class="primary-btn"
                  data-action="account-invite">

            ${icons('users')} Buat kode undangan

          </button>

          <h3 style="margin-top:24px">
            Permintaan dan akses keluarga
          </h3>

          ${links.filter(x => x.status !== 'revoked')
            .map(x => `

              <div class="account-row">

                <div>

                  <b>${escapeHTML(x.family_name)}</b>

                  <small>

                    ${
                      x.status === 'pending'
                        ? 'Menunggu persetujuan'
                        : 'Akses disetujui'
                    }

                  </small>

                </div>

                <div class="button-row">

                  ${
                    x.status === 'pending'

                      ? `<button class="primary-btn btn-small"
                                 data-action="account-approve"
                                 data-key="${escapeHTML(x.id)}">

                           Setujui

                         </button>`

                      : ''
                  }

                  <button class="outline-btn btn-small"
                          data-action="account-revoke"
                          data-key="${escapeHTML(x.id)}">

                    ${
                      x.status === 'pending'
                        ? 'Tolak'
                        : 'Cabut akses'
                    }

                  </button>

                </div>

              </div>

            `).join('') ||

            '<p class="sub">Belum ada permintaan.</p>'
          }

        </section>

      `;
    }

    const approved = links.filter(
      x => x.status === 'approved'
    );

    return `

      <section class="panel panel-pad account-box">

        <div class="section-title">

          <h3>
            ${icons('users')} Hubungan dengan pasien
          </h3>

        </div>

        ${links.filter(x => x.status !== 'revoked')
          .map(x => `

            <p>

              ${escapeHTML(x.patient_name)}

              -

              ${
                x.status === 'pending'
                  ? 'Menunggu persetujuan'
                  : 'Disetujui'
              }

            </p>

          `).join('')
        }

        ${approved.length ? `

          <label for="patient-select">
            Pasien yang dipantau
          </label>

          <select id="patient-select">

            ${approved.map(x => `

              <option value="${escapeHTML(x.patient_id)}"
                      ${
                        patientId === x.patient_id
                          ? 'selected'
                          : ''
                      }>

                ${escapeHTML(x.patient_name)}

              </option>

            `).join('')}

          </select>

        ` : ''}

        <form id="invite-form" style="margin-top:12px">

          <div class="field">

            <label for="invite-input">
              Kode undangan
            </label>

            <input id="invite-input"
                   name="code"
                   maxlength="30"
                   required
                   placeholder="TBR-K7M2X9">

          </div>

          <button class="primary-btn"
                  style="margin-top:12px"
                  type="submit">

            Ajukan akses

          </button>

        </form>

      </section>

    `;
  }


  // ============================================
  // RENDER DASHBOARD
  // ============================================


  // RENDER DASHBOARD

  function render() {

    document.querySelector('#page-title').textContent =

      mode === 'family' && currentView === 'family'

        ? 'Ringkasan keluarga'

        : names[currentView];


    // NAVIGASI SESUAI PERAN

    document.querySelectorAll(
      '.side-nav [data-view]'
    ).forEach(el => {

      el.hidden =
        !allowed(el.dataset.view) ||
        !!(
          el.dataset.mode &&
          el.dataset.mode !== mode
        );
    });


    // MENYEMBUNYIKAN KELOMPOK MENU KOSONG

    document.querySelectorAll('.side-nav').forEach(n => {

      const empty = [
        ...n.querySelectorAll('[data-view]')
      ].every(x => x.hidden);

      n.hidden = empty;

      const l = n.previousElementSibling;

      if (l && l.classList.contains('nav-label')) {

        l.hidden = empty;
      }
    });


    // MENONAKTIFKAN PEMINDAHAN MODE LAMA

    const switcher = document.querySelector('#mode-switch');

    if (switcher) {

      switcher.value = mode;
      switcher.hidden = true;
      switcher.style.display = 'none';
    }


    // MENYEMBUNYIKAN BADGE LAMA

    const badge = document.querySelector(
      '.top-actions .demo-pill'
    );

    if (badge) {

      badge.hidden = true;
      badge.style.display = 'none';
    }


    // PROFIL AKUN

    document.querySelector('#mode-profile').textContent =
      account.name;

    document.querySelector(
      '.sidebar-profile small'
    ).textContent =

      mode === 'family'
        ? 'Keluarga / PMO'
        : 'Pasien';

    document.querySelector('.avatar-top').textContent =
      account.name.charAt(0).toUpperCase();

    document.querySelector('#breadcrumb').textContent =
      `TBreathe / ${names[currentView].toUpperCase()}`;

    document.querySelectorAll(
      '[data-view].nav-item'
    ).forEach(el => {

      el.classList.toggle(
        'active',
        el.dataset.view === currentView
      );
    });


    // PEMERIKSAAN KONEKSI DATA

    if (!ready) {

      root.innerHTML = `

        <section class="panel panel-pad">

          <p>
            Data belum dapat dimuat.
            Pemeriksaan koneksi akan diulang.
          </p>

        </section>

      `;

      insight.innerHTML = '';

      return;
    }


    // DAFTAR HALAMAN

    root.innerHTML = ({

      home: viewHome,

      schedule: viewSchedule,

      activity: viewActivity,

      monitor: viewMonitor,

      ml: viewML,

      journal: viewJournal,

      education: viewEducation,

      assistant: viewAssistant,

      family: viewFamily,

      'fam-schedule': viewFamSchedule,

      'fam-history': viewFamHistory,

      'fam-device': viewFamDevice,

      'fam-support': viewFamSupport,

      'fam-journal': viewFamJournal,

      settings: viewSettings

    })[currentView]();





    if (currentView === 'family') {

      root.insertAdjacentHTML(
        'beforeend',
        accountPanel()
      );
    }

    insight.innerHTML = rail();


    // JUMLAH NOTIFIKASI

    const count =

      mode === 'family' && state.consent

        ? state.notifications.filter(n => !n.is_read).length

        : 0;

    document.querySelector(
      '#notification-count'
    ).textContent = String(count);

    document.querySelector(
      '#notification-count'
    ).hidden = !count;


    // SCROLL CHAT

    if (currentView === 'assistant') {

      const body = document.querySelector('#chat-body');

      body.scrollTop = body.scrollHeight;
    }
  }


  // ============================================
  // EVENT TOMBOL
  // ============================================

  document.addEventListener('click', async e => {

    const nav = e.target.closest('[data-view]');

    if (nav) {

      setView(nav.dataset.view);

      return;
    }


    const prompt = e.target.closest('[data-question]');

    if (prompt) {

      await sendAssistant(prompt.dataset.question);

      return;
    }


    const b = e.target.closest('[data-action]');

    if (!b) return;

    const a = b.dataset.action;
    const id = b.dataset.key;

    if (mode === 'family' && a !== 'read-notification') {
      return;
    }


    switch (a) {


      // MEMBUAT KODE UNDANGAN

      case 'account-invite':

        await performFamilyQuick(async () => {

          invitation = await api(
            'invite',
            'POST'
          );

        }, 'Kode undangan dibuat.', b);

        break;


      // MENYETUJUI / MENCABUT IZIN KELUARGA

      case 'account-approve':

      case 'account-revoke':

        await performAccessQuick(

          a === 'account-approve'
            ? 'approve'
            : 'revoke',

          {linkId: id},

          b
        );

        break;


      // KONFIRMASI PENGINGAT

      case 'confirm-occ':

        await confirmOccurrence(id, b);

        break;


      // EDIT JADWAL

      case 'schedule-edit':

        if (schedulePending) break;
        editId = id;

        render();

        break;


      // BATAL EDIT

      case 'schedule-cancel':

        if (schedulePending) break;
        editId = '';

        render();

        break;


      // AKTIFKAN / NONAKTIFKAN JADWAL

      case 'schedule-toggle': {

        const x = schedules().find(v => v.id === id);

        if (x) {

          await performSchedule(x, id, !x.enabled, b, false);
        }

        break;
      }


      // TES SUARA

      case 'voice-test':

        speak(
          'Halo, aku TBreathe. Ini tes suara pengingat dari browser.',
          true,
          Number(
            document.querySelector('#volume-range')?.value
            ?? state.volume
          )
        );

        break;


      // SEGARKAN PERANGKAT

      case 'physical-refresh':

        fetchPhysical(true);

        break;


      // EKSPOR SENSOR

      case 'export-sensor':

        exportSensor();

        break;


      // BAGIKAN JURNAL

      case 'report-family':

        await shareReport();

        break;


      // TANDAI PESAN SUDAH DIBACA

      case 'read-support':

        if (id) {

          await performDataQuick(

            () => api('readMessage', 'POST', {
              messageId: id
            }),

            () => {

              state.support = state.support.map(
                m => m.id === id
                  ? {...m, read: true}
                  : m
              );
            },

            'Pesan ditandai dibaca.',

            b,

            'Memproses...'
          );
        }

        break;


      // TANDAI NOTIFIKASI SUDAH DIBACA

      case 'read-notification':

        if (state.consent) {

          await performDataQuick(
            async () => {
              if (!state.consent || !state.notifications.some(n => n.id === id)) {
                throw Error('Notifikasi tidak tersedia atau akses telah berubah.');
              }
              return api('readNotification', 'POST', {notificationId: id});
            },
            () => {
              state.notifications = state.notifications.map(n =>
                n.id === id ? {...n, is_read: 1} : n
              );
            },
            'Notifikasi ditandai dibaca.',
            b,
            'Memproses...',
            render,
            '[data-action="read-notification"]'
          );
        }

        break;


      // EKSPOR RIWAYAT

      case 'dashboard-period':
        if (currentView==='home' && ['day','week','month'].includes(id)) {mlState.dashboardPeriod=id; mlState.dashboardOffset=0; mlState.dashboardPage=0; render();}
        break;
      case 'dashboard-previous':
      case 'dashboard-next':
      case 'dashboard-current':
        if(currentView==='home') {mlState.dashboardOffset=a==='dashboard-current'?0:Math.min(0,mlState.dashboardOffset+(a==='dashboard-next'?1:-1)); mlState.dashboardPage=0; render();}
        break;
      case 'dashboard-list-prev':
      case 'dashboard-list-next':
        if(currentView==='home') {mlState.dashboardPage+=a==='dashboard-list-next'?1:-1; render();}
        break;
      case 'dashboard-history':
        if(currentView==='home') {mlState.historyPeriod=mlState.dashboardPeriod;mlState.historyOffset=mlState.dashboardOffset;mlState.historyPage=0;setView('activity');}
        break;
      case 'history-period':
        if(currentView==='activity' && ['all','day','week','month'].includes(id)) {mlState.historyPeriod=id;mlState.historyOffset=0;mlState.historyPage=0;render();}
        break;
      case 'history-period-previous':
      case 'history-period-next':
        if(currentView==='activity' && mlState.historyPeriod!=='all') {mlState.historyOffset=Math.min(0,mlState.historyOffset+(a==='history-period-next'?1:-1));mlState.historyPage=0;render();}
        break;
      case 'history-prev':
      case 'history-next':
        if (currentView === 'activity') {
          mlState.historyPage += a === 'history-next' ? 1 : -1;
          render();
        }
        break;

      case 'export':

        exportCSV();

        break;
    }
  });


  // ============================================
  // EVENT FORMULIR
  // ============================================

  document.addEventListener('submit', async e => {

    const form = e.target;

    const id = form.id;

    if (![

      'invite-form',

      'journal-form',

      'support-form',

      'schedule-form',

      'settings-form',

      'chat-form'

    ].includes(id)) return;

    e.preventDefault();

    if (id === 'chat-form') {
      await sendAssistant(
        new FormData(form).get('question')
      );
      return;
    }

    if (schedulePending) return;
    if (busy && !polling) {

      toast(
        'Operasi lain sedang berlangsung.',
        'warn'
      );

      return;
    }

    if (
      busy &&
      ![
        'schedule-form',
        'invite-form',
        'journal-form',
        'support-form',
        'settings-form'
      ].includes(id)
    ) return;

    const fd = new FormData(form);


    // KODE UNDANGAN KELUARGA

    if (id === 'invite-form' && mode === 'family') {

      await performAccessQuick(

        'redeem',

        {
          code: String(
            fd.get('code') || ''
          ).trim()
        },

        form.querySelector('[type="submit"]')
      );

      return;
    }





    // PESAN DUKUNGAN

    if (
      id === 'support-form' &&
      mode === 'family' &&
      state.consent
    ) {

      const message = String(
        fd.get('message') || ''
      ).trim();

      if (message) {

        const targetPatient = patientId;

        await performDataQuick(

          () => {

            if (
              !state.consent ||
              patientId !== targetPatient
            ) {

              throw Error(
                'Akses pasien berubah. Periksa kembali.'
              );
            }

            return api('messages', 'POST', {

              patientId: targetPatient,
              message

            });
          },

          async result => {

            if (!result.messageId) {

              applyMessages(

                (await api(
                  'messages',
                  'GET',
                  null,
                  targetPatient
                )).messages
              );

              return;
            }

            state.support = [

              {
                id: result.messageId,
                text: message,
                time: new Date().toISOString(),
                read: false
              },

              ...state.support.filter(
                m => m.id !== result.messageId
              )

            ].slice(0, 100);
          },

          'Pesan dikirim.',

          form.querySelector('[type="submit"]'),

          'Mengirim...'
        );
      }

      return;
    }


    // PEMBATASAN FORMULIR KHUSUS PASIEN

    if (mode !== 'patient') return;


    // SIMPAN JURNAL

    if (id === 'journal-form') {

      const symptoms = Object.fromEntries(

        symptomFields.map(

          ([k]) => [k, String(fd.get(k))]
        )
      );

      const date = today();

      const raw = JSON.stringify(symptoms);

      await performDataQuick(

        () => api('journals', 'POST', {

          journal_date: date,
          symptoms: raw,
          notes: '',
          shared_with_family: 0

        }),

        async result => {

          if (!result.journalId) {

            applyJournals(
              (await api('journals')).journals
            );

            return;
          }

          state.journals = [

            {
              id: result.journalId,
              day: date,
              time: new Date().toISOString(),
              symptoms,
              raw,
              notes: '',
              shared: false
            },

            ...state.journals.filter(
              j => j.id !== result.journalId
            )

          ].slice(0, 100);

          state.report = {
            journal: state.journals[0]
          };
        },

        'Jurnal tersimpan.',

        form.querySelector('[type="submit"]')
      );

      return;
    }


    // SIMPAN JADWAL

    if (id === 'schedule-form') {

      const x = {

        name: String(
          fd.get('name') || ''
        ).trim(),

        time: String(fd.get('time')),

        repeat: String(fd.get('repeat')),

        start: String(fd.get('start')),

        end: String(fd.get('end') || ''),

        repeatAt: Number(fd.get('repeatAt')),

        grace: Number(fd.get('grace'))
      };

      if (

        !x.name ||

        !x.start ||

        (x.end && x.end < x.start) ||

        x.repeatAt >= x.grace

      ) {

        toast(

          'Periksa nama, tanggal dan batas waktu pengingat.',

          'warn'
        );

        return;
      }

      const old = schedules().find(
        v => v.id === editId
      );

      await performSchedule(
        x,
        old?.id || '',
        old ? old.enabled : true,
        form.querySelector('[type="submit"]'),
        true
      );

      return;
    }


    // SIMPAN PENGATURAN

    if (id === 'settings-form') {

      const settingsData = {

        sound_enabled:

          form.querySelector('#voice-enabled').checked
            ? 1
            : 0,

        volume: Number(
          form.querySelector('#volume-range').value
        )
      };

      await performDataQuick(

        () => api(
          'settings',
          'PUT',
          settingsData
        ),

        result => {

          state.voiceEnabled =
            !!result.settings.sound_enabled;

          state.volume =
            result.settings.volume;

          state.consent =
            !!result.settings.share_with_family;

          state.familyNotifications =
            !!result.settings.family_notifications;
        },

        'Pengaturan tersimpan.',

        form.querySelector('[type="submit"]')
      );
    }
  });


  // ============================================
  // EVENT PERUBAHAN INPUT
  // ============================================

  document.addEventListener('change', async e => {


    // PILIH PASIEN

    if (

      e.target.id === 'patient-select' &&

      mode === 'family' &&

      !busy

    ) {

      patientId = e.target.value;

      state = fresh();

      chats = chats.slice(0, 1);

      await perform(async () => {});

      return;
    }


    // PENGATURAN IZIN KELUARGA

    if (

      mode === 'patient' &&

      [

        'family-consent',

        'settings-consent',

        'family-notifications'

      ].includes(e.target.id)

    ) {

      const field =

        e.target.id === 'family-notifications'

          ? 'family_notifications'

          : 'share_with_family';

      const value = e.target.checked ? 1 : 0;

      await performFamilyQuick(async () => {

        const result = await api(
          'settings',
          'PUT',
          {[field]: value}
        );

        state.consent =
          !!result.settings.share_with_family;

        state.familyNotifications =
          !!result.settings.family_notifications;

      }, 'Pengaturan izin tersimpan.', e.target);
    }
  });


  // VOLUME

  document.addEventListener('input', e => {

    if (e.target.id === 'volume-range') {

      document.querySelector(
        '#volume-readout'
      ).textContent = e.target.value + '%';
    }
  });


  // MENU MOBILE

  document.querySelector(
    '#menu-toggle'
  ).addEventListener('click', () => {

    document.querySelector(
      '#sidebar'
    ).classList.toggle('open');
  });


  // NOTIFIKASI

  document.querySelector(
    '#notification-bell'
  ).addEventListener('click', () => {

    setView('family');
  });


  // ============================================
  // EKSPOR RIWAYAT CSV
  // ============================================

  function exportCSV() {
    const data = currentView === 'activity' ? newestResponseRows(rowsForResponsePeriod(sharedRows(),mlState.historyPeriod,mlState.historyOffset)) : sharedRows();
    if (!data.length) return;
    const cols = [...mlCols, 'scheduled_at', 'confirmed_at', 'origin', 'synthetic_date'];
    const esc = v => {
      let value = String(v ?? '');
      if (/^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(value)) value = "'" + value;
      return '"' + value.replaceAll('"', '""') + '"';
    };
    const csv = '\ufeff' + [cols, ...data.map(r => cols.map(c => r[c]))].map(row => row.map(esc).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], {type:'text/csv;charset=utf-8'}));
    const a = document.createElement('a');
    a.href = url; a.download = 'TBreathe-data-respons.csv'; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('File data disiapkan.');
  }


  // ============================================
  // PEMBARUAN DATA BERKALA
  // ============================================

  document.querySelector(
    '#copyright-year'
  ).textContent = String(new Date().getFullYear());

  async function poll() {

    if (busy || schedulePending) return;

    let finishPoll;
    polling = new Promise(resolve => { finishPoll = resolve; });
    busy = true;

    const before = state.consent;

    const previousPatient = patientId;

    try {

      await refresh(true);

      if (

        mode === 'family' &&

        (
          !state.consent ||
          previousPatient !== patientId
        )

      ) {

        chats = chats.slice(0, 1);
      }

      if (schedulePending) return;

      if (

        mode === 'patient' &&

        currentView === 'journal' &&

        root.querySelector('#journal-form')

      ) {

        const t = document.createElement('template');

        t.innerHTML = viewJournal();

        const old = root.querySelector(
          '#journal-history-panel'
        );

        const next = t.content.querySelector(
          '#journal-history-panel'
        );

        if (
          old &&
          next &&
          old.outerHTML !== next.outerHTML
        ) {

          old.replaceWith(next);
        }

        return;
      }

      if (mode === 'patient' && currentView === 'schedule' && root.querySelector('#schedule-form')) {
        renderSchedulePanels();
        return;
      }

      if (

        (
          mode === 'family' &&

          (
            before !== state.consent ||
            previousPatient !== patientId
          )
        )

        ||

        (
          !document.activeElement?.closest('form') &&

          currentView !== 'assistant'
        )

      ) {

        render();
      }

    } catch (e) {

      if (mode === 'family') {

        state = fresh();

        links = [];

        chats = chats.slice(0, 1);

        render();
      }

      if (!ready) {

        root.innerHTML = `

          <section class="panel panel-pad">

            <p>Data belum dapat dimuat.</p>

          </section>

        `;

        toast(e.message, 'warn');
      }

    } finally {

      busy = false;
      polling = null;
      finishPoll();
    }
  }


  // ============================================
  // MENJALANKAN WEBSITE
  // ============================================

  await poll();

  render();

  shell.hidden = false;


  // PEMBARUAN PERANGKAT

  if (mode === 'patient' && PHYSICAL_URL) {

    fetchPhysical();

    setInterval(
      () => fetchPhysical(),
      5000
    );
  }


  // PEMBARUAN DATA SERVER

  setInterval(poll, 15000);


  // HITUNG MUNDUR PENGINGAT

  setInterval(() => {

    const el = document.querySelector(
      '#next-countdown'
    );

    if (el && Date.now() < Number(el.dataset.due)) {

      el.textContent = countdownText({

        due: Number(el.dataset.due)
      });
    }

  }, 1000);

})();

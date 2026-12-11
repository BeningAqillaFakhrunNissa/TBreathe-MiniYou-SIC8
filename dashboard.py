"""TBreathe: alat input dataset dan evaluasi eksperimen, bukan penggunaan klinis."""
import hashlib
import re
from html import escape
import json
import os
import requests
from datetime import datetime, timezone

import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import accuracy_score, precision_score, recall_score, f1_score, confusion_matrix
from sklearn.model_selection import train_test_split, StratifiedKFold, GridSearchCV
from sklearn.dummy import DummyClassifier

COLUMNS = ['id_uji', 'aktivitas', 'jam_jadwal', 'selisih_menit', 'pir_terdeteksi', 'tombol_ditekan', 'durasi_respon_detik', 'label']
LABELS = ['Tepat Waktu', 'Terlambat', 'Terlewat']


API_URL = 'https://tbreathe.netlify.app/.netlify/functions/tbreathe'
SHARED_COLUMNS = COLUMNS + ['scheduled_at', 'confirmed_at', 'origin']


def gateway(route, method='GET', token=None, payload=None):
    headers = {'Accept': 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    try:
        response = requests.request(method, API_URL, params={'route': route},
                                    headers=headers, json=payload, timeout=20, allow_redirects=False)
        if response.status_code == 401:
            raise PermissionError('Login gagal atau sesi telah berakhir.')
        if not response.ok:
            raise ValueError(f'API tidak dapat diakses (HTTP {response.status_code}).')
        data = response.json()
        if not isinstance(data, dict) or data.get('success') is not True:
            raise ValueError('Respons API tidak sesuai.')
        return data
    except requests.RequestException:
        raise ValueError('Koneksi ke TBreathe gagal. Periksa internet.') from None


def prepare_rows(rows):
    if not isinstance(rows, list) or any(not isinstance(r, dict) for r in rows):
        raise ValueError('Format data API tidak sesuai.')
    all_rows = pd.DataFrame(rows).reindex(columns=SHARED_COLUMNS)
    final = all_rows.label.isin(LABELS)
    ids = all_rows.id_uji.astype('string').str.strip()
    hours = all_rows.jam_jadwal.astype('string').str.strip()
    good = (final & ids.notna() & ids.ne('').fillna(False) &
            ~ids.duplicated(keep=False) & hours.str.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d').fillna(False) &
            all_rows.origin.isin(['simulation', 'occurrence']))
    df = all_rows.loc[good].copy()
    df['menit_jadwal'] = hours.loc[good].str[:2].astype(int)*60 + hours.loc[good].str[3:].astype(int)
    # Identitas internal diganti dengan nomor untuk hasil prediksi lokal.
    df['id_uji'] = [f'R{i+1}' for i in range(len(df))]
    return all_rows, df, int((~final).sum()), int((final & ~good).sum())


def dataset_fingerprint(all_rows, df):
    # Match the ordered eligible snapshot used by the website. No raw IDs exported.
    source = all_rows.loc[df.index]
    records = [[str(r.id_uji).strip(), str(r.jam_jadwal).strip(), str(r.label), str(r.origin)]
               for r in source.itertuples(index=False)]
    payload = json.dumps(records, ensure_ascii=False, separators=(',', ':'))
    return hashlib.sha256(payload.encode('utf-8')).hexdigest()


def publish_ml_report(result, predictions, token):
    payload = {**{k: v for k, v in result.items() if k != 'local_diagnostics'}, 'schema_version': 2, 'predictions': predictions.to_dict(orient='records')}
    response = gateway('mlReports', 'POST', token=token, payload={'report': payload})
    return response.get('saved_at')


def fetch_shared(token):
    data = gateway('mlDatasets', token=token).get('dataset')
    if not isinstance(data, dict) or not isinstance(data.get('rows'), list):
        raise ValueError('Dataset tidak tersedia pada API.')
    if data.get('total_rows') != len(data['rows']):
        raise ValueError('Jumlah data API tidak konsisten.')
    return data['rows']


def clear_local(st):
    for key in ['shared_token', 'shared_rows', 'result', 'input_key', 'shared_fetched', 'ml_publish_status']:
        st.session_state.pop(key, None)


def shared_controls(st):
    if st.get_option('server.address') != '127.0.0.1':
        st.warning('Jalankan dashboard dengan --server.address 127.0.0.1 untuk akses data akun demo.')
        return
    if not st.session_state.get('shared_token'):
        st.caption('Masuk memakai akun demo pasien yang berisi data simulasi/uji perangkat saja. Jangan gunakan akun pasien nyata.')
        with st.form('shared_login', clear_on_submit=True):
            email = st.text_input('Email akun demo')
            password = st.text_input('Kata sandi', type='password')
            demo = st.checkbox('Akun ini hanya berisi data prototipe anonim.')
            submit = st.form_submit_button('Hubungkan ke TBreathe')
        if submit:
            if not demo:
                st.warning('Gunakan akun demo untuk evaluasi prototipe.')
                return
            try:
                data = gateway('login', 'POST', payload={'email': email.strip(), 'password': password})
                token = data.get('token')
                if data.get('user', {}).get('role') != 'patient' or not isinstance(token, str) or not re.fullmatch(r'[a-f0-9]{64}', token):
                    raise ValueError('Gunakan akun demo dengan peran pasien.')
                rows = fetch_shared(token)
                st.session_state['shared_token'] = token
                st.session_state['shared_rows'] = rows
                st.session_state['shared_fetched'] = datetime.now(timezone.utc).isoformat()
                st.rerun()
            except (ValueError, PermissionError) as exc:
                st.error(str(exc))
        return
    st.success('Terhubung ke data akun demo TBreathe.')
    refresh, logout = st.columns(2)
    if refresh.button('Perbarui data', use_container_width=True):
        try:
            st.session_state['shared_rows'] = fetch_shared(st.session_state['shared_token'])
            st.session_state['shared_fetched'] = datetime.now(timezone.utc).isoformat()
        except PermissionError:
            clear_local(st)
            st.rerun()
        except ValueError as exc:
            st.error(str(exc) + ' Menampilkan salinan terakhir.')
    if logout.button('Putuskan koneksi', use_container_width=True):
        try:
            gateway('logout', 'POST', token=st.session_state['shared_token'])
        except (PermissionError, ValueError):
            pass
        clear_local(st)
        st.rerun()


def train_experiment(df, use_pir=False):
    features = ['menit_jadwal']
    if df.label.value_counts().reindex(LABELS, fill_value=0).min() < 4:
        raise ValueError('Minimal empat baris untuk setiap kelas pada uji split ini.')
    train, test = train_test_split(df, test_size=.25, random_state=42, stratify=df.label)
    # Holdout stays untouched until model selection is finished. All features
    # originate from the scheduled minute; no response-time or outcome features.
    folds = min(5, int(train.label.value_counts().min()))
    cv = StratifiedKFold(n_splits=folds, shuffle=True, random_state=42)
    def scorer(estimator, X, y):
        return f1_score(y, estimator.predict(X), labels=LABELS, average='macro', zero_division=0)
    search = GridSearchCV(
        RandomForestClassifier(n_estimators=100, random_state=42, n_jobs=1),
        {'max_depth': [3, 6, None], 'min_samples_leaf': [2, 5, 10],
         'class_weight': [None, 'balanced']},
        scoring=scorer, cv=cv, n_jobs=1, refit=True, error_score='raise')
    search.fit(train[features], train.label)
    model = search.best_estimator_
    baseline = DummyClassifier(strategy='most_frequent')
    baseline.fit(train[features], train.label)
    pred = model.predict(test[features]); y = test.label
    result = {
        'schema_version': 1, 'project': 'TBreathe', 'algorithm': 'Random Forest',
        'evaluation_status': 'exploratory_only', 'label_policy': 'prototype_labels_not_verified',
        'split_method': 'stratified_random_rows_not_independent_sessions',
        'features': features, 'dataset_count': int(len(df)), 'train_count': int(len(train)), 'test_count': int(len(test)),
        'labels': LABELS, 'class_counts': {k:int(df.label.eq(k).sum()) for k in LABELS},
        'metrics': {'accuracy': float(accuracy_score(y,pred)), 'precision': float(precision_score(y,pred,labels=LABELS,average='macro',zero_division=0)), 'recall': float(recall_score(y,pred,labels=LABELS,average='macro',zero_division=0)), 'f1': float(f1_score(y,pred,labels=LABELS,average='macro',zero_division=0))},
        'confusion_matrix': confusion_matrix(y,pred,labels=LABELS).tolist(),
        'created_at': datetime.now(timezone.utc).isoformat(),
        'live_prediction': None,
        'notes': ['Evaluasi uji program dengan label prototipe, bukan validasi perangkat atau medis.', 'Identitas sesi tidak tersedia; split baris bukan pengujian sesi independen.', 'Tidak memuat data baris, identitas, jadwal individual, kredensial, atau model terlatih.']
    }
    predictions = pd.DataFrame({'id_uji': test.id_uji.to_numpy(), 'label_aktual': y.to_numpy(), 'label_prediksi': pred, 'confidence': model.predict_proba(test[features]).max(axis=1), 'evaluasi': ['Benar' if a == b else 'Salah' for a,b in zip(y,pred)]})
    baseline_pred = baseline.predict(test[features])
    result['local_diagnostics'] = {
        'cv_folds': folds,
        'cv_macro_f1': float(search.best_score_),
        'best_params': search.best_params_,
        'baseline_class': str(baseline.classes_[baseline.class_prior_.argmax()]),
        'baseline_accuracy': float(accuracy_score(y, baseline_pred)),
        'baseline_f1': float(f1_score(y, baseline_pred, labels=LABELS, average='macro', zero_division=0)),
        'by_source': [
            {'Sumber': name, 'Data uji': int(mask.sum()),
             'Prediksi benar': int((y.to_numpy()[mask] == pred[mask]).sum()),
             'Accuracy': float(accuracy_score(y.to_numpy()[mask], pred[mask]))}
            for source, name in [('simulation', 'Data sintetis'), ('occurrence', 'Catatan pengingat prototipe')]
            for mask in [test.origin.eq(source).to_numpy()] if mask.any()
        ]
    }
    return result, predictions


def fetch_device(url, key, token):
    # Hanya endpoint proyek yang sudah dipakai oleh pengujian lokal.
    if url != 'https://tbreathe-api.beningaqilla73.workers.dev/api/device/status':
        return None, 'URL API lokal belum sesuai.'
    if not key or not token:
        return None, 'Autentikasi pengujian lokal belum tersedia.'
    try:
        response = requests.get(url, headers={'X-Demo-Key': key, 'Authorization': 'Bearer ' + token}, timeout=5, allow_redirects=False)
        if response.status_code != 200:
            return None, 'API belum dapat diakses atau sesi berakhir.'
        data = response.json()
        if data.get('success') is not True or data.get('source') != 'esp32_physical':
            return None, 'Sumber data ESP32 belum terverifikasi.'
        latest = data.get('latest')
        if not isinstance(latest, dict):
            return None, 'Belum ada pembacaan perangkat.'
        stamp = pd.to_datetime(latest.get('receivedAt'), utc=True, errors='coerce')
        if pd.isna(stamp):
            return None, 'Waktu pembacaan sensor belum tersedia.'
        age = (pd.Timestamp.now(tz='UTC') - stamp).total_seconds()
        if not -10 <= age < 45:
            return None, 'Data tidak terbaru. Periksa perangkat dan koneksi.'
        return {'stamp': stamp, **{k: latest.get(k) if isinstance(latest.get(k), bool) else None for k in ['pir', 'buttonPressed', 'ledOn', 'speakerOn', 'micReady']}}, 'Terhubung — data terbaru diterima'
    except (requests.RequestException, ValueError, TypeError, AttributeError):
        return None, 'Pembacaan API gagal. Periksa koneksi.'


def metric_grid(st, pairs, columns):
    # Values are escaped even though most labels and values are fixed.
    cards = ''.join(
        f'<div class="tb-metric"><span>{escape(str(label))}</span>'
        f'<strong>{escape(str(value))}</strong></div>'
        for label, value in pairs
    )
    st.markdown(f'<div class="tb-grid tb-grid-{columns}">{cards}</div>', unsafe_allow_html=True)


def show_monitor(st):
    # Jangan membaca token pasien sebagai kredensial bersama pada aplikasi publik.
    local = st.get_option('server.address') == '127.0.0.1'
    url = os.environ.get('TBREATHE_STATUS_URL', '') if local else ''
    key = os.environ.get('TBREATHE_DEMO_KEY', '') if local else ''
    token = os.environ.get('TBREATHE_STATUS_TOKEN', '') if local else ''
    ready = bool(local and url and key and token)

    @st.fragment(run_every='5s' if ready else None)
    def monitor():
        with st.container(border=True):
            st.subheader('Monitoring perangkat IoT')
            latest, status = (fetch_device(url, key, token) if ready else (None, 'Monitoring online belum terhubung' if not local else 'Koneksi pengujian lokal belum dikonfigurasi'))
            tone = 'online' if latest is not None else 'offline'
            status_label = 'Terhubung' if latest is not None else 'Belum terhubung'
            st.markdown(f'<span class="tb-status {tone}"><i></i>{status_label}</span>', unsafe_allow_html=True)
            def value(k, yes, no):
                val = latest.get(k) if latest is not None else None
                return yes if val is True else no if val is False else '—'
            metric_grid(st, [
                ('PIR', value('pir', 'Gerakan', 'Diam')),
                ('Tombol', value('buttonPressed', 'Ditekan', 'Dilepas')),
                ('LED', value('ledOn', 'Menyala', 'Mati')),
                ('Speaker', value('speakerOn', 'Aktif', 'Nonaktif')),
                ('Mikrofon', value('micReady', 'Siap', 'Belum siap')),
            ], 5)
            if latest is None:
                st.caption(status)
            if latest is not None:
                st.caption('Pembaruan sensor setiap 5 detik. Pembacaan terakhir: ' + latest['stamp'].tz_convert('Asia/Jakarta').strftime('%H:%M:%S WIB'))
                samples = st.session_state.get('local_pir_samples', [])
                if latest['pir'] is not None and (not samples or latest['stamp'] > samples[-1]['waktu']):
                    samples = (samples + [{'waktu': latest['stamp'], 'PIR': int(latest['pir'])}])[-120:]
                    st.session_state['local_pir_samples'] = samples
            elif not ready:
                st.session_state.pop('local_pir_samples', None)
            samples = st.session_state.get('local_pir_samples', [])
            if samples:
                with st.expander('Riwayat PIR sesi pengujian', expanded=True):
                    # Use explicit WIB strings as the x-axis; browser locale must not
                    # reinterpret UTC timestamps. ISO date preserves day boundaries.
                    chart = pd.DataFrame(samples)
                    chart['Waktu (WIB)'] = pd.to_datetime(chart['waktu'], utc=True).dt.tz_convert('Asia/Jakarta').dt.strftime('%Y-%m-%d %H:%M:%S.%f').str[:-3]
                    st.line_chart(chart, x='Waktu (WIB)', y='PIR')
                    st.caption('1 = gerakan, 0 = diam. Sampel yang diterima selama sesi ini, bukan riwayat tersimpan di database.')
            else:
                st.markdown('<div class="tb-empty"><b>Grafik sensor PIR</b><br>Menunggu pembacaan sensor.</div>', unsafe_allow_html=True)
            st.caption('Prediksi live belum terhubung. Status sensor bukan bukti konsumsi obat.')
    monitor()


def main():
    import streamlit as st
    st.set_page_config(page_title='TBreathe Analytics', layout='wide')
    st.markdown("""<style>
    .stApp {background:#f4f7fb;}
    .block-container {max-width:1220px; padding-top:3.4rem; padding-bottom:2rem; padding-left:2rem; padding-right:2rem;}
    h1 {font-size:1.85rem !important; color:#203849; letter-spacing:-.025em; padding-bottom:.12rem !important;}
    h2, h3 {font-size:1.08rem !important; color:#203849; padding-top:0 !important; padding-bottom:.1rem !important;}
    [data-testid="stVerticalBlock"] {gap:.75rem;}
    [data-testid="stVerticalBlockBorderWrapper"] {background:#fff; border:1px solid #e2e9ef; border-radius:14px;}
    [data-testid="stCaptionContainer"] p {font-size:.81rem; color:#65798b;}
    .tb-grid {display:grid; gap:12px; min-width:0;}
    .tb-grid-5 {grid-template-columns:repeat(5,minmax(0,1fr));}
    .tb-grid-4 {grid-template-columns:repeat(4,minmax(0,1fr));}
    .tb-grid-3 {grid-template-columns:repeat(3,minmax(0,1fr));}
    .tb-metric,.tb-card {box-sizing:border-box; min-width:0; padding:14px 16px; border-radius:11px; display:flex; flex-direction:column; gap:7px; overflow-wrap:anywhere;}
    .tb-metric {background:#edf3f9; min-height:77px; border:1px solid #e5edf5;}
    .tb-metric span {font-size:.82rem; color:#60768a;}
    .tb-metric strong {font-size:1.17rem; color:#24566a; line-height:1.3;}
    .tb-card {min-height:104px; justify-content:space-between; font-size:.88rem;}
    .tb-card strong {font-size:1.65rem; line-height:1.2;}
    .tb-card small {font-size:.78rem;}
    .tb-status {display:inline-flex; align-items:center; gap:6px; font-size:.78rem; font-weight:600; border-radius:20px; padding:5px 10px;}
    .tb-status i {width:7px; height:7px; border-radius:50%; background:currentColor;}
    .tb-status.online {background:#e7f4eb; color:#286e58;}
    .tb-status.offline {background:#edf3f9; color:#65798b;}
    .tb-empty {text-align:center; padding:19px 12px; border:1px dashed #dbe6ee; background:#f8fafc; border-radius:10px; color:#65798b; font-size:.82rem;}
    .tb-empty b {font-size:.87rem; color:#3b5669;}
    .stButton button,.stDownloadButton button,[data-testid="stPopoverButton"] {font-size:.82rem; border-radius:8px; min-height:2.25rem;}
    @media(max-width:900px) {.tb-grid-5 {grid-template-columns:repeat(3,minmax(0,1fr));}}
    @media(max-width:600px) {
      .block-container {padding-left:1rem; padding-right:1rem;}
      .tb-grid-5,.tb-grid-4 {grid-template-columns:repeat(2,minmax(0,1fr));}
      .tb-grid-3 {gap:7px;}
      .tb-card,.tb-metric {padding:10px;}
      .tb-card strong {font-size:1.35rem;}
    }
    @media(max-width:340px) {.tb-grid-3 {grid-template-columns:1fr;}}
    </style>""", unsafe_allow_html=True)
    st.title('TBreathe Analytics')
    st.caption('Monitoring IoT, analisis data, dan evaluasi Machine Learning · akun demo prototipe')
    show_monitor(st)
    distribution = st.container(border=True)
    evaluation_panel = st.container(border=True)
    dataset_panel = st.container(border=True)
    df = all_rows = None
    with dataset_panel:
        st.subheader('Data respons')
        shared_controls(st)
        rows = st.session_state.get('shared_rows') if st.get_option('server.address') == '127.0.0.1' else None
        if rows is not None:
            try:
                all_rows, df, pending, invalid = prepare_rows(rows)
                st.caption('Sumber: database TBreathe · salinan saat terakhir diambil. Pembaruan melalui tombol Perbarui data.')
                metric_grid(st, [('Total catatan', len(all_rows)), ('Layak untuk ML', len(df)), ('Belum berlabel akhir', pending), ('Tidak memenuhi syarat', invalid)], 4)
                st.caption(f"Simulasi: {int(all_rows.origin.eq('simulation').sum())} · Pengingat prototipe: {int(all_rows.origin.eq('occurrence').sum())}")
                st.dataframe(all_rows[['jam_jadwal', 'label', 'origin']], hide_index=True, height=250, use_container_width=True)
                st.caption('Fitur: menit jadwal. Parameter Random Forest dipilih lewat cross-validation pada data latih. PIR, tombol dan durasi belum digunakan karena waktu ketersediaannya belum terverifikasi.')
                key = hashlib.sha256(json.dumps(rows, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
                if st.session_state.get('input_key') != key:
                    st.session_state.pop('result', None)
                    st.session_state.pop('ml_publish_status', None)
                    st.session_state['input_key'] = key
            except (ValueError, TypeError) as exc:
                st.error(str(exc))
        else:
            st.session_state.pop('result', None)
            st.session_state.pop('input_key', None)
        st.markdown('**Random Forest · tuning dan evaluasi awal**')
        if st.button('Proses dataset', type='primary', disabled=df is None or df.empty):
            try:
                result, predictions = train_experiment(df)
                result['source_counts'] = {k: int(df.origin.eq(k).sum()) for k in ['simulation', 'occurrence']}
                result['dataset_fingerprint'] = dataset_fingerprint(all_rows, df)
                st.session_state['result'] = (result, predictions)
                try:
                    saved_at = publish_ml_report(result, predictions, st.session_state['shared_token'])
                    st.session_state['ml_publish_status'] = (True, saved_at)
                except (ValueError, PermissionError) as exc:
                    st.session_state['ml_publish_status'] = (False, str(exc))
            except ValueError as exc:
                st.session_state.pop('result', None)
                st.error(str(exc))
        stored = st.session_state.get('result') if df is not None else None
        prediction_csv = evaluation_csv = b''
        result_json = ''
        if stored:
            result, predictions = stored
            st.success('Uji training selesai.')
            status = st.session_state.get('ml_publish_status')
            if status and status[0]:
                st.success('Hasil ML tersimpan di Cloudflare D1 dan tersedia di website TBreathe.')
            else:
                st.warning('Hasil lokal tersedia, tetapi belum tersimpan di website.' + (' ' + str(status[1]) if status else ''))
                if st.button('Kirim ulang hasil ke website', key='ml_retry_publish'):
                    try:
                        saved_at = publish_ml_report(result, predictions, st.session_state['shared_token'])
                        st.session_state['ml_publish_status'] = (True, saved_at)
                        st.rerun()
                    except (ValueError, PermissionError) as exc:
                        st.session_state['ml_publish_status'] = (False, str(exc))
                        st.error(str(exc))
            st.caption(f"Data latih {result['train_count']} · Data uji {result['test_count']} · Evaluasi eksploratif")
            prediction_csv = predictions.to_csv(index=False).encode('utf-8-sig')
            evaluation = [{'jenis':'metrik','aktual':'','prediksi':'','nama':k,'nilai':v} for k,v in result['metrics'].items()]
            evaluation += [{'jenis':'confusion_matrix','aktual':x,'prediksi':y,'nama':'jumlah','nilai':result['confusion_matrix'][i][j]} for i,x in enumerate(LABELS) for j,y in enumerate(LABELS)]
            evaluation_csv = pd.DataFrame(evaluation).to_csv(index=False).encode('utf-8-sig')
            result_json = json.dumps({**result, 'schema_version': 2, 'predictions': predictions.to_dict(orient='records')}, ensure_ascii=False, indent=2, allow_nan=False)
    with distribution:
        st.subheader('Distribusi respons')
        counts = all_rows.label.value_counts().reindex(LABELS, fill_value=0) if all_rows is not None else None
        cards = []
        for label, bg, fg in zip(LABELS, ['#e7f4eb','#fdf2dc','#fbeaec'], ['#286e58','#89641c','#a34b51']):
            n = int(counts[label]) if counts is not None else '—'
            percent = f'{n/len(all_rows):.1%}' if counts is not None and len(all_rows) else '—%'
            cards.append(f'<div class="tb-card" style="background:{bg};color:{fg}"><div>{label}</div><strong>{n}</strong><small>{percent}</small></div>')
        st.markdown('<div class="tb-grid tb-grid-3">' + ''.join(cards) + '</div>', unsafe_allow_html=True)
        if counts is not None:
            st.caption('Persentase terhadap semua catatan, termasuk status belum selesai.')
            with st.expander('Grafik distribusi kelas', expanded=True):
                st.bar_chart(counts, height=180)
        else:
            st.caption('Hubungkan akun demo untuk membaca data respons.')
    with evaluation_panel:
        st.subheader('Evaluasi model')
        metric_grid(st, [(label, f"{result['metrics'][key]:.1%}" if stored else '—') for label, key in [('Accuracy','accuracy'), ('Precision','precision'), ('Recall','recall'), ('F1-Score','f1')]], 4)
        if stored:
            st.caption('Precision, Recall, F1: macro average. Split baris 75:25; evaluasi eksploratif, bukan validasi sesi independen atau medis.')
            diagnostics = result.get('local_diagnostics')
            if diagnostics:
                st.markdown('**Pembanding dan validasi data latih**')
                metric_grid(st, [('Accuracy baseline', f"{diagnostics['baseline_accuracy']:.1%}"),
                                 ('F1 baseline', f"{diagnostics['baseline_f1']:.1%}"),
                                 ('CV F1 data latih', f"{diagnostics['cv_macro_f1']:.1%}"),
                                 ('Fold CV', diagnostics['cv_folds'])], 4)
                st.caption('Baseline memilih kelas terbanyak pada data latih: ' + diagnostics['baseline_class'] + '. Parameter dipilih dengan F1 macro pada data latih; data uji tidak dipakai untuk memilih parameter.')
                st.caption('Parameter terpilih: ' + json.dumps(diagnostics['best_params'], ensure_ascii=False))
                if result['metrics']['accuracy'] <= diagnostics['baseline_accuracy']:
                    st.warning('Accuracy Random Forest belum melampaui baseline. Jam jadwal saja belum cukup untuk prediksi yang andal.')
                with st.expander('Evaluasi menurut sumber data'):
                    source_table = pd.DataFrame(diagnostics['by_source'])
                    source_table['Accuracy'] = source_table['Accuracy'].map(lambda v: f'{v:.1%}')
                    st.dataframe(source_table, hide_index=True)
                    st.caption('Subkelompok pada data uji yang sama; jumlah kecil dan data sintetis bukan bukti kinerja pada pasien nyata.')
            with st.expander('Confusion matrix'):
                st.caption('Baris aktual, kolom prediksi.')
                st.dataframe(pd.DataFrame(result['confusion_matrix'], index=LABELS, columns=LABELS))
            with st.expander('Hasil prediksi data uji'):
                st.dataframe(predictions, hide_index=True, height=220, use_container_width=True)
        else:
            st.caption('Hasil tersedia setelah proses dataset.')
    with dataset_panel:
        with st.popover('Ekspor hasil ML', disabled=not stored):
            st.download_button('Hasil prediksi (CSV)', prediction_csv, 'hasil_prediksi_tbreathe.csv', 'text/csv', disabled=not stored, use_container_width=True)
            st.download_button('Evaluasi (CSV)', evaluation_csv, 'evaluasi_model_tbreathe.csv', 'text/csv', disabled=not stored, use_container_width=True)
            st.download_button('Laporan ML untuk website (JSON)', result_json, 'tbreathe_ml_result.json', 'application/json', disabled=not stored, use_container_width=True)
        st.caption('Hasil ML otomatis dikirim ke Cloudflare D1 setelah Proses dataset. Ekspor hanya untuk dokumentasi. Evaluasi eksploratif ini bukan validasi perangkat atau prediksi live.')


if __name__ == '__main__':
    main()

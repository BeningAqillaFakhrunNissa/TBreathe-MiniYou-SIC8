# TBreathe — Mini You | Samsung Innovation Campus 8

**Breathe Safer, Recover Stronger.**

TBreathe merupakan prototipe pendamping pengobatan Tuberkulosis (TBC) yang mengintegrasikan Internet of Things (IoT), Artificial Intelligence (AI), Machine Learning, dan website untuk membantu pemantauan serta pencatatan respons terhadap pengingat pengobatan.

Proyek ini dikembangkan oleh tim **Mini You** dalam Samsung Innovation Campus Batch 8 — Stage 3.

## Website

https://tbreathe.netlify.app

## Fitur Utama

- Pengingat jadwal pengobatan.
- Konfirmasi respons melalui perangkat IoT dan website.
- Monitoring perangkat ESP32 secara real-time.
- Grafik dan riwayat aktivitas sensor PIR.
- Riwayat aktivitas dan visualisasi respons pengingat.
- Analisis Machine Learning menggunakan Random Forest.
- Asisten AI berbasis Gemini.
- Pendampingan keluarga.
- Jurnal gejala dan edukasi TBC.

## Teknologi yang Digunakan

| Teknologi | Implementasi |
|---|---|
| ESP32 | Mikrokontroler perangkat IoT |
| PIR Sensor | Deteksi gerakan |
| Arduino IDE | Pemrograman perangkat IoT |
| HTML, CSS, JavaScript | Pengembangan website |
| Netlify | Hosting website dan API Gateway |
| Cloudflare Workers | Backend dan REST API |
| Cloudflare D1 | Penyimpanan database |
| Gemini AI | Asisten Tanya TBreathe |
| Python | Pengolahan dan analisis data |
| Streamlit | Dashboard analitik |
| Scikit-learn | Implementasi Random Forest |

## Arsitektur Sistem

Perangkat ESP32 mengirimkan data sensor dan respons pengingat melalui REST API menuju Cloudflare Workers. Data disimpan dalam Cloudflare D1 dan diakses oleh website TBreathe melalui Netlify Functions.

Streamlit melakukan pengolahan dataset, pelatihan Random Forest, dan evaluasi model. Hasil evaluasi disimpan kembali ke Cloudflare D1 sehingga dapat ditampilkan pada website TBreathe.

## Struktur Repository

| Folder | Keterangan |
|---|---|
| `Website/` | Source code website, API Gateway, dan Streamlit |
| `IoT_TBreathe_FINAL/` | Program ESP32 dan konfigurasi perangkat |
| `Cloudflare/` | Source code Worker dan struktur database |
| `Dataset/` | Dataset sintetis untuk pengujian prototipe |

## Machine Learning

TBreathe menggunakan algoritma Random Forest untuk melakukan klasifikasi respons pengingat menjadi tiga kategori:

- Tepat Waktu
- Terlambat
- Terlewat

Hasil evaluasi Stage 3:

| Parameter | Hasil |
|---|---|
| Algoritma | Random Forest |
| Total data | 180 |
| Data latih | 135 |
| Data uji | 45 |
| Pembagian data | 75:25 |
| Accuracy | 66,7% |

Model aktif menggunakan menit jadwal sebagai fitur prediksi, dengan hyperparameter tuning, cross-validation, dan baseline sebagai pembanding.

Dataset mencakup 150 catatan sintetis dan catatan pengujian prototipe. Hasil evaluasi bersifat eksploratif, dipengaruhi distribusi kelas, dan belum merupakan validasi klinis. Prediksi berbasis riwayat PIR belum diterapkan pada model aktif Stage 3.

## Menjalankan Proyek

### Website

Buka folder `Website` menggunakan Visual Studio Code. Konfigurasi Netlify dan environment variables sesuai dengan instance Cloudflare yang digunakan.

Deployment dilakukan menggunakan perintah `netlify.cmd deploy --prod` dari folder Website setelah situs dikonfigurasi.

### Cloudflare

Gunakan `worker.js` untuk backend Cloudflare Workers dengan binding database D1 bernama `DB`.

Struktur database yang disertakan merupakan hasil rekonstruksi Stage 3. Periksa kesesuaiannya sebelum instalasi pada database baru. Versi Worker yang disertakan belum dibandingkan langsung dengan versi aktif.

### Streamlit

Jalankan perintah berikut dari folder `Website` secara terpisah:

1. Instal dependensi: `python -m pip install -r .\streamlit\requirements.txt`
2. Jalankan dashboard: `python -m streamlit run .\streamlit\dashboard.py --server.address 127.0.0.1`

Dashboard dapat diakses melalui http://127.0.0.1:8501.

### Perangkat IoT

Buka sketch ESP32 menggunakan Arduino IDE, instal library yang diperlukan, lalu sesuaikan konfigurasi perangkat, koneksi Wi-Fi, token, dan endpoint API secara lokal.

Kredensial asli tidak disertakan dalam repository untuk menjaga keamanan sistem.

## Tim Pengembang

**Mini You**

Samsung Innovation Campus Batch 8

Stage 3 — IoT, AI & Machine Learning Project

## Disclaimer

TBreathe merupakan prototipe edukasi dan inovasi teknologi, bukan perangkat medis atau pengganti konsultasi tenaga kesehatan. Konfirmasi pengingat tidak membuktikan konsumsi obat.

© 2026 Mini You — TBreathe.

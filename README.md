# TBreathe — Mini You | Stage 3

Prototipe pendamping pengobatan TBC berbasis IoT, website, AI, dan Machine Learning. Bukan perangkat medis dan tidak memverifikasi konsumsi obat. Gunakan hanya akun dan data pengujian prototipe, bukan informasi kesehatan pribadi.

Website proyek: https://tbreathe.netlify.app

## Struktur repository

| Folder | Isi |
| --- | --- |
| `Website/` | HTML, CSS, JavaScript, Netlify Functions, Streamlit dan konfigurasi |
| `IoT_TBreathe_FINAL/` | Sketch ESP32 dan header audio, contoh konfigurasi perangkat |
| `Cloudflare/` | Worker terakhir yang dikirim, struktur D1 hasil rekonstruksi, SQL view tanggal |
| `Dataset/` | 150 catatan sintetis revisi dengan tanggal |

## Menjalankan proyek

### Website (Netlify)

Buka folder `Website` di VS Code. Netlify menggunakan `public` untuk publish dan `netlify/functions` sebagai direktori fungsi. Untuk deployment baru, gunakan folder `Website` sebagai base directory. Hubungkan ke situs Netlify milik sendiri dan konfigurasi environment variables `TBREATHE_API_BASE` (base URL Worker) dan `TBREATHE_DEMO_KEY` (secret yang sesuai dengan `DEMO_KEY` pada Worker). Jangan simpan nilai rahasia pada Git.

Untuk deployment manual, dari `Website`, gunakan `netlify.cmd deploy --prod` setelah CLI terpasang dan proyek terhubung ke situs yang benar. Untuk membuka website yang sudah online, tidak perlu deployment ulang.

### Cloudflare

`Cloudflare/worker.js` merupakan salinan Worker terakhir yang dikirim sebelum rencana fitur ML tambahan. Versi aktif di dashboard belum dibandingkan langsung. Binding database bernama `DB`. Konfigurasi di Cloudflare (bukan di Git): `DEMO_KEY`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_MODE`, `TBREATHE_DEMO_EMAIL` sesuai kebutuhan kode. Gunakan akun prototipe saja.

`database_schema_rekonstruksi.sql` adalah struktur tabel dari tangkapan layar D1 ditambah view yang digunakan pada Stage 3; bukan ekspor resmi, indeks dan trigger tambahan belum diverifikasi. Jalankan hanya pada database baru/kosong setelah diperiksa. `view_tanggal_stage3.sql` merupakan migrasi view yang dipakai pada database lama, bukan langkah yang perlu diulang untuk situs aktif. View membatasi pembacaan tanggal sintetis ke ID dataset revisi tertentu. Untuk instalasi baru, sesuaikan ID tersebut dengan dataset prototipe yang diimpor, atau pertahankan ID pada instalasi uji yang terisolasi. Jangan menjalankan migrasi pada database produksi tanpa backup.

### Streamlit

Dari folder `Website`:

```powershell
python -m pip install -r .\streamlit\requirements.txt
python -m streamlit run .\streamlit\dashboard.py --server.address 127.0.0.1
```

Buka http://127.0.0.1:8501, hubungkan akun prototipe, perbarui data, lalu proses dataset. Hasil terakhir diterbitkan ke D1 melalui API. Monitoring lokal opsional memakai environment variables `TBREATHE_STATUS_URL`, `TBREATHE_DEMO_KEY`, dan `TBREATHE_STATUS_TOKEN`. Dashboard saat ini menunjuk endpoint TBreathe yang ada; jika memasang instance terpisah, sesuaikan `API_URL` dan URL pemeriksaan perangkat pada `dashboard.py`.

### ESP32

Buka folder `IoT_TBreathe_FINAL` dengan Arduino IDE. Gunakan board ESP32 yang sesuai dan library yang diimpor sketch (termasuk Adafruit GFX dan ST7789). Salin `tbreathe_secrets.example.h` menjadi `tbreathe_secrets.h` secara lokal dan isi token perangkat yang sah; isi SSID/password Wi-Fi pada sketch secara lokal. Atur ID perangkat dan URL telemetry/sync untuk instance yang digunakan. Header contoh mempertahankan bundel sertifikat CA publik, bukan private key. Jangan commit nilai Wi-Fi, token, atau konfigurasi lokal yang sudah diisi.

## Dataset dan batasan evaluasi

Dataset yang disertakan berisi 150 catatan **sintetis**: 98 Tepat Waktu, 50 Terlambat, 2 Terlewat. Tanggal sintetis dan nilai PIR pada CSV tidak berasal dari observasi ESP32 nyata. Dataset disertakan untuk dokumentasi/pengujian prototipe; tidak menyertakan data akun, riwayat pasien, atau log perangkat aktual.

Model Random Forest aktif menggunakan menit jadwal, split stratified 75:25, tuning dan pembanding baseline pada Streamlit. Screenshot pengujian terakhir menunjukkan accuracy 66,7% pada 45 data uji gabungan (135 data latih); angka ini bukan validasi klinis dan dapat dipengaruhi ketimpangan kelas. Tidak ada klaim inferensi real-time atau model yang menggunakan riwayat PIR. Rencana fitur tambahan tidak disertakan sebagai komponen aktif Stage 3.

## Pengumpulan

Paket ini merupakan salinan source code untuk GitHub; tidak mengubah aplikasi yang berjalan. File cadangan, cache, database lokal Netlify, dan kredensial asli tidak disertakan. Untuk database_schema resmi, ambil ekspor struktur tanpa data dari D1 dan bandingkan dengan rekonstruksi. Jangan mengunggah data pengguna atau kredensial ke repository, meskipun private.

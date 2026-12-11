
/* TBreathe — koneksi layanan dan monitoring perangkat. */

window.TBApi = (() => {

    const cfg = () => window.TBREATHE_CONFIG || {};


    // ALAMAT API PERANGKAT

    function deviceStatusUrl() {

        return cfg().deviceStatusUrl || '';
    }


    // MENGAMBIL STATUS PERANGKAT ESP32

    async function getDeviceStatus(url) {

        if (!url) {

            throw new Error(
                'API perangkat belum dikonfigurasi.'
            );
        }

        if (!/^https:\/\//.test(url)) {

            throw new Error(
                'API perangkat harus menggunakan HTTPS.'
            );
        }

        const response = await fetch(url, {

            cache: 'no-store',

            credentials: 'omit',

            signal: AbortSignal.timeout(7000)
        });

        if (!response.ok) {

            throw new Error(
                `HTTP ${response.status}`
            );
        }

        return await response.json();
    }


    // LAYANAN YANG TERSEDIA

    return {

        backend: 'server',

        scheduleSyncLabel: schedule => {
            if (!schedule.enabled) return 'Tidak aktif';
            const age = Date.now() - Date.parse(schedule.syncReceivedAt || '');
            if (Number.isFinite(age) && age >= -5000 && age < 45000) {
                if (schedule.syncStatus === 'next_received') return 'Tersinkron ke ESP32 (jadwal berikutnya)';
                if (schedule.syncStatus === 'active_received') return 'Tersinkron ke ESP32 (pengingat aktif)';
            }
            if (schedule.syncStatus === 'awaiting_ack') return 'Menunggu konfirmasi ESP32';
            return 'Menunggu giliran / sinkronisasi ESP32';
        },

        deviceStatusUrl,

        getDeviceStatus
    };

})();

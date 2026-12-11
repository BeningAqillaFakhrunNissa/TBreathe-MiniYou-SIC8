
window.TBCloud = (() => {

    const BASE = '/.netlify/functions/tbreathe';


    // FUNGSI UTAMA KONEKSI API

    async function request(
        route,
        method = 'GET',
        body = null,
        token = ''
    ) {

        const headers = {
            'Accept': 'application/json'
        };


        // Token sesi pengguna

        if (token) {

            headers['Authorization'] =
                `Bearer ${token}`;
        }


        // Pengaturan request

        const options = {

            method,

            headers,

            credentials: 'same-origin',

            cache: 'no-store'
        };


        // Data yang dikirim ke server

        if (body !== null) {

            headers['Content-Type'] =
                'application/json';

            options.body = JSON.stringify(body);
        }


        // Menghubungkan website ke Netlify Function

        const response = await fetch(

            `${BASE}?route=${encodeURIComponent(route)}`,

            options
        );


        // Membaca respons server

        let data;

        try {

            data = await response.json();

        } catch {

            throw new Error(
                'Respons server tidak valid.'
            );
        }


        // Pemeriksaan akses pengembangan

        if (
            response.status === 403 &&
            data.message ===
                'Akses pengembangan belum diaktifkan.'
        ) {

            window.location.assign(
                `${BASE}?route=access`
            );

            throw new Error(
                'Akses belum diaktifkan.'
            );
        }


        // Pemeriksaan kesalahan

        if (!response.ok || data.success !== true) {

            throw new Error(

                data.message ||
                'Permintaan tidak dapat diproses.'
            );
        }

        return data;
    }


    // DAFTAR LAYANAN API

    return {

        health: () =>
            request('health'),


        register: data =>
            request(
                'register',
                'POST',
                data
            ),


        login: (email, password) =>
            request(
                'login',
                'POST',
                {
                    email,
                    password
                }
            ),


        me: token =>
            request(
                'me',
                'GET',
                null,
                token
            ),


        logout: token =>
            request(
                'logout',
                'POST',
                null,
                token
            )
    };

})();

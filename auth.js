
window.TBAuth = (() => {

    const SESSION = 'tbreathe_cloud_session';

    let currentUser = null;


    // MEMBACA SESI

    function readSession() {

        try {
            return JSON.parse(
                sessionStorage.getItem(SESSION)
            );
        } catch {
            return null;
        }
    }


    // MENGAMBIL TOKEN

    function token() {

        return readSession()?.token || '';
    }


    // MENYIMPAN SESI CLOUD

    function enter(result, user) {

        if (
            !result?.token ||
            !user?.id ||
            !['patient', 'family'].includes(user.role)
        ) {
            throw new Error('Sesi pengguna tidak valid.');
        }

        sessionStorage.setItem(
            SESSION,
            JSON.stringify({
                token: result.token,
                expiresAt: result.expiresAt
            })
        );

        currentUser = {
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role
        };

        return currentUser;
    }


    // MENGAMBIL PENGGUNA AKTIF

    function session() {

        return currentUser;
    }


    // MENGHAPUS SESI

    function clear() {

        currentUser = null;

        sessionStorage.removeItem(SESSION);

        sessionStorage.removeItem(
            'tbreathe_v5_session'
        );
    }


    // MEMERIKSA SESI KE SERVER

    async function restore() {

        const saved = readSession();

        if (
            !saved?.token ||
            !saved?.expiresAt ||
            !Number.isFinite(Date.parse(saved.expiresAt)) ||
            Date.parse(saved.expiresAt) <= Date.now()
        ) {

            clear();

            return null;
        }

        try {

            const result = await TBCloud.me(
                saved.token
            );

            return enter(saved, result.user);

        } catch (error) {

            clear();

            if (
                error.message ===
                'Akses belum diaktifkan.'
            ) {
                throw error;
            }

            return null;
        }
    }


    // REGISTRASI

    async function register(data) {

        return await TBCloud.register(data);
    }


    // LOGIN

    async function login(email, password) {

        const result = await TBCloud.login(
            email,
            password
        );

        const verified = await TBCloud.me(
            result.token
        );

        return enter(
            result,
            verified.user
        );
    }


    // LOGOUT

    async function logout() {

        const accessToken = token();

        try {

            if (accessToken) {

                await TBCloud.logout(
                    accessToken
                );
            }

        } catch (error) {

            console.warn(
                'Logout server belum berhasil.'
            );

        } finally {

            clear();

            location.replace('login.html');
        }
    }


    // KOMPATIBILITAS DASHBOARD V5.1
    // Data keluarga tidak diambil dari akun lokal.

    function get() {

        return {
            accounts: [],
            invites: []
        };
    }


    // Akses keluarga dinonaktifkan sampai
    // seluruh layanan cloud terintegrasi.

    function invite() {

        throw new Error(
            'Layanan undangan belum terhubung.'
        );
    }

    function redeem() {

        throw new Error(
            'Layanan undangan belum terhubung.'
        );
    }

    function decide() {

        throw new Error(
            'Layanan izin keluarga belum terhubung.'
        );
    }


    return {

        DB: SESSION,

        session,

        token,

        enter,

        restore,

        clear,

        register,

        login,

        logout,

        get,

        invite,

        redeem,

        decide
    };

})();

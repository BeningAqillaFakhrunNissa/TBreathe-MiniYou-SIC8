
(() => {

    const $ = id => document.getElementById(id);

    let registering = false;
    let processing = false;


    // PESAN STATUS

    const status = document.createElement('p');

    status.setAttribute('role', 'status');
    status.style.color = '#247d68';

    $('auth-form').insertBefore(
        status,
        $('auth-submit')
    );


    // PENGATURAN TAMPILAN LOGIN DAN REGISTRASI

    function update() {

        $('tab-login').setAttribute(
            'aria-pressed',
            String(!registering)
        );

        $('tab-register').setAttribute(
            'aria-pressed',
            String(registering)
        );


        // Judul halaman

        $('auth-title').textContent = registering
            ? 'Buat akun TBreathe'
            : 'Selamat datang kembali!';


        // Deskripsi halaman

        $('auth-sub').textContent = registering
            ? 'Buat akun sesuai peranmu.'
            : 'Masuk dengan akun TBreathe.';


        // Nama dan pilihan peran

        $('name-field').hidden = !registering;
        $('name').required = registering;

        $('role-field').hidden = !registering;
        $('code-field').hidden = true;


        // Pengaturan kata sandi

        $('password').minLength = 8;
        $('password').maxLength = 128;

        $('password').placeholder = registering
            ? 'Minimal 8 karakter'
            : 'Masukkan kata sandi';

        $('password').autocomplete = registering
            ? 'new-password'
            : 'current-password';


        // Tombol formulir

        $('auth-submit').textContent = registering
            ? 'Daftar akun'
            : 'Masuk';


        // Membersihkan pesan

        $('auth-error').hidden = true;
        status.textContent = '';
    }


    // TAB MASUK

    $('tab-login').onclick = () => {

        if (processing) return;

        registering = false;

        update();
    };


    // TAB DAFTAR

    $('tab-register').onclick = () => {

        if (processing) return;

        registering = true;

        update();
    };


    // MENAMPILKAN DAN MENYEMBUNYIKAN KATA SANDI

    $('show-password').onclick = () => {

        const password = $('password');

        const show = password.type === 'password';

        password.type = show
            ? 'text'
            : 'password';

        $('show-password').textContent = show
            ? 'Sembunyi'
            : 'Lihat';

        $('show-password').setAttribute(
            'aria-label',
            show
                ? 'Sembunyikan kata sandi'
                : 'Tampilkan kata sandi'
        );
    };


    // PROSES LOGIN DAN REGISTRASI

    $('auth-form').onsubmit = async e => {

        e.preventDefault();

        if (processing) return;

        processing = true;

        $('auth-error').hidden = true;
        $('auth-submit').disabled = true;

        $('tab-login').disabled = true;
        $('tab-register').disabled = true;

        status.textContent = '';


        try {

            const email = $('email').value.trim();

            const password = $('password').value;


            // VALIDASI EMAIL

            if (!email) {

                throw new Error(
                    'Email harus diisi.'
                );
            }


            // VALIDASI KATA SANDI

            if (password.length < 8) {

                throw new Error(
                    'Kata sandi minimal 8 karakter.'
                );
            }

            if (password.length > 128) {

                throw new Error(
                    'Kata sandi maksimal 128 karakter.'
                );
            }


            // PROSES REGISTRASI

            if (registering) {

                const name = $('name').value.trim();

                const role = document.querySelector(
                    '[name=role]:checked'
                )?.value;


                if (!name) {

                    throw new Error(
                        'Nama lengkap harus diisi.'
                    );
                }

                if (!role) {

                    throw new Error(
                        'Silakan pilih peran akun.'
                    );
                }


                $('auth-submit').textContent =
                    'Mendaftarkan...';


                await TBAuth.register({

                    name,
                    email,
                    password,
                    role
                });


                registering = false;

                update();

                $('password').value = '';


                status.textContent =
                    'Registrasi berhasil. Silakan masuk.';


            // PROSES LOGIN

            } else {

                $('auth-submit').textContent =
                    'Memproses...';


                // Memeriksa akun dan menyimpan sesi

                await TBAuth.login(
                    email,
                    password
                );


                // Membersihkan kata sandi

                $('password').value = '';


                // Mengarahkan pengguna ke dashboard

                location.replace('index.html');
            }


        } catch (err) {

            $('auth-error').textContent =
                err.message ||
                'Terjadi kesalahan. Silakan coba kembali.';

            $('auth-error').hidden = false;


        } finally {

            processing = false;

            $('auth-submit').disabled = false;

            $('tab-login').disabled = false;
            $('tab-register').disabled = false;

            $('auth-submit').textContent = registering
                ? 'Daftar akun'
                : 'Masuk';
        }
    };


    // MENJALANKAN TAMPILAN AWAL

    update();

})();

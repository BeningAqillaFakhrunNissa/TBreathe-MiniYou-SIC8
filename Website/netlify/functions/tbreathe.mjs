
// TBreathe — Netlify API Gateway

// Pembatasan permintaan API
export const config = {
    path: '/.netlify/functions/tbreathe',
    rateLimit: {
        windowLimit: 120,
        windowSize: 60,
        aggregateBy: ['ip', 'domain']
    }
};


// DAFTAR RUTE API

const routes = {

    deviceStatus: ['GET', '/api/device/status'],

    health: ['GET', '/api/health'],

    register: ['POST', '/api/auth/register'],
    login: ['POST', '/api/auth/login'],
    me: ['GET', '/api/auth/me'],
    logout: ['POST', '/api/auth/logout'],

    schedules: ['GET POST PUT', '/api/schedules'],
    settings: ['GET PUT', '/api/settings'],

    links: ['GET', '/api/family/links'],
    invite: ['POST', '/api/family/invite'],
    redeem: ['POST', '/api/family/redeem'],
    approve: ['POST', '/api/family/approve'],
    revoke: ['POST', '/api/family/revoke'],

    occurrences: ['GET', '/api/occurrences'],
    start: ['POST', '/api/occurrences/start'],
    confirm: ['POST', '/api/occurrences/confirm'],

    notifications: ['GET', '/api/notifications'],
    check: ['POST', '/api/notifications/check'],
    readNotification: ['POST', '/api/notifications/read'],

    journals: ['GET POST PUT DELETE', '/api/journals'],

    messages: ['GET POST', '/api/messages'],
    readMessage: ['POST', '/api/messages/read'],

    mlDatasets: ['GET POST', '/api/ml/datasets'],
    mlReports: ['GET POST', '/api/ml/reports'],

    assistant: ['POST', '/api/assistant']
};


// RESPONS API

const json = (data, status = 200) =>
    Response.json(data, {
        status,
        headers: {
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff'
        }
    });


const fail = (message, status = 400) =>
    json({
        success: false,
        message
    }, status);


// MEMBATASI UKURAN REQUEST

async function readLimited(req, maxSize = 8192) {

    if (!req.body) return '';

    const reader = req.body.getReader();

    const chunks = [];

    let size = 0;

    while (true) {

        const { done, value } = await reader.read();

        if (done) break;

        size += value.byteLength;

        if (size > maxSize) {

            await reader.cancel();

            throw new Error('BODY_TOO_LARGE');
        }

        chunks.push(Buffer.from(value));
    }

    return Buffer.concat(chunks).toString('utf8');
}


// FUNCTION UTAMA

export default async function(req) {

    const url = new URL(req.url);

    const route =
        url.searchParams.get('route') || 'health';


    // VALIDASI RUTE

    if (!Object.hasOwn(routes, route)) {

        return fail(
            'Rute tidak tersedia',
            404
        );
    }

    const [methods, path] = routes[route];


    // VALIDASI METODE

    if (!methods.split(' ').includes(req.method)) {

        return fail(
            'Metode tidak tersedia',
            405
        );
    }


    // VALIDASI ORIGIN

    const origin = req.headers.get('origin');

    if (origin && origin !== url.origin) {

        return fail(
            'Origin ditolak',
            403
        );
    }

    if (req.headers.get('sec-fetch-site') === 'cross-site') {

        return fail(
            'Permintaan lintas situs ditolak',
            403
        );
    }


    // KONFIGURASI SERVER
    // Kunci hanya digunakan untuk komunikasi antarserver.

    const base = process.env.TBREATHE_API_BASE;

    const serverKey = process.env.TBREATHE_DEMO_KEY;

    if (
        !base ||
        !serverKey ||
        serverKey.length < 32
    ) {

        return fail(
            'Konfigurasi server belum lengkap',
            503
        );
    }


    // VALIDASI ALAMAT CLOUDFLARE WORKER

    let target;

    try {

        const worker = new URL(base);

        if (
            worker.protocol !== 'https:' ||
            !worker.hostname.endsWith('.workers.dev') ||
            worker.username ||
            worker.password ||
            worker.port ||
            worker.pathname !== '/' ||
            worker.search ||
            worker.hash
        ) {

            throw new Error('Alamat tidak valid');
        }

        target = new URL(path, worker);

    } catch {

        return fail(
            'Alamat Worker tidak valid',
            503
        );
    }


    // HEADER REQUEST

    const headers = new Headers({
        Accept: 'application/json'
    });

    let body;


    // PENGAMANAN KOMUNIKASI ANTARSERVER

    if (route !== 'health') {

        headers.set(
            'X-Demo-Key',
            serverKey
        );


        // VALIDASI SESI PENGGUNA
        // Registrasi dan login tidak membutuhkan token.

        if (!['register', 'login'].includes(route)) {

            const auth =
                req.headers.get('Authorization') || '';

            if (!/^Bearer [a-f0-9]{64}$/.test(auth)) {

                return fail(
                    'Sesi tidak valid',
                    401
                );
            }

            headers.set(
                'Authorization',
                auth
            );
        }


        // VALIDASI ID PASIEN

        if (
            [
                'schedules',
                'occurrences',
                'journals',
                'messages'
            ].includes(route) &&
            req.method === 'GET' &&
            url.searchParams.has('patientId')
        ) {

            const id =
                url.searchParams.get('patientId');

            if (
                !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)
            ) {

                return fail(
                    'ID pasien tidak valid',
                    400
                );
            }

            target.searchParams.set(
                'patientId',
                id
            );
        }


        // MEMPROSES DATA REQUEST

        if (
            !['GET', 'HEAD'].includes(req.method) &&
            req.body
        ) {

            const contentType =
                req.headers.get('content-type') || '';

            if (
                !contentType
                    .toLowerCase()
                    .startsWith('application/json')
            ) {

                return fail(
                    'JSON diperlukan',
                    400
                );
            }

            try {

                const raw = await readLimited(req, ['mlDatasets','mlReports'].includes(route) ? 262144 : 8192);

                const data = JSON.parse(raw);

                if (
                    !data ||
                    typeof data !== 'object' ||
                    Array.isArray(data)
                ) {

                    throw new Error('JSON tidak valid');
                }

                body = JSON.stringify(data);

            } catch (error) {

                if (error.message === 'BODY_TOO_LARGE') {

                    return fail(
                        'Request terlalu besar',
                        413
                    );
                }

                return fail(
                    'JSON tidak valid',
                    400
                );
            }

            headers.set(
                'Content-Type',
                'application/json'
            );
        }
    }


    // MENGIRIM REQUEST KE CLOUDFLARE

    try {

        const response = await fetch(target, {

            method: req.method,

            headers,

            body,

            redirect: 'error',

            signal: AbortSignal.timeout(12000)
        });

        const data = await response.json();


        // PEMERIKSAAN RESPONS

        if (!response.ok || data.success !== true) {

            return fail(

                response.status >= 500

                    ? 'Server mengalami kendala. Silakan coba kembali.'

                    : (
                        typeof data.message === 'string'

                            ? data.message

                            : 'Permintaan ditolak'
                    ),

                response.ok
                    ? 502
                    : response.status
            );
        }

        return json(
            data,
            response.status
        );

    } catch {

        return fail(
            'Server belum dapat dihubungi.',
            502
        );
    }
}

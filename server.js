const express = require('express');
const baileys = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');
const http = require('http');
const https = require('https');

const makeWASocket = baileys.makeWASocket || baileys.default;
const {
    useMultiFileAuthState,
    Browsers,
    DisconnectReason,
    makeCacheableSignalKeyStore,
    fetchLatestWaWebVersion
} = baileys;

const app = express();
app.use(express.urlencoded({ extended: true, limit: '50mb', parameterLimit: 50000 }));
app.use(express.json({ limit: '50mb' }));

process.on('uncaughtException', (err) => {
    console.log('Handled System Warning:', err.message);
});
process.on('unhandledRejection', (err) => {
    console.log('Handled Promise Warning:', err);
});

const DATA_FILE = './bot_data.json';
const MY_NUMBER = "919825641228";
const logger = pino({ level: 'silent' });

let sock = null;
let isConnected = false;
let isRunning = false;
let isProcessing = false;
let isManualReconnect = false;
let connectMode = 'qr';
let hasRequestedCode = false;
let consecutive405 = 0;
let consecutive440 = 0;
let reconnectAttempts = 0;
let lastDisconnectCode = 'None';
let latestQR = null;
let latestPairCode = null;
let statusMessage = "⏳ Starting WhatsApp engine...";

let queueTimerId = null;
let reconnectTimerId = null;
let pairTimerId = null;
let nextSendTime = null;

// ================= HELPER FUNCTIONS ================= //
function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getISTNow() {
    const istDate = new Date(Date.now() + (5.5 * 60 * 60 * 1000));
    const dateStr = istDate.toISOString().split('T')[0];
    const hours = istDate.getUTCHours();
    const minutes = istDate.getUTCMinutes();
    const totalMinutes = (hours * 60) + minutes;
    const formatted = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
    return { dateStr, hours, minutes, totalMinutes, formatted };
}

function parseTimeToMinutes(timeStr, fallbackMinutes) {
    if (!timeStr || !/^\d{2}:\d{2}$/.test(timeStr)) return fallbackMinutes;
    const parts = timeStr.split(':').map(Number);
    return (parts[0] * 60) + parts[1];
}

let lastResetDate = getISTNow().dateStr;
let sentToday = 0;
let limitPerDay = 6;
let minDelay = 45;
let maxDelay = 70;
let startTime = "10:30";
let endTime = "20:00";
let autoArchive = true;
let activeCategory = 'jewelry';

function isWithinActiveWindow() {
    const nowMin = getISTNow().totalMinutes;
    const startMin = parseTimeToMinutes(startTime, 630);
    const endMin = parseTimeToMinutes(endTime, 1200);
    if (startMin <= endMin) {
        return nowMin >= startMin && nowMin < endMin;
    }
    return nowMin >= startMin || nowMin < endMin;
}

// ================= 16-COMBINATION (4x4) 2-PART MESSAGES ================= //
const messageSets = {
    jewelry: {
        part1: [
            "Hello {storeName}, maine aapki shop ka Insta account dekha, aapka collection kaafi aesthetic aur luxury hai. Par abhi ke time mein aapke Instagram par 1 cheez missing hai — aapki khud ki online website. Aap socho aapke bio mein {storeDomain}.com likha ho aur ek modern website ho, to aapke store ka impression kya hi badhiya padega! Customer ek hi jagah saare products dekh kar direct order kar sakta hai aur aapki DM ki jhanjhat bhi khatam ho jayegi.",
            "Hi {storeName}, abhi aapka Instagram page check kiya, aapke designs sach mein kaafi classy aur luxury lagte hain. Bas ek cheez ki kami lagi — aapki apni ek online store website. Socho agar aapke bio mein {storeDomain}.com likha ho, to customers aapko seedha ek proper brand samjhenge. Saare products ek hi jagah mil jayenge, direct order aayega aur roz-roz DM mein price batane ka headache bhi khatam ho jayega.",
            "Namaste {storeName}, aapka Instagram store dekha — collection kaafi unique aur aesthetic hai. Aaj ke time mein agar aapke bio mein khud ki modern website ({storeDomain}.com) ho, to aapki shop ka impression aur sales dono next level par pahunch sakte hain. Customer bina baar-baar DM kiye saare products ek hi jagah dekh kar seedha order place kar payega.",
            "Hey {storeName}, aapki Instagram profile dekhi, aapke products kaafi premium aur aesthetic hain. Par ek cheez missing lagi — aapki apni online website. Aap khud socho agar bio mein {storeDomain}.com jaisi clean website ho, to customers ka trust double ho jayega, direct orders aayenge aur DM manage karne ki jhanjhat bhi nahi rahegi."
        ],
        part2: [
            "Main ek Computer Engineering student hoon. Maine pichle 1 month mein 6 boutiques ke liye websites banayi hain aur unko bahut badhiya results mile hain. Agar aap bolo to main aapko apni banayi hui websites ke live demos dikha sakta hoon?",
            "Waise main ek Computer Engineering student hoon. Pichle 1 mahine mein maine 6 boutiques ko websites bana kar di hain aur sabko kaafi accha response aur sales mili hai. Agar aapko theek lage to main aapko kuch demos dikha sakta hoon?",
            "Main ek Computer Engineering student hoon aur abhi tak 1 month mein 6 boutiques ke liye online store websites bana chuka hoon, jinke results kaafi badhiya aaye hain. Agar aap interested ho to kya main aapko mere banaye hue demos bhej sakta hoon?",
            "Main ek Computer Engineering student hoon. Maine last 1 month mein 6 boutiques ke liye websites design ki hain aur unhe kaafi accha result mila hai. Agar aap free hon to main aapko unke live demos dikha sakta hoon?"
        ]
    },
    girls: {
        part1: [
            "Hello {storeName}, maine aapki shop ka Insta account dekha, aapka collection kaafi aesthetic aur luxury hai. Par abhi ke time mein aapke Instagram par 1 cheez missing hai — aapki khud ki online website. Aap socho aapke bio mein {storeDomain}.com likha ho aur ek modern website ho, to aapke store ka impression kya hi badhiya padega! Customer ek hi jagah saare outfits dekh kar direct order kar sakta hai aur aapki DM ki jhanjhat bhi khatam ho jayegi.",
            "Hi {storeName}, abhi aapka Instagram page check kiya, aapke outfits sach mein kaafi classy aur luxury lagte hain. Bas ek cheez ki kami lagi — aapki apni ek online store website. Socho agar aapke bio mein {storeDomain}.com likha ho, to customers aapko seedha ek proper brand samjhenge. Saare products ek hi jagah mil jayenge, direct order aayega aur roz-roz DM mein price batane ka headache bhi khatam ho jayega.",
            "Namaste {storeName}, aapka Instagram store dekha — collection kaafi unique aur aesthetic hai. Aaj ke time mein agar aapke bio mein khud ki modern website ({storeDomain}.com) ho, to aapki shop ka impression aur sales dono next level par pahunch sakte hain. Customer bina baar-baar DM kiye saare products ek hi jagah dekh kar seedha order place kar payega.",
            "Hey {storeName}, aapki Instagram profile dekhi, aapka collection kaafi premium aur aesthetic hai. Par ek cheez missing lagi — aapki apni online website. Aap khud socho agar bio mein {storeDomain}.com jaisi clean website ho, to customers ka trust double ho jayega, direct orders aayenge aur DM manage karne ki jhanjhat bhi nahi rahegi."
        ],
        part2: [
            "Main ek Computer Engineering student hoon. Maine pichle 1 month mein 6 boutiques ke liye websites banayi hain aur unko bahut badhiya results mile hain. Agar aap bolo to main aapko apni banayi hui websites ke live demos dikha sakta hoon?",
            "Waise main ek Computer Engineering student hoon. Pichle 1 mahine mein maine 6 boutiques ko websites bana kar di hain aur sabko kaafi accha response aur sales mili hai. Agar aapko theek lage to main aapko kuch demos dikha sakta hoon?",
            "Main ek Computer Engineering student hoon aur abhi tak 1 month mein 6 boutiques ke liye online store websites bana chuka hoon, jinke results kaafi badhiya aaye hain. Agar aap interested ho to kya main aapko mere banaye hue demos bhej sakta hoon?",
            "Main ek Computer Engineering student hoon. Maine last 1 month mein 6 boutiques ke liye websites design ki hain aur unhe kaafi accha result mila hai. Agar aap free hon to main aapko unke live demos dikha sakta hoon?"
        ]
    },
    boys: {
        part1: [
            "Hello {storeName}, maine aapki shop ka Insta account dekha, aapka men's collection kaafi classy aur aesthetic hai. Par abhi ke time mein aapke Instagram par 1 cheez missing hai — aapki khud ki online website. Aap socho aapke bio mein {storeDomain}.com likha ho aur ek modern website ho, to aapke store ka impression kya hi badhiya padega! Customer ek hi jagah saare products dekh kar direct order kar sakta hai aur aapki DM ki jhanjhat bhi khatam ho jayegi.",
            "Hi {storeName}, abhi aapka Instagram page check kiya, aapke clothing designs sach mein kaafi premium lagte hain. Bas ek cheez ki kami lagi — aapki apni ek online store website. Socho agar aapke bio mein {storeDomain}.com likha ho, to customers aapko seedha ek proper brand samjhenge. Saare products ek hi jagah mil jayenge, direct order aayega aur roz-roz DM mein price batane ka headache bhi khatam ho jayega.",
            "Namaste {storeName}, aapka Instagram store dekha — men's collection kaafi unique aur aesthetic hai. Aaj ke time mein agar aapke bio mein khud ki modern website ({storeDomain}.com) ho, to aapki shop ka impression aur sales dono next level par pahunch sakte hain. Customer bina baar-baar DM kiye saare products ek hi jagah dekh kar seedha order place kar payega.",
            "Hey {storeName}, aapki Instagram profile dekhi, aapke products kaafi premium aur classy hain. Par ek cheez missing lagi — aapki apni online website. Aap khud socho agar bio mein {storeDomain}.com jaisi clean website ho, to customers ka trust double ho jayega, direct orders aayenge aur DM manage karne ki jhanjhat bhi nahi rahegi."
        ],
        part2: [
            "Main ek Computer Engineering student hoon. Maine pichle 1 month mein 6 clothing stores aur boutiques ke liye websites banayi hain aur unko bahut badhiya results mile hain. Agar aap bolo to main aapko apni banayi hui websites ke live demos dikha sakta hoon?",
            "Waise main ek Computer Engineering student hoon. Pichle 1 mahine mein maine 6 clothing brands ko websites bana kar di hain aur sabko kaafi accha response aur sales mili hai. Agar aapko theek lage to main aapko kuch demos dikha sakta hoon?",
            "Main ek Computer Engineering student hoon aur abhi tak 1 month mein 6 stores ke liye online store websites bana chuka hoon, jinke results kaafi badhiya aaye hain. Agar aap interested ho to kya main aapko mere banaye hue demos bhej sakta hoon?",
            "Main ek Computer Engineering student hoon. Maine last 1 month mein 6 clothing stores ke liye websites design ki hain aur unhe kaafi accha result mila hai. Agar aap free hon to main aapko unke live demos dikha sakta hoon?"
        ]
    }
};

let storesQueues = { boys: [], girls: [], jewelry: [] };

const categoryNames = {
    boys: "👔 Boys / Men's Stores",
    girls: "👗 Girls / Women's Stores",
    jewelry: "💍 Girls Jewelry Stores"
};

function checkDailyReset() {
    const today = getISTNow().dateStr;
    if (lastResetDate !== today) {
        sentToday = 0;
        lastResetDate = today;
        saveData();
        console.log(`🌅 New Day (${today})! Daily counter reset to 0.`);
        return true;
    }
    return false;
}

function loadSavedData() {
    try {
        if (fs.existsSync(DATA_FILE)) {
            const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
            if (raw.storesQueues) {
                storesQueues = {
                    boys: Array.isArray(raw.storesQueues.boys) ? raw.storesQueues.boys : [],
                    girls: Array.isArray(raw.storesQueues.girls) ? raw.storesQueues.girls : [],
                    jewelry: Array.isArray(raw.storesQueues.jewelry) ? raw.storesQueues.jewelry : []
                };
            }
            if (typeof raw.limitPerDay === 'number' && raw.limitPerDay >= 1) limitPerDay = raw.limitPerDay;
            if (typeof raw.minDelay === 'number' && raw.minDelay >= 5) minDelay = raw.minDelay;
            if (typeof raw.maxDelay === 'number' && raw.maxDelay >= 5) maxDelay = Math.max(minDelay, raw.maxDelay);
            if (raw.startTime && /^\d{2}:\d{2}$/.test(raw.startTime)) startTime = raw.startTime;
            if (raw.endTime && /^\d{2}:\d{2}$/.test(raw.endTime)) endTime = raw.endTime;
            if (typeof raw.autoArchive === 'boolean') autoArchive = raw.autoArchive;
            if (raw.activeCategory && storesQueues[raw.activeCategory]) activeCategory = raw.activeCategory;
            if (typeof raw.sentToday === 'number') sentToday = raw.sentToday;
            if (raw.lastResetDate) lastResetDate = raw.lastResetDate;
            if (typeof raw.isRunning === 'boolean') isRunning = raw.isRunning;
        }
        checkDailyReset();
    } catch (e) {
        console.log('Starting with fresh data.');
    }
}

function saveData() {
    try {
        fs.writeFileSync(DATA_FILE, JSON.stringify({
            storesQueues,
            limitPerDay,
            minDelay,
            maxDelay,
            startTime,
            endTime,
            autoArchive,
            activeCategory,
            sentToday,
            lastResetDate,
            isRunning
        }, null, 2));
    } catch (e) {}
}

loadSavedData();

// ================= WATCHDOG + ANTI-SLEEP PING ================= //
const RENDER_EXTERNAL_URL = process.env.RENDER_EXTERNAL_URL || "https://whatsapp-bot-8ig6.onrender.com";

setInterval(() => {
    const isNewDay = checkDailyReset();

    // Watchdog: Auto-resume if bot is ON but timer was lost during a reconnect
    if (isRunning && !isProcessing && !queueTimerId) {
        console.log('🛡️ Watchdog: Resuming idle dispatcher queue...');
        scheduleNextQueue(2000);
    } else if (isNewDay && isRunning && isConnected && !isProcessing) {
        scheduleNextQueue(1500);
    }

    try {
        const pingUrl = `${RENDER_EXTERNAL_URL.replace(/\/+$/, '')}/ping`;
        const client = pingUrl.startsWith('https') ? https : http;
        client.get(pingUrl, (res) => { res.resume(); }).on('error', () => {});
    } catch (e) {}
}, 4 * 60 * 1000);

app.get('/ping', (req, res) => res.status(200).send('OK'));

app.get('/qr-status', (req, res) => {
    res.json({
        isConnected,
        latestQR,
        latestPairCode,
        statusMessage,
        lastDisconnectCode
    });
});

// ================= LIVE WA VERSION FETCHER ================= //
function fetchLiveWaVersionFromSwJs() {
    return new Promise((resolve) => {
        const req = https.get(
            'https://web.whatsapp.com/sw.js',
            {
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                    'Accept': '*/*'
                },
                timeout: 10000
            },
            (res) => {
                if (res.statusCode !== 200) {
                    res.resume();
                    return resolve(null);
                }
                let body = '';
                res.on('data', (chunk) => { body += chunk; });
                res.on('end', () => {
                    const match = body.match(/\\?"client_revision\\?":\s*(\d+)/);
                    if (match && match[1]) {
                        return resolve([2, 3000, Number(match[1])]);
                    }
                    resolve(null);
                });
            }
        );
        req.on('error', () => resolve(null));
        req.on('timeout', () => {
            req.destroy();
            resolve(null);
        });
    });
}

async function getLatestWAVersionSafe() {
    const liveSwVersion = await fetchLiveWaVersionFromSwJs();
    if (liveSwVersion) {
        console.log(`Live WA Web (sw.js): v${liveSwVersion.join('.')}`);
        return liveSwVersion;
    }

    try {
        if (typeof fetchLatestWaWebVersion === 'function') {
            const res = await fetchLatestWaWebVersion({});
            if (res && res.isLatest && Array.isArray(res.version)) {
                console.log(`Live WA Web (Baileys): v${res.version.join('.')}`);
                return res.version;
            }
        }
    } catch (e) {}

    const fallback = [2, 3000, 1056109635];
    console.log(`Fallback WA Web: v${fallback.join('.')}`);
    return fallback;
}

// ================= CLEAN SOCKET & SMART BACKOFF ================= //
function clearConnectionTimers() {
    if (reconnectTimerId) {
        clearTimeout(reconnectTimerId);
        reconnectTimerId = null;
    }
    if (pairTimerId) {
        clearTimeout(pairTimerId);
        pairTimerId = null;
    }
}

function safeCloseSocket() {
    clearConnectionTimers();
    if (sock) {
        try { sock.ev.removeAllListeners('connection.update'); } catch (e) {}
        try { sock.ev.removeAllListeners('creds.update'); } catch (e) {}
        try { sock.end(undefined); } catch (e) {}
        sock = null;
    }
}

function clearAuthFolder() {
    try {
        if (fs.existsSync('auth_info_baileys')) {
            fs.rmSync('auth_info_baileys', { recursive: true, force: true });
        }
    } catch (e) {}
}

function scheduleReconnect(mode, delayMs) {
    clearConnectionTimers();
    reconnectTimerId = setTimeout(() => {
        reconnectTimerId = null;
        connectToWhatsApp(mode);
    }, delayMs);
}

function scheduleNextQueue(ms) {
    if (queueTimerId) {
        clearTimeout(queueTimerId);
        queueTimerId = null;
    }
    queueTimerId = setTimeout(() => {
        queueTimerId = null;
        processQueue();
    }, ms);
}

async function connectToWhatsApp(mode = 'qr') {
    try {
        connectMode = mode;
        safeCloseSocket();
        hasRequestedCode = false;

        const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');
        const waVersion = await getLatestWAVersionSafe();

        const browserTuple = mode === 'pair'
            ? ((Browsers && typeof Browsers.ubuntu === 'function') ? Browsers.ubuntu('Chrome') : ['Ubuntu', 'Chrome', '20.0.04'])
            : ((Browsers && typeof Browsers.macOS === 'function') ? Browsers.macOS('Chrome') : ['Mac OS', 'Chrome', '121.0.0']);

        sock = makeWASocket({
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, logger)
            },
            version: waVersion,
            printQRInTerminal: false,
            logger: logger,
            browser: browserTuple,
            connectTimeoutMs: 60000,
            keepAliveIntervalMs: 30000,
            defaultQueryTimeoutMs: 30000,
            emitOwnEvents: false,
            markOnlineOnConnect: false,
            syncFullHistory: false,
            generateHighQualityLinkPreview: false
        });

        if (mode === 'pair' && !state.creds.registered) {
            latestQR = null;
            latestPairCode = null;
            statusMessage = `⏳ Generating Pairing Code for +${MY_NUMBER}...`;

            pairTimerId = setTimeout(async () => {
                pairTimerId = null;
                if (hasRequestedCode || !sock || isConnected || connectMode !== 'pair') return;
                hasRequestedCode = true;
                try {
                    const cleanNumber = MY_NUMBER.replace(/[^0-9]/g, '');
                    const rawCode = await sock.requestPairingCode(cleanNumber);
                    const formatted = rawCode ? (rawCode.match(/.{1,4}/g)?.join('-') || rawCode) : rawCode;
                    latestPairCode = formatted;
                    statusMessage = `📲 PAIRING CODE (+${cleanNumber}): ${formatted}`;
                    console.log(`🔥 PAIRING CODE: ${formatted}`);
                } catch (err) {
                    hasRequestedCode = false;
                    statusMessage = `⚠️ Pairing Code Error: ${err.message}. Click 'Get Fresh QR Code'.`;
                    console.log('Pairing Error:', err.message);
                }
            }, 3500);
        }

        sock.ev.on('connection.update', async (update) => {
            const { connection, lastDisconnect, qr } = update;

            if (qr && connectMode === 'qr') {
                consecutive405 = 0;
                consecutive440 = 0;
                reconnectAttempts = 0;
                latestQR = qr;
                latestPairCode = null;
                isConnected = false;
                statusMessage = "📷 QR Code Ready! Bija phone ma aa screen kholi ne scan karo.";
                console.log('📷 Fresh QR generated!');
            }

            if (connection === 'open') {
                isConnected = true;
                consecutive405 = 0;
                consecutive440 = 0;
                reconnectAttempts = 0;
                lastDisconnectCode = 'None';
                latestQR = null;
                latestPairCode = null;
                isManualReconnect = false;
                hasRequestedCode = false;
                clearConnectionTimers();
                console.log('✅ WhatsApp Connected Successfully!');
                if (isRunning) {
                    statusMessage = `🚀 Auto-Pilot Active (${categoryNames[activeCategory]})`;
                    if (!queueTimerId && !isProcessing) scheduleNextQueue(2500);
                } else {
                    statusMessage = "✔️ WhatsApp Connected! Ready to send.";
                }
            } else if (connection === 'close') {
                isConnected = false;
                if (isManualReconnect) return;

                const statusCode = lastDisconnect?.error?.output?.statusCode;
                lastDisconnectCode = String(statusCode || 'timeout');
                console.log('Connection closed. Status code:', lastDisconnectCode);

                if (statusCode === DisconnectReason.loggedOut || statusCode === 401) {
                    isRunning = false;
                    latestQR = null;
                    latestPairCode = null;
                    nextSendTime = null;
                    saveData();
                    clearAuthFolder();
                    statusMessage = "📲 Logged out (Code 401). Click 'Get Fresh QR Code' below.";
                    return;
                }

                if (statusCode === 440 || statusCode === DisconnectReason.connectionReplaced) {
                    consecutive440++;
                    if (consecutive440 <= 2) {
                        statusMessage = `⚠️ Session Conflict (440). Waiting 45s before retry (${consecutive440}/2)...`;
                        scheduleReconnect('qr', 45 * 1000);
                    } else {
                        statusMessage = "❌ Conflict 440: Dada na phone ma extra Linked Devices logout karo, pachi 'Get Fresh QR Code' dabavo.";
                        clearConnectionTimers();
                    }
                    return;
                }

                if (statusCode === 405) {
                    consecutive405++;
                    latestQR = null;
                    latestPairCode = null;
                    if (consecutive405 === 1) clearAuthFolder();

                    if (consecutive405 <= 3) {
                        const waitSec = consecutive405 * 6;
                        statusMessage = `⚠️ Handshake 405 (Try ${consecutive405}/3). Waiting ${waitSec}s...`;
                        scheduleReconnect('qr', waitSec * 1000);
                    } else {
                        statusMessage = "❌ Error 405: Click 'Get Fresh QR Code' below to retry.";
                        clearConnectionTimers();
                    }
                    return;
                }

                if (statusCode === DisconnectReason.restartRequired || statusCode === 515) {
                    statusMessage = "🔄 Restarting session (515)...";
                    scheduleReconnect('qr', 3000);
                    return;
                }

                const isReg = Boolean(sock?.authState?.creds?.registered || sock?.authState?.creds?.me);
                if (isReg) {
                    reconnectAttempts++;
                    const waitSec = Math.min(60, reconnectAttempts * 8);
                    statusMessage = `🔄 Reconnecting in ${waitSec}s (Code: ${lastDisconnectCode})...`;
                    scheduleReconnect('qr', waitSec * 1000);
                } else if (connectMode === 'pair' && latestPairCode) {
                    statusMessage = `⚠️ Pairing timeout (Code ${lastDisconnectCode}). Click 'Get Fresh Pairing Code' or use QR.`;
                    clearConnectionTimers();
                } else {
                    reconnectAttempts++;
                    const waitSec = Math.min(45, reconnectAttempts * 6);
                    statusMessage = `🔄 Refreshing QR in ${waitSec}s (Code: ${lastDisconnectCode})...`;
                    scheduleReconnect('qr', waitSec * 1000);
                }
            }
        });

        sock.ev.on('creds.update', saveCreds);
    } catch (err) {
        console.log('Connection error:', err.message);
        statusMessage = `⚠️ Connection Error: ${err.message}`;
        scheduleReconnect('qr', 10000);
    }
}

connectToWhatsApp('qr');

// ================= DASHBOARD ROUTES ================= //
app.get('/', (req, res) => {
    checkDailyReset();
    if (!storesQueues[activeCategory]) activeCategory = 'jewelry';
    const currentQueue = storesQueues[activeCategory] || [];
    const failedCount = currentQueue.filter(s => s.status === 'Failed').length;
    const istNow = getISTNow();
    const inWindow = isWithinActiveWindow();

    let timerText = "";
    if (isRunning && nextSendTime) {
        const diffMin = Math.max(1, Math.ceil((nextSendTime - Date.now()) / 60000));
        timerText = `<br><span style="color:#38bdf8;">⏱️ Auto-Pilot <b>ON</b> (Next message in ~${diffMin} min)</span>`;
    } else if (isRunning) {
        timerText = `<br><span style="color:#38bdf8;">🔄 Auto-Pilot <b>ON</b> (Active Window: ${startTime} - ${endTime} IST)</span>`;
    }

    res.send(`
    <!DOCTYPE html>
    <html>
    <head>
        <title>Mann's Auto-Dispatcher</title>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"></script>
        <style>
            body { background-color: #0b1116; color: #ffffff; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; margin: 0; padding: 15px; }
            .card { background-color: #131b23; border: 1px solid #222e3a; border-radius: 12px; padding: 20px; margin-bottom: 20px; }
            h2 { margin-top: 0; font-size: 22px; display: flex; align-items: center; gap: 10px; }
            .status-line { font-size: 18px; font-weight: 500; margin: 15px 0; display: flex; justify-content: space-between; align-items: center; }
            .status-box { background-color: #1c2733; padding: 14px; border-radius: 8px; color: #cfd8dc; margin-bottom: 18px; font-size: 15px; line-height: 1.5; }
            .sent-counter { font-size: 20px; font-weight: bold; margin-bottom: 18px; }
            .btn { width: 100%; padding: 14px; border-radius: 8px; font-size: 16px; font-weight: bold; cursor: pointer; margin-bottom: 12px; border: none; display: flex; justify-content: center; align-items: center; gap: 8px; color: white; }
            .btn-start { background-color: #00a870; }
            .btn-stop { background-color: #ef4444; }
            .btn-reset { background-color: #1c2733; border: 1px solid #37475a; color: #e2e8f0; font-weight: 500; }
            .btn-reconnect { background-color: #1c2733; border: 1px solid #d97706; color: #fbbf24; font-weight: 500; }
            .btn-pair { background-color: #1c2733; border: 1px solid #3b82f6; color: #60a5fa; font-weight: 500; }
            .btn-add { background-color: #00a870; border: 1px solid #00a870; color: #ffffff; margin-top: 10px; }
            .btn-remove { background-color: #131b23; border: 1px solid #ef4444; color: #ef4444; font-weight: 500; padding: 10px; margin-bottom: 10px; }
            .btn-retry { background-color: #131b23; border: 1px solid #38bdf8; color: #38bdf8; font-weight: 500; padding: 10px; margin-bottom: 15px; }
            
            #qr-wrap { display: none; text-align: center; background: #ffffff; padding: 16px; border-radius: 10px; margin-bottom: 16px; }
            #qrcode { display: inline-block; margin: 0 auto; }
            #qrcode img, #qrcode canvas { margin: 0 auto; display: block; }
            #pair-wrap { display: none; text-align: center; background: #142e26; border: 2px solid #00a870; padding: 16px; border-radius: 10px; margin-bottom: 16px; }
            .pair-digits { font-size: 28px; font-weight: 800; letter-spacing: 3px; color: #fbbf24; margin: 8px 0; }

            .cat-row { display: flex; justify-content: space-between; align-items: center; background-color: #1c2733; padding: 12px 15px; border-radius: 8px; margin-bottom: 10px; border: 1px solid #2e3d4f; }
            .cat-row.active { border: 2px solid #00a870; background-color: #142e26; }
            .cat-info { font-size: 16px; font-weight: 600; }
            .cat-sub { font-size: 13px; color: #94a3b8; margin-top: 3px; }
            .btn-switch { background-color: #3b82f6; color: white; border: none; padding: 8px 14px; border-radius: 6px; font-weight: bold; cursor: pointer; }
            .badge-active { background-color: #00a870; color: white; padding: 6px 12px; border-radius: 6px; font-size: 13px; font-weight: bold; }

            .time-row { display: flex; gap: 12px; }
            .time-col { flex: 1; }
            .info-pill { background-color: #142e26; border: 1px solid #00a870; color: #a7f3d0; padding: 10px 12px; border-radius: 8px; font-size: 13px; margin-bottom: 16px; line-height: 1.5; }
            .check-row { display: flex; align-items: center; gap: 10px; background: #1c2733; border: 1px solid #2e3d4f; padding: 12px; border-radius: 8px; margin-bottom: 16px; cursor: pointer; }
            .check-row input { width: 20px; height: 20px; accent-color: #00a870; margin: 0; }

            label { display: block; margin-bottom: 8px; font-size: 15px; color: #e2e8f0; }
            input[type="number"], input[type="time"], textarea { width: 100%; background-color: #1c2733; border: 1px solid #2e3d4f; color: #ffffff; padding: 12px; border-radius: 8px; font-size: 15px; box-sizing: border-box; margin-bottom: 16px; font-family: inherit; }
            textarea { font-family: monospace; line-height: 1.4; }
            .queue-item { padding: 14px 0; border-bottom: 1px solid #1e293b; font-size: 16px; line-height: 1.4; }
            form { margin: 0; }
        </style>
    </head>
    <body>

        <div class="card">
            <h2>🚀 Mann's Auto-Dispatcher</h2>
            <div class="status-line">
                <span>${isConnected ? '🟢 Connected' : '🔴 Disconnected'}</span>
                <span style="font-size:13px; color:#94a3b8;">IST: ${istNow.formatted} ${inWindow ? '(☀️ Active)' : '(🌙 Sleep)'}</span>
            </div>

            <div id="qr-wrap">
                <div id="qrcode"></div>
                <div style="color:#0b1116; font-weight:bold; font-size:14px; margin-top:10px;">
                    📷 WhatsApp → Linked Devices → Link a Device → Scan QR
                </div>
                <div style="color:#475569; font-size:12px; margin-top:4px;">
                    (QR auto-updates every 3 sec — no need to refresh!)
                </div>
            </div>

            <div id="pair-wrap">
                <div style="color:#a7f3d0; font-size:14px;">📲 Pairing Code for +${MY_NUMBER}</div>
                <div id="pair-code-val" class="pair-digits"></div>
                <div style="color:#cbd5e1; font-size:12px;">Enter this in WhatsApp within 45 seconds</div>
            </div>

            <div class="status-box">
                <b id="live-status" style="color: #fbbf24; font-size: 16px; letter-spacing: 0.4px;">${escapeHtml(statusMessage)}</b>
                ${timerText}<br>
                <small style="color: #00a870;">Category: <b>${categoryNames[activeCategory]}</b> | ⏰ Window: <b>${startTime} - ${endTime}</b></small><br>
                <small style="color: #94a3b8;">📱 +${MY_NUMBER} | 📥 Auto-Archive: <b>${autoArchive ? 'ON' : 'OFF'}</b> | Last Code: <b>${escapeHtml(lastDisconnectCode)}</b></small>
            </div>
            <div class="sent-counter">
                Sent Today: ${sentToday} / ${limitPerDay}
            </div>

            <form action="/start" method="POST">
                <button type="submit" class="btn btn-start">▶ START DISPATCHER (24/7 Auto)</button>
            </form>
            <form action="/stop" method="POST">
                <button type="submit" class="btn btn-stop">⏹ STOP DISPATCHER</button>
            </form>
            <form action="/reset" method="POST">
                <button type="submit" class="btn btn-reset">🔄 Reset Today Counter (0/${limitPerDay})</button>
            </form>
            <form action="/reconnect" method="POST">
                <button type="submit" class="btn btn-reconnect">📷 Get Fresh QR Code (Reset Session)</button>
            </form>
            ${!isConnected ? `
            <form action="/pair-code" method="POST">
                <button type="submit" class="btn btn-pair">🔢 Get Fresh Pairing Code (+${MY_NUMBER})</button>
            </form>` : ''}
        </div>

        <div class="card">
            <h2>📂 Select Category (Switch)</h2>
            <div class="cat-row ${activeCategory === 'boys' ? 'active' : ''}">
                <div><div class="cat-info">👔 Boys / Men's Stores</div><div class="cat-sub">Total: ${storesQueues.boys.length} | Pending: ${storesQueues.boys.filter(s => s.status === 'Pending').length}</div></div>
                ${activeCategory === 'boys' ? `<span class="badge-active">✅ ACTIVE</span>` : `<form action="/switch" method="POST"><input type="hidden" name="category" value="boys"><button type="submit" class="btn-switch">Switch to This</button></form>`}
            </div>
            <div class="cat-row ${activeCategory === 'girls' ? 'active' : ''}">
                <div><div class="cat-info">👗 Girls / Women's Stores</div><div class="cat-sub">Total: ${storesQueues.girls.length} | Pending: ${storesQueues.girls.filter(s => s.status === 'Pending').length}</div></div>
                ${activeCategory === 'girls' ? `<span class="badge-active">✅ ACTIVE</span>` : `<form action="/switch" method="POST"><input type="hidden" name="category" value="girls"><button type="submit" class="btn-switch">Switch to This</button></form>`}
            </div>
            <div class="cat-row ${activeCategory === 'jewelry' ? 'active' : ''}">
                <div><div class="cat-info">💍 Girls Jewelry Stores</div><div class="cat-sub">Total: ${storesQueues.jewelry.length} | Pending: ${storesQueues.jewelry.filter(s => s.status === 'Pending').length}</div></div>
                ${activeCategory === 'jewelry' ? `<span class="badge-active">✅ ACTIVE</span>` : `<form action="/switch" method="POST"><input type="hidden" name="category" value="jewelry"><button type="submit" class="btn-switch">Switch to This</button></form>`}
            </div>
        </div>

        <div class="card">
            <h2>⚙️ Settings (${categoryNames[activeCategory]})</h2>
            <div class="info-pill">
                ✨ <b>Auto-Recovery Watchdog + Safe 2-Part Engine:</b> Disconnect thay to queue bandh nahi thay, jate resume thase ane 2 sec pachi chat <b>Archived</b> ma jase.
            </div>
            <form action="/save" method="POST">
                <label>Limit/Day:</label>
                <input type="number" name="limitPerDay" min="1" max="50" value="${limitPerDay}" required>

                <div class="time-row">
                    <div class="time-col">
                        <label>Min Delay (min):</label>
                        <input type="number" name="minDelay" min="5" value="${minDelay}" required>
                    </div>
                    <div class="time-col">
                        <label>Max Delay (min):</label>
                        <input type="number" name="maxDelay" min="5" value="${maxDelay}" required>
                    </div>
                </div>

                <div class="time-row">
                    <div class="time-col">
                        <label>☀️ Start Time (IST):</label>
                        <input type="time" name="startTime" value="${startTime}" required>
                    </div>
                    <div class="time-col">
                        <label>🌙 Stop Time (IST):</label>
                        <input type="time" name="endTime" value="${endTime}" required>
                    </div>
                </div>

                <label class="check-row">
                    <input type="checkbox" name="autoArchive" value="1" ${autoArchive ? 'checked' : ''}>
                    <span>📥 <b>Auto-Archive Chat</b> (Send thaya pachi main screen thi hide karo)</span>
                </label>

                <button type="submit" class="btn btn-start">💾 Save Settings</button>
            </form>
        </div>

        <div class="card">
            <h2>➕ Add Stores (${categoryNames[activeCategory]})</h2>
            <form action="/add" method="POST">
                <textarea name="stores" rows="5" placeholder="Khushi Jewels Surat, 919925891081&#10;Shree Boutique Rajkot, 919737011811"></textarea>
                <button type="submit" class="btn btn-add">📥 Add Stores</button>
            </form>
        </div>

        <div class="card">
            <h2>📋 Stores Queue (${currentQueue.length})</h2>
            ${failedCount > 0 ? `
            <form action="/retry-failed" method="POST">
                <button type="submit" class="btn btn-retry">🔁 Retry 'Failed' Stores (${failedCount})</button>
            </form>` : ''}
            <form action="/remove-sent" method="POST">
                <button type="submit" class="btn btn-remove">🗑️ Remove Already 'Sent' Stores</button>
            </form>
            <div>
                ${currentQueue.length === 0 ? '<p style="color:#64748b;">Queue is empty. Paste stores above and click Add Stores!</p>' : ''}
                ${currentQueue.map((s, i) => `<div class="queue-item">${i + 1}. ${escapeHtml(s.name)} (${escapeHtml(s.phone)}) - <b style="color:${s.status === 'Sent' ? '#00a870' : (s.status === 'Failed' || s.status === 'Not on WhatsApp' ? '#ef4444' : '#fbbf24')}">${escapeHtml(s.status)}</b></div>`).join('')}
            </div>
        </div>

        <script>
            const wasConnected = ${isConnected ? 'true' : 'false'};
            let renderedQR = "";

            async function pollStatus() {
                try {
                    const res = await fetch('/qr-status');
                    const data = await res.json();

                    if (data.isConnected && !wasConnected) {
                        window.location.reload();
                        return;
                    }

                    const statusEl = document.getElementById('live-status');
                    if (statusEl && data.statusMessage) {
                        statusEl.textContent = data.statusMessage;
                    }

                    const qrWrap = document.getElementById('qr-wrap');
                    const qrDiv = document.getElementById('qrcode');
                    const pairWrap = document.getElementById('pair-wrap');
                    const pairVal = document.getElementById('pair-code-val');

                    if (!data.isConnected && data.latestQR) {
                        pairWrap.style.display = 'none';
                        qrWrap.style.display = 'block';
                        if (data.latestQR !== renderedQR) {
                            renderedQR = data.latestQR;
                            qrDiv.innerHTML = '';
                            if (typeof QRCode !== 'undefined') {
                                new QRCode(qrDiv, {
                                    text: data.latestQR,
                                    width: 240,
                                    height: 240,
                                    correctLevel: QRCode.CorrectLevel.L
                                });
                            } else {
                                const img = document.createElement('img');
                                img.src = 'https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=' + encodeURIComponent(data.latestQR);
                                img.style.width = '240px';
                                img.style.height = '240px';
                                qrDiv.appendChild(img);
                            }
                        }
                    } else if (!data.isConnected && data.latestPairCode) {
                        qrWrap.style.display = 'none';
                        pairWrap.style.display = 'block';
                        pairVal.textContent = data.latestPairCode;
                    } else {
                        qrWrap.style.display = 'none';
                        pairWrap.style.display = 'none';
                    }
                } catch (e) {}
            }

            if (!wasConnected) {
                pollStatus();
                setInterval(pollStatus, 3000);
            }
        </script>
    </body>
    </html>
    `);
});

app.post('/switch', (req, res) => {
    const newCat = req.body.category;
    if (storesQueues[newCat]) {
        activeCategory = newCat;
        statusMessage = `🔄 Switched to ${categoryNames[activeCategory]}!`;
        saveData();
    }
    res.redirect('/');
});

app.post('/start', (req, res) => {
    checkDailyReset();
    if (!isConnected) {
        statusMessage = "❌ Cannot start: WhatsApp not connected! Scan QR Code first.";
        return res.redirect('/');
    }
    const pendingCount = (storesQueues[activeCategory] || []).filter(s => s.status === 'Pending').length;
    if (pendingCount === 0) {
        statusMessage = `⚠️ No pending stores in ${categoryNames[activeCategory]}! Add stores first.`;
        return res.redirect('/');
    }

    isRunning = true;
    saveData();
    if (!isProcessing) {
        scheduleNextQueue(500);
    }
    res.redirect('/');
});

app.post('/stop', (req, res) => {
    isRunning = false;
    nextSendTime = null;
    if (queueTimerId) {
        clearTimeout(queueTimerId);
        queueTimerId = null;
    }
    statusMessage = "🛑 Dispatcher Stopped by User.";
    saveData();
    res.redirect('/');
});

app.post('/reset', (req, res) => {
    sentToday = 0;
    lastResetDate = getISTNow().dateStr;
    statusMessage = "🔄 Today's counter reset to 0!";
    saveData();
    if (isRunning && isConnected && !isProcessing) {
        scheduleNextQueue(1000);
    }
    res.redirect('/');
});

app.post('/reconnect', (req, res) => {
    try {
        isManualReconnect = true;
        consecutive405 = 0;
        consecutive440 = 0;
        reconnectAttempts = 0;
        if (queueTimerId) {
            clearTimeout(queueTimerId);
            queueTimerId = null;
        }
        isRunning = false;
        isProcessing = false;
        nextSendTime = null;
        isConnected = false;
        latestQR = null;
        latestPairCode = null;
        saveData();

        safeCloseSocket();
        clearAuthFolder();

        statusMessage = "⏳ Generating Fresh QR Code... Wait 4 sec!";
        reconnectTimerId = setTimeout(() => {
            reconnectTimerId = null;
            isManualReconnect = false;
            connectToWhatsApp('qr');
        }, 1200);
    } catch (e) {
        statusMessage = `⚠️ Reconnect Error: ${e.message}`;
    }
    res.redirect('/');
});

app.post('/pair-code', (req, res) => {
    try {
        isManualReconnect = true;
        consecutive405 = 0;
        consecutive440 = 0;
        reconnectAttempts = 0;
        if (queueTimerId) {
            clearTimeout(queueTimerId);
            queueTimerId = null;
        }
        isRunning = false;
        isProcessing = false;
        nextSendTime = null;
        isConnected = false;
        latestQR = null;
        latestPairCode = null;
        saveData();

        safeCloseSocket();
        clearAuthFolder();

        statusMessage = `⏳ Generating Fresh Pairing Code for +${MY_NUMBER}...`;
        reconnectTimerId = setTimeout(() => {
            reconnectTimerId = null;
            isManualReconnect = false;
            connectToWhatsApp('pair');
        }, 1200);
    } catch (e) {
        statusMessage = `⚠️ Pairing Code Error: ${e.message}`;
    }
    res.redirect('/');
});

app.post('/save', (req, res) => {
    const newLimit = parseInt(req.body.limitPerDay, 10);
    const newMin = parseInt(req.body.minDelay, 10);
    const newMax = parseInt(req.body.maxDelay, 10);

    if (!isNaN(newLimit) && newLimit >= 1) limitPerDay = newLimit;
    if (!isNaN(newMin) && newMin >= 5) minDelay = newMin;
    if (!isNaN(newMax) && newMax >= 5) maxDelay = Math.max(minDelay, newMax);

    if (req.body.startTime && /^\d{2}:\d{2}$/.test(req.body.startTime)) startTime = req.body.startTime;
    if (req.body.endTime && /^\d{2}:\d{2}$/.test(req.body.endTime)) endTime = req.body.endTime;

    autoArchive = req.body.autoArchive === '1';

    saveData();

    if (!isRunning) {
        statusMessage = `💾 Settings Saved! (Window: ${startTime} - ${endTime} IST | Auto-Archive: ${autoArchive ? 'ON' : 'OFF'})`;
    } else if (isConnected && !isProcessing && !nextSendTime) {
        scheduleNextQueue(1000);
    }
    res.redirect('/');
});

app.post('/add', (req, res) => {
    const rawInput = req.body.stores || '';
    const lines = rawInput.split(/\r?\n/);
    let addedCount = 0;

    if (!storesQueues[activeCategory]) storesQueues[activeCategory] = [];

    lines.forEach(line => {
        const trimmed = line.trim();
        if (!trimmed) return;
        if (/^store_name|^name\s*,/i.test(trimmed)) return;

        const phoneMatch = trimmed.match(/(?:(?:\+|00)?91[\s\-]*)?([6-9]\d{4}[\s\-]*\d{5})/);
        if (phoneMatch) {
            const digits10 = phoneMatch[1].replace(/\D/g, '');
            const cleanPhone = '91' + digits10;

            let namePart = trimmed.substring(0, phoneMatch.index)
                .replace(/[,;\t|]+$/, '')
                .replace(/^["']|["']$/g, '')
                .trim();
            if (namePart.includes(',')) namePart = namePart.split(',')[0].trim();
            if (!namePart) namePart = "Store";

            const exists = storesQueues[activeCategory].some(s => s.phone === cleanPhone);
            if (!exists) {
                storesQueues[activeCategory].push({ name: namePart, phone: cleanPhone, status: 'Pending' });
                addedCount++;
            }
        }
    });

    saveData();
    statusMessage = addedCount > 0
        ? `✅ Successfully added ${addedCount} stores to ${categoryNames[activeCategory]}!`
        : `⚠️ 0 new stores added (Check format or already in queue).`;
    res.redirect('/');
});

app.post('/retry-failed', (req, res) => {
    let count = 0;
    (storesQueues[activeCategory] || []).forEach(s => {
        if (s.status === 'Failed') {
            s.status = 'Pending';
            count++;
        }
    });
    saveData();
    statusMessage = `🔁 Moved ${count} Failed stores back to Pending!`;
    if (isRunning && isConnected && !isProcessing && !queueTimerId) {
        scheduleNextQueue(1500);
    }
    res.redirect('/');
});

app.post('/remove-sent', (req, res) => {
    storesQueues[activeCategory] = (storesQueues[activeCategory] || []).filter(s => s.status !== 'Sent');
    statusMessage = `🗑️ Removed 'Sent' stores from ${categoryNames[activeCategory]}.`;
    saveData();
    res.redirect('/');
});

// ================= MESSAGE & AUTO-ARCHIVE ENGINE ================= //
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForConnection(maxWaitMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
        if (isConnected && sock) return true;
        await sleep(1000);
    }
    return Boolean(isConnected && sock);
}

function buildTwoPartMessage(category, storeName) {
    const catSet = messageSets[category] || messageSets.jewelry;
    const raw1 = catSet.part1[Math.floor(Math.random() * catSet.part1.length)];
    const raw2 = catSet.part2[Math.floor(Math.random() * catSet.part2.length)];
    const storeDomain = storeName.toLowerCase().replace(/[^a-z0-9]/g, '') || 'yourstore';

    const msg1 = raw1
        .replace(/{storeName}/g, storeName)
        .replace(/{storeDomain}/g, storeDomain);
    const msg2 = raw2
        .replace(/{storeName}/g, storeName)
        .replace(/{storeDomain}/g, storeDomain);

    return { msg1, msg2 };
}

async function sendTextWithRetry(jid, text, maxAttempts = 3) {
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            const ready = await waitForConnection(15000);
            if (!ready) {
                const discErr = new Error('WhatsApp socket disconnected');
                discErr.isDisconnect = true;
                throw discErr;
            }
            return await sock.sendMessage(jid, { text });
        } catch (err) {
            lastError = err;
            console.log(`Send attempt ${attempt} failed for ${jid}:`, err.message);
            if (attempt < maxAttempts) {
                await sleep(3000);
            }
        }
    }
    throw lastError || new Error('Failed to send message');
}

async function archiveChatSafely(jid, lastSentMsg) {
    if (!autoArchive || !sock || !isConnected || !lastSentMsg?.key) return false;

    const ts = Number(lastSentMsg.messageTimestamp) || Math.floor(Date.now() / 1000);
    const payload = {
        archive: true,
        lastMessages: [
            {
                key: lastSentMsg.key,
                messageTimestamp: ts
            }
        ]
    };

    for (let attempt = 1; attempt <= 2; attempt++) {
        try {
            await sleep(attempt === 1 ? 2000 : 3000);
            if (!sock || !isConnected) return false;
            await sock.chatModify(payload, jid);
            console.log(`📥 Auto-Archived chat: ${jid}`);
            return true;
        } catch (err) {
            console.log(`Archive attempt ${attempt} skipped for ${jid}:`, err.message);
        }
    }
    return false;
}

async function processQueue() {
    if (isProcessing) return;
    isProcessing = true;

    let currentStore = null;
    let msg1Sent = false;

    try {
        checkDailyReset();
        if (!isRunning) return;

        // Fix: Never silently stop if temporarily reconnecting
        if (!isConnected || !sock) {
            const ready = await waitForConnection(15000);
            if (!ready) {
                nextSendTime = null;
                statusMessage = `⏳ Waiting for WhatsApp reconnect (Last Code: ${lastDisconnectCode}). Checking again in 30s...`;
                if (isRunning) scheduleNextQueue(30 * 1000);
                return;
            }
        }

        if (!isWithinActiveWindow()) {
            nextSendTime = null;
            statusMessage = `🌙 Sleep Mode: Active time (${startTime} - ${endTime} IST) bahar che. Auto-resuming at ${startTime} IST...`;
            saveData();
            scheduleNextQueue(5 * 60 * 1000);
            return;
        }

        if (sentToday >= limitPerDay) {
            nextSendTime = null;
            statusMessage = `🎯 Daily limit (${sentToday}/${limitPerDay}) done! Auto-resuming tomorrow at ${startTime} IST...`;
            saveData();
            scheduleNextQueue(10 * 60 * 1000);
            return;
        }

        const currentQueue = storesQueues[activeCategory] || [];
        currentStore = currentQueue.find(s => s.status === 'Pending');

        if (!currentStore) {
            isRunning = false;
            nextSendTime = null;
            statusMessage = `✅ All pending stores in ${categoryNames[activeCategory]} completed!`;
            saveData();
            return;
        }

        const waResult = await sock.onWhatsApp(`${currentStore.phone}@s.whatsapp.net`);
        const waCheck = Array.isArray(waResult) ? waResult[0] : null;

        if (!waCheck || !waCheck.exists) {
            currentStore.status = 'Not on WhatsApp';
            saveData();
            statusMessage = `⚠️ ${currentStore.name} is not on WhatsApp. Skipping in 5 sec...`;
            if (isRunning) scheduleNextQueue(5000);
            return;
        }

        const jid = waCheck.jid;
        const { msg1, msg2 } = buildTwoPartMessage(activeCategory, currentStore.name);

        // Lighter typing indicator (removed presenceSubscribe on unknown numbers)
        try {
            await sock.sendPresenceUpdate('composing', jid);
            await sleep(2200 + Math.floor(Math.random() * 1300));
            await sock.sendPresenceUpdate('paused', jid);
        } catch (e) {}

        if (!isRunning) return;
        const sentMsg1 = await sendTextWithRetry(jid, msg1, 3);
        msg1Sent = true;

        try {
            await sleep(1000);
            await sock.sendPresenceUpdate('composing', jid);
            await sleep(2500 + Math.floor(Math.random() * 2000));
            await sock.sendPresenceUpdate('paused', jid);
        } catch (e) {}

        const sentMsg2 = await sendTextWithRetry(jid, msg2, 3);
        const archived = await archiveChatSafely(jid, sentMsg2 || sentMsg1);

        currentStore.status = 'Sent';
        sentToday++;
        saveData();

        if (!isRunning) {
            nextSendTime = null;
            statusMessage = `🛑 Stopped after completing both messages to ${currentStore.name}.`;
            return;
        }

        if (sentToday >= limitPerDay) {
            nextSendTime = null;
            statusMessage = `✅ Sent to ${currentStore.name}${archived ? ' (📥 Archived)' : ''}. 🎯 Daily limit (${sentToday}/${limitPerDay}) done!`;
            scheduleNextQueue(10 * 60 * 1000);
            return;
        }

        const safeMax = Math.max(minDelay, maxDelay);
        const delayMinutes = Math.floor(Math.random() * (safeMax - minDelay + 1)) + minDelay;
        nextSendTime = Date.now() + (delayMinutes * 60 * 1000);
        statusMessage = `✅ Sent 2-part msg to ${currentStore.name}${archived ? ' (📥 Archived)' : ''}. Next in ${delayMinutes} min...`;
        console.log(`[${activeCategory.toUpperCase()}] Sent both msgs to ${currentStore.name} (${currentStore.phone}) | Archived: ${archived} | Next in ${delayMinutes}m`);

        if (isRunning) {
            scheduleNextQueue(delayMinutes * 60 * 1000);
        }
    } catch (err) {
        console.log('Send Error:', err.message);
        const isNetworkError = Boolean(
            err.isDisconnect ||
            !isConnected ||
            /closed|timeout|disconnected|timed out/i.test(err.message || '')
        );

        if (!msg1Sent && isNetworkError && currentStore) {
            // Keep Pending if Msg 1 never went due to disconnect
            statusMessage = `⏳ Network hiccup for ${currentStore.name}. Keeping Pending & retrying in 2 min...`;
            nextSendTime = Date.now() + (2 * 60 * 1000);
            if (isRunning) scheduleNextQueue(2 * 60 * 1000);
        } else {
            if (currentStore && currentStore.status === 'Pending') {
                currentStore.status = 'Failed';
                saveData();
                statusMessage = `❌ Failed for ${currentStore.name}. Trying next in 1 min...`;
            }
            nextSendTime = Date.now() + 60000;
            if (isRunning) scheduleNextQueue(60 * 1000);
        }
    } finally {
        isProcessing = false;
    }
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Dashboard running on port ${PORT}`);
});

const express = require('express');
const {
    makeWASocket,
    useMultiFileAuthState,
    Browsers,
    DisconnectReason,
    makeCacheableSignalKeyStore,
    fetchLatestBaileysVersion
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');
const http = require('http');
const https = require('https');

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
let latestQR = null;
let statusMessage = "⏳ Connecting to WhatsApp...";
let timerId = null;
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
        console.log(`🌅 New Day (${today})! Daily counter automatically reset to 0.`);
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

// ================= ANTI-SLEEP SELF-PING (RENDER) ================= //
const RENDER_EXTERNAL_URL = process.env.RENDER_EXTERNAL_URL || "https://whatsapp-bot-6ig6.onrender.com";

setInterval(() => {
    const isNewDay = checkDailyReset();
    if (isNewDay && isRunning && isConnected && !isProcessing) {
        scheduleNext(1000);
    }
    try {
        const pingUrl = `${RENDER_EXTERNAL_URL.replace(/\/+$/, '')}/ping`;
        const client = pingUrl.startsWith('https') ? https : http;
        client.get(pingUrl, (res) => { res.resume(); }).on('error', () => {});
    } catch (e) {}
}, 4 * 60 * 1000);

app.get('/ping', (req, res) => res.status(200).send('OK'));

// ================= SOCKET & QR / PAIRING ENGINE ================= //
function safeCloseSocket() {
    if (sock) {
        try { sock.ev.removeAllListeners('connection.update'); } catch (e) {}
        try { sock.ev.removeAllListeners('creds.update'); } catch (e) {}
        try { sock.end(undefined); } catch (e) {}
        sock = null;
    }
}

function scheduleNext(ms) {
    if (timerId) {
        clearTimeout(timerId);
        timerId = null;
    }
    timerId = setTimeout(() => {
        timerId = null;
        processQueue();
    }, ms);
}

async function connectToWhatsApp() {
    try {
        safeCloseSocket();
        latestQR = null;
        const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');

        let waVersion;
        try {
            const latest = await fetchLatestBaileysVersion();
            waVersion = latest.version;
            console.log(`Using WhatsApp Web v${waVersion.join('.')}`);
        } catch (e) {
            console.log('Using default Baileys WA version.');
        }

        const socketConfig = {
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, logger)
            },
            printQRInTerminal: false,
            logger: logger,
            browser: Browsers.macOS('Chrome'),
            connectTimeoutMs: 60000,
            keepAliveIntervalMs: 25000,
            emitOwnEvents: false,
            markOnlineOnConnect: false,
            syncFullHistory: false,
            generateHighQualityLinkPreview: false
        };

        if (waVersion) {
            socketConfig.version = waVersion;
        }

        sock = makeWASocket(socketConfig);

        sock.ev.on('connection.update', async (update) => {
            const { connection, lastDisconnect, qr } = update;

            if (qr) {
                latestQR = qr;
                isConnected = false;
                statusMessage = "📷 QR Code Ready! Bija phone ma aa page kholi ne scan karo.";
                console.log('📷 New QR Code generated on dashboard!');
            }

            if (connection === 'open') {
                isConnected = true;
                latestQR = null;
                isManualReconnect = false;
                console.log('✅ WhatsApp Connected Successfully!');
                if (isRunning) {
                    statusMessage = `🚀 Auto-Pilot Active (${categoryNames[activeCategory]})`;
                    if (!timerId && !isProcessing) scheduleNext(2000);
                } else {
                    statusMessage = "✔️ WhatsApp Connected! Ready to send.";
                }
            } else if (connection === 'close') {
                isConnected = false;
                if (isManualReconnect) return;

                const statusCode = lastDisconnect?.error?.output?.statusCode;
                console.log('Connection closed. Status code:', statusCode);

                if (statusCode === DisconnectReason.loggedOut) {
                    isRunning = false;
                    latestQR = null;
                    nextSendTime = null;
                    saveData();
                    if (fs.existsSync('auth_info_baileys')) {
                        fs.rmSync('auth_info_baileys', { recursive: true, force: true });
                    }
                    statusMessage = "📲 Logged out. Generating fresh QR Code...";
                    setTimeout(() => connectToWhatsApp(), 2000);
                } else if (
                    statusCode === DisconnectReason.restartRequired ||
                    statusCode === 515 ||
                    sock?.authState?.creds?.registered ||
                    Boolean(sock?.authState?.creds?.me)
                ) {
                    statusMessage = "🔄 Reconnecting to WhatsApp...";
                    setTimeout(() => connectToWhatsApp(), 2000);
                } else {
                    statusMessage = "🔄 Refreshing connection...";
                    setTimeout(() => connectToWhatsApp(), 3000);
                }
            }
        });

        sock.ev.on('creds.update', saveCreds);
    } catch (err) {
        console.log('Connection error, retrying in 5s:', err.message);
        statusMessage = `⚠️ Connection Error: ${err.message}. Retrying...`;
        setTimeout(() => connectToWhatsApp(), 5000);
    }
}

connectToWhatsApp();

// ================= DASHBOARD ROUTES ================= //
app.get('/', (req, res) => {
    checkDailyReset();
    if (!storesQueues[activeCategory]) activeCategory = 'jewelry';
    const currentQueue = storesQueues[activeCategory] || [];
    const istNow = getISTNow();
    const inWindow = isWithinActiveWindow();

    let timerText = "";
    if (isRunning && nextSendTime) {
        const diffMin = Math.max(1, Math.ceil((nextSendTime - Date.now()) / 60000));
        timerText = `<br><span style="color:#38bdf8;">⏱️ Auto-Pilot <b>ON</b> (Next message in ~${diffMin} min)</span>`;
    } else if (isRunning) {
        timerText = `<br><span style="color:#38bdf8;">🔄 Auto-Pilot <b>ON</b> (Active Window: ${startTime} - ${endTime} IST)</span>`;
    }

    const qrBlock = (!isConnected && latestQR) ? `
        <div style="text-align:center; background:#ffffff; padding:16px; border-radius:10px; margin-bottom:16px;">
            <img src="https://api.qrserver.com/v1/create-qr-code/?size=260x260&data=${encodeURIComponent(latestQR)}" alt="WhatsApp QR Code" style="width:240px; height:240px; max-width:100%; display:block; margin:0 auto;">
            <div style="color:#0b1116; font-weight:bold; font-size:14px; margin-top:10px;">
                📷 WhatsApp → Linked Devices → Link a Device → Scan QR
            </div>
            <div style="margin-top:8px;">
                <a href="/" style="display:inline-block; background:#00a870; color:#fff; padding:8px 16px; border-radius:6px; text-decoration:none; font-size:13px; font-weight:bold;">🔄 Refresh QR / Status</a>
            </div>
        </div>
    ` : '';

    res.send(`
    <!DOCTYPE html>
    <html>
    <head>
        <title>Mann's Auto-Dispatcher</title>
        <meta name="viewport" content="width=device-width, initial-scale=1">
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
            .btn-remove { background-color: #131b23; border: 1px solid #ef4444; color: #ef4444; font-weight: 500; padding: 10px; margin-bottom: 15px; }
            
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

            ${qrBlock}

            <div class="status-box">
                <b style="color: #fbbf24; font-size: 16px; letter-spacing: 0.4px;">${escapeHtml(statusMessage)}</b>
                ${timerText}<br>
                <small style="color: #00a870;">Category: <b>${categoryNames[activeCategory]}</b> | ⏰ Window: <b>${startTime} - ${endTime}</b></small><br>
                <small style="color: #94a3b8;">📱 +${MY_NUMBER} | 📥 Auto-Archive: <b>${autoArchive ? 'ON' : 'OFF'}</b> | 🛡️ 16-Combo: <b>ON</b></small>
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
                <button type="submit" class="btn btn-reconnect">📷 Get Fresh QR Code / Reconnect</button>
            </form>
            ${!isConnected ? `
            <form action="/pair-code" method="POST">
                <button type="submit" class="btn btn-pair">🔢 Try Pairing Code Instead (+${MY_NUMBER})</button>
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
                ✨ <b>Safe 2-Part Engine + Auto-Archive:</b> Har store ko Msg 1 + Msg 2 (Auto-Retry sathe) jay che, ane 2 sec pachi chat automatic <b>Archived</b> ma chali jay che.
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
            <form action="/remove-sent" method="POST">
                <button type="submit" class="btn btn-remove">🗑️ Remove Already 'Sent' Stores</button>
            </form>
            <div>
                ${currentQueue.length === 0 ? '<p style="color:#64748b;">Queue is empty. Paste stores above and click Add Stores!</p>' : ''}
                ${currentQueue.map((s, i) => `<div class="queue-item">${i + 1}. ${escapeHtml(s.name)} (${escapeHtml(s.phone)}) - <b style="color:${s.status === 'Sent' ? '#00a870' : (s.status === 'Failed' || s.status === 'Not on WhatsApp' ? '#ef4444' : '#fbbf24')}">${escapeHtml(s.status)}</b></div>`).join('')}
            </div>
        </div>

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
        scheduleNext(500);
    }
    res.redirect('/');
});

app.post('/stop', (req, res) => {
    isRunning = false;
    nextSendTime = null;
    if (timerId) {
        clearTimeout(timerId);
        timerId = null;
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
        scheduleNext(1000);
    }
    res.redirect('/');
});

app.post('/reconnect', (req, res) => {
    try {
        isManualReconnect = true;
        if (timerId) {
            clearTimeout(timerId);
            timerId = null;
        }
        isRunning = false;
        isProcessing = false;
        nextSendTime = null;
        isConnected = false;
        latestQR = null;
        saveData();

        safeCloseSocket();

        if (fs.existsSync('auth_info_baileys')) {
            fs.rmSync('auth_info_baileys', { recursive: true, force: true });
        }

        statusMessage = "⏳ Generating Fresh QR Code... Wait 4 sec & Refresh Page!";
        setTimeout(() => {
            isManualReconnect = false;
            connectToWhatsApp();
        }, 1000);
    } catch (e) {
        statusMessage = `⚠️ Reconnect Error: ${e.message}`;
    }
    res.redirect('/');
});

app.post('/pair-code', async (req, res) => {
    try {
        if (!sock || isConnected) return res.redirect('/');
        const cleanNumber = MY_NUMBER.replace(/[^0-9]/g, '');
        const rawCode = await sock.requestPairingCode(cleanNumber);
        const formattedCode = rawCode ? (rawCode.match(/.{1,4}/g)?.join('-') || rawCode) : rawCode;
        latestQR = null;
        statusMessage = `📲 PAIRING CODE (+${cleanNumber}): ${formattedCode}`;
    } catch (e) {
        statusMessage = `⚠️ Pairing Code Error: ${e.message}. Use QR Code instead!`;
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
        scheduleNext(1000);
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

app.post('/remove-sent', (req, res) => {
    storesQueues[activeCategory] = (storesQueues[activeCategory] || []).filter(s => s.status !== 'Sent');
    statusMessage = `🗑️ Removed 'Sent' stores from ${categoryNames[activeCategory]}.`;
    saveData();
    res.redirect('/');
});

// ================= MESSAGE & AUTO-ARCHIVE ENGINE ================= //
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

// Auto-Retry helper so Msg 1 & Msg 2 never drop on minor socket hiccups
async function sendTextWithRetry(jid, text, maxAttempts = 3) {
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            if (!sock || !isConnected) {
                throw new Error('WhatsApp socket disconnected');
            }
            const sent = await sock.sendMessage(jid, { text });
            if (sent && sent.key) return sent;
            return sent;
        } catch (err) {
            lastError = err;
            console.log(`Send attempt ${attempt} failed for ${jid}:`, err.message);
            if (attempt < maxAttempts) {
                await sleep(2500);
            }
        }
    }
    throw lastError || new Error('Failed to send message');
}

// Safe Auto-Archive helper (tries twice, never crashes queue)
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

    try {
        checkDailyReset();
        if (!isRunning || !isConnected || !sock) return;

        // 1. Daytime Lock Check (IST)
        if (!isWithinActiveWindow()) {
            nextSendTime = null;
            statusMessage = `🌙 Sleep Mode: Active time (${startTime} - ${endTime} IST) bahar che. Auto-resuming at ${startTime} IST...`;
            saveData();
            scheduleNext(5 * 60 * 1000);
            return;
        }

        // 2. Daily Limit Check
        if (sentToday >= limitPerDay) {
            nextSendTime = null;
            statusMessage = `🎯 Daily limit (${sentToday}/${limitPerDay}) done! Auto-resuming tomorrow at ${startTime} IST...`;
            saveData();
            scheduleNext(10 * 60 * 1000);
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
            if (isRunning) scheduleNext(5000);
            return;
        }

        const jid = waCheck.jid;
        const { msg1, msg2 } = buildTwoPartMessage(activeCategory, currentStore.name);

        // Part 1: Natural typing + Send Msg 1 (with retry)
        try {
            await sock.presenceSubscribe(jid);
            await sleep(800);
            await sock.sendPresenceUpdate('composing', jid);
            await sleep(2200 + Math.floor(Math.random() * 1300));
            await sock.sendPresenceUpdate('paused', jid);
        } catch (e) {}

        if (!isRunning || !isConnected || !sock) return;
        const sentMsg1 = await sendTextWithRetry(jid, msg1, 3);

        // Part 2: Natural Gap (3.5-5.5 sec) + Typing + Send Msg 2
        // Note: Ek vaar Msg 1 gayo pachi STOP dabavai jay to pan Msg 2 puro moklse jethi adhuro msg na jay
        try {
            await sleep(1000);
            await sock.sendPresenceUpdate('composing', jid);
            await sleep(2500 + Math.floor(Math.random() * 2000));
            await sock.sendPresenceUpdate('paused', jid);
        } catch (e) {}

        const sentMsg2 = await sendTextWithRetry(jid, msg2, 3);

        // Step 3: Auto-Archive chat from Dada's main screen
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
            scheduleNext(10 * 60 * 1000);
            return;
        }

        const safeMax = Math.max(minDelay, maxDelay);
        const delayMinutes = Math.floor(Math.random() * (safeMax - minDelay + 1)) + minDelay;
        nextSendTime = Date.now() + (delayMinutes * 60 * 1000);
        statusMessage = `✅ Sent 2-part msg to ${currentStore.name}${archived ? ' (📥 Archived)' : ''}. Next in ${delayMinutes} min...`;
        console.log(`[${activeCategory.toUpperCase()}] Sent both msgs to ${currentStore.name} (${currentStore.phone}) | Archived: ${archived} | Next in ${delayMinutes}m`);

        if (isRunning) {
            scheduleNext(delayMinutes * 60 * 1000);
        }
    } catch (err) {
        console.log('Send Error:', err.message);
        if (currentStore && currentStore.status === 'Pending') {
            currentStore.status = 'Failed';
            saveData();
            statusMessage = `❌ Failed for ${currentStore.name}. Trying next in 1 min...`;
        }
        nextSendTime = Date.now() + 60000;
        if (isRunning) {
            scheduleNext(60 * 1000);
        }
    } finally {
        isProcessing = false;
    }
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Dashboard running on port ${PORT}`);
});

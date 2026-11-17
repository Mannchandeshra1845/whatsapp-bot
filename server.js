const express = require('express');
const {
    makeWASocket,
    useMultiFileAuthState,
    Browsers,
    DisconnectReason,
    makeCacheableSignalKeyStore
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');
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
const MY_NUMBER = "918401690936";
const logger = pino({ level: 'silent' });

let sock = null;
let isConnected = false;
let isRunning = false;
let hasRequestedCode = false;
let statusMessage = "⏳ Connecting to WhatsApp...";
let timerId = null;
let nextSendTime = null;

function getISTDate() {
    return new Date(new Date().getTime() + (5.5 * 60 * 60 * 1000)).toISOString().split('T')[0];
}

let lastResetDate = getISTDate();
let sentToday = 0;
let limitPerDay = 12;
let minDelay = 110;
let maxDelay = 130;
let activeCategory = 'girls';

let msgTemplates = {
    boys: `Hi {storeName}! 👋\n\nमैंने आपका Instagram page देखा, मेन्स collection बहुत ही शानदार है! मैं एक student web developer हूँ और मैंने आपके स्टोर के लिए एक special 3D Mobile website बनाई है। देखना चाहेंगे? "YES" रिप्लाई करें! ✨`,
    girls: `Hi {storeName}! 👋\n\nमैंने आपका Instagram page देखा, गर्ल्स एंड लेडीज collection बहुत ही शानदार है! मैं एक student web developer हूँ और मैंने आपके बुटीक/स्टोर के लिए एक special 3D Mobile website बनाई है। देखना चाहेंगे? "YES" रिप्लाई करें! ✨`,
    jewelry: `Hi {storeName}! 👋\n\nमैंने आपका Jewellery collection देखा, डिज़ाइन्स बहुत ही शानदार हैं! मैं एक student web developer हूँ और मैंने आपकी ज्वेलरी शॉप के लिए एक special 3D Mobile website बनाई है। देखना चाहेंगे? "YES" रिप्लाई करें! ✨`
};

let storesQueues = {
    boys: [],
    girls: [],
    jewelry: []
};

const categoryNames = {
    boys: "👔 Boys / Men's Stores",
    girls: "👗 Girls / Women's Stores",
    jewelry: "💍 Girls Jewelry Stores"
};

function checkDailyReset() {
    const today = getISTDate();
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
            if (raw.storesQueues) storesQueues = raw.storesQueues;
            if (raw.msgTemplates) msgTemplates = raw.msgTemplates;
            if (raw.limitPerDay) limitPerDay = raw.limitPerDay;
            if (raw.minDelay) minDelay = raw.minDelay;
            if (raw.maxDelay) maxDelay = raw.maxDelay;
            if (raw.activeCategory) activeCategory = raw.activeCategory;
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
            msgTemplates,
            limitPerDay,
            minDelay,
            maxDelay,
            activeCategory,
            sentToday,
            lastResetDate,
            isRunning
        }, null, 2));
    } catch (e) {}
}

loadSavedData();

// ================= ANTI-SLEEP & SOCKET HEARTBEAT ================= //
const RENDER_EXTERNAL_URL = process.env.RENDER_EXTERNAL_URL || "https://whatsapp-bot-6ig6.onrender.com";

// 1. Render ने 24/7 जागृत रखवा माटे दर 4 मिनिटे Self-Ping (2-3 hour delay होय तो पण Sleep नहीं थाय)
setInterval(() => {
    const isNewDay = checkDailyReset();
    if (isNewDay && isRunning && isConnected) {
        if (timerId) clearTimeout(timerId);
        processQueue();
    }
    https.get(`${RENDER_EXTERNAL_URL}/ping`, () => {}).on('error', () => {});
}, 4 * 60 * 1000);

// 2. WhatsApp Socket ने दर 2 मिनिटे Active रखवा माटे Heartbeat (Clock icon नहीं आवे)
setInterval(async () => {
    if (sock && isConnected) {
        try {
            await sock.sendPresenceUpdate('available');
        } catch (e) {}
    }
}, 2 * 60 * 1000);

app.get('/ping', (req, res) => res.status(200).send('OK'));
// ================================================================= //

async function connectToWhatsApp(shouldPair = false) {
    try {
        const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');
        
        sock = makeWASocket({
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, logger)
            },
            printQRInTerminal: false,
            logger: logger,
            browser: Browsers.macOS('Chrome'),
            connectTimeoutMs: 60000,
            keepAliveIntervalMs: 20000,
            emitOwnEvents: false,
            markOnlineOnConnect: true,
            syncFullHistory: false,
            generateHighQualityLinkPreview: false
        });

        sock.ev.on('connection.update', async (update) => {
            const { connection, lastDisconnect, qr } = update;

            if (qr && !sock.authState.creds.registered && shouldPair && !hasRequestedCode) {
                hasRequestedCode = true;
                setTimeout(async () => {
                    try {
                        const code = await sock.requestPairingCode(MY_NUMBER);
                        statusMessage = `📲 TARO PAIRING CODE: ${code} (WhatsApp ma Link karo)`;
                        console.log(`\n========================================`);
                        console.log(`🔥 TARO PAIRING CODE: ${code}`);
                        console.log(`========================================\n`);
                    } catch (e) {
                        hasRequestedCode = false;
                        statusMessage = "⚠️ Click 'Get New QR / Reconnect WhatsApp' to get Pairing Code.";
                    }
                }, 2000);
            }
            
            if (connection === 'open') {
                isConnected = true;
                hasRequestedCode = false;
                console.log('✅ WhatsApp Connected Successfully!');
                if (isRunning) {
                    statusMessage = `🚀 Auto-Pilot Active (${categoryNames[activeCategory]})`;
                    if (!timerId) processQueue();
                } else {
                    statusMessage = "✔️ WhatsApp Connected! Ready to send.";
                }
            } else if (connection === 'close') {
                isConnected = false;
                const statusCode = lastDisconnect?.error?.output?.statusCode;
                
                if (sock?.authState?.creds?.registered && statusCode !== DisconnectReason.loggedOut) {
                    setTimeout(() => connectToWhatsApp(false), 5000);
                } else {
                    isRunning = false;
                    saveData();
                    statusMessage = "📲 Not Connected. Click 'Get New QR / Reconnect WhatsApp' below.";
                }
            }
        });

        sock.ev.on('creds.update', saveCreds);
    } catch (err) {
        setTimeout(() => connectToWhatsApp(false), 5000);
    }
}

connectToWhatsApp(true);

app.get('/', (req, res) => {
    checkDailyReset();
    if (!storesQueues[activeCategory]) activeCategory = 'girls';
    const currentQueue = storesQueues[activeCategory] || [];
    const currentMsg = msgTemplates[activeCategory] || '';

    let timerText = "";
    if (isRunning && nextSendTime) {
        const diffMin = Math.max(1, Math.ceil((nextSendTime - Date.now()) / 60000));
        timerText = `<br><span style="color:#38bdf8;">⏱️ Auto-Pilot <b>ON</b> (Next message in ~${diffMin} min)</span>`;
    } else if (isRunning) {
        timerText = `<br><span style="color:#38bdf8;">🔄 Auto-Pilot <b>ON</b> (Will run automatically daily until Stopped)</span>`;
    }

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
            .status-line { font-size: 18px; font-weight: 500; margin: 15px 0; display: flex; align-items: center; gap: 8px; }
            .status-box { background-color: #1c2733; padding: 14px; border-radius: 8px; color: #cfd8dc; margin-bottom: 18px; font-size: 15px; line-height: 1.5; }
            .sent-counter { font-size: 20px; font-weight: bold; margin-bottom: 18px; }
            .btn { width: 100%; padding: 14px; border-radius: 8px; font-size: 16px; font-weight: bold; cursor: pointer; margin-bottom: 12px; border: none; display: flex; justify-content: center; align-items: center; gap: 8px; color: white; }
            .btn-start { background-color: #00a870; }
            .btn-stop { background-color: #ef4444; }
            .btn-reset { background-color: #1c2733; border: 1px solid #37475a; color: #e2e8f0; font-weight: 500; }
            .btn-reconnect { background-color: #1c2733; border: 1px solid #d97706; color: #fbbf24; font-weight: 500; }
            .btn-add { background-color: #00a870; border: 1px solid #00a870; color: #ffffff; margin-top: 10px; }
            .btn-remove { background-color: #131b23; border: 1px solid #ef4444; color: #ef4444; font-weight: 500; padding: 10px; margin-bottom: 15px; }
            
            .cat-row { display: flex; justify-content: space-between; align-items: center; background-color: #1c2733; padding: 12px 15px; border-radius: 8px; margin-bottom: 10px; border: 1px solid #2e3d4f; }
            .cat-row.active { border: 2px solid #00a870; background-color: #142e26; }
            .cat-info { font-size: 16px; font-weight: 600; }
            .cat-sub { font-size: 13px; color: #94a3b8; margin-top: 3px; }
            .btn-switch { background-color: #3b82f6; color: white; border: none; padding: 8px 14px; border-radius: 6px; font-weight: bold; cursor: pointer; }
            .badge-active { background-color: #00a870; color: white; padding: 6px 12px; border-radius: 6px; font-size: 13px; font-weight: bold; }

            label { display: block; margin-bottom: 8px; font-size: 16px; color: #e2e8f0; }
            input[type="number"], textarea { width: 100%; background-color: #1c2733; border: 1px solid #2e3d4f; color: #ffffff; padding: 12px; border-radius: 8px; font-size: 15px; box-sizing: border-box; margin-bottom: 16px; font-family: inherit; }
            textarea { font-family: monospace; line-height: 1.4; }
            .queue-item { padding: 14px 0; border-bottom: 1px solid #1e293b; font-size: 17px; line-height: 1.4; }
            form { margin: 0; }
        </style>
    </head>
    <body>

        <!-- Card 1: Status & Controls -->
        <div class="card">
            <h2>🤖 Mann's Auto-Dispatcher</h2>
            <div class="status-line">
                <span>${isConnected ? '🟢 Connected' : '🔴 Disconnected'}</span>
            </div>
            <div class="status-box">
                <b style="color: #fbbf24; font-size: 16px;">${statusMessage}</b>
                ${timerText}<br>
                <small style="color: #00a870;">Category: <b>${categoryNames[activeCategory]}</b> | 🛡️ 24/7 Anti-Sleep: <b>ON</b></small>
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
                <button type="submit" class="btn btn-reconnect">📲 Get New QR / Reconnect WhatsApp</button>
            </form>
        </div>

        <!-- Card 2: Category Switcher -->
        <div class="card">
            <h2>📂 Select Category (Switch)</h2>
            
            <div class="cat-row ${activeCategory === 'boys' ? 'active' : ''}">
                <div>
                    <div class="cat-info">👔 Boys / Men's Stores</div>
                    <div class="cat-sub">Total: ${storesQueues.boys.length} | Pending: ${storesQueues.boys.filter(s => s.status === 'Pending').length}</div>
                </div>
                ${activeCategory === 'boys' 
                    ? `<span class="badge-active">✅ ACTIVE</span>` 
                    : `<form action="/switch" method="POST"><input type="hidden" name="category" value="boys"><button type="submit" class="btn-switch">Switch to This</button></form>`}
            </div>

            <div class="cat-row ${activeCategory === 'girls' ? 'active' : ''}">
                <div>
                    <div class="cat-info">👗 Girls / Women's Stores</div>
                    <div class="cat-sub">Total: ${storesQueues.girls.length} | Pending: ${storesQueues.girls.filter(s => s.status === 'Pending').length}</div>
                </div>
                ${activeCategory === 'girls' 
                    ? `<span class="badge-active">✅ ACTIVE</span>` 
                    : `<form action="/switch" method="POST"><input type="hidden" name="category" value="girls"><button type="submit" class="btn-switch">Switch to This</button></form>`}
            </div>

            <div class="cat-row ${activeCategory === 'jewelry' ? 'active' : ''}">
                <div>
                    <div class="cat-info">💍 Girls Jewelry Stores</div>
                    <div class="cat-sub">Total: ${storesQueues.jewelry.length} | Pending: ${storesQueues.jewelry.filter(s => s.status === 'Pending').length}</div>
                </div>
                ${activeCategory === 'jewelry' 
                    ? `<span class="badge-active">✅ ACTIVE</span>` 
                    : `<form action="/switch" method="POST"><input type="hidden" name="category" value="jewelry"><button type="submit" class="btn-switch">Switch to This</button></form>`}
            </div>
        </div>

        <!-- Card 3: Settings -->
        <div class="card">
            <h2>⚙️ Settings (${categoryNames[activeCategory]})</h2>
            <form action="/save" method="POST">
                <label>Limit/Day:</label>
                <input type="number" name="limitPerDay" value="${limitPerDay}" required>

                <label>Min Delay (m):</label>
                <input type="number" name="minDelay" value="${minDelay}" required>

                <label>Max Delay (m):</label>
                <input type="number" name="maxDelay" value="${maxDelay}" required>

                <label>Msg (for ${categoryNames[activeCategory]}):</label>
                <textarea name="msgTemplate" rows="5" required>${currentMsg}</textarea>

                <button type="submit" class="btn btn-start">💾 Save Settings</button>
            </form>
        </div>

        <!-- Card 4: Add Stores -->
        <div class="card">
            <h2>➕ Add Stores (${categoryNames[activeCategory]})</h2>
            <form action="/add" method="POST">
                <textarea name="stores" rows="5" placeholder="Helly Fashion Surat, 919925891081&#10;Shree Boutique Rajkot, 919737011811"></textarea>
                <button type="submit" class="btn btn-add">📥 Add Stores</button>
            </form>
        </div>

        <!-- Card 5: Stores Queue -->
        <div class="card">
            <h2>📋 Stores Queue (${currentQueue.length})</h2>
            <form action="/remove-sent" method="POST">
                <button type="submit" class="btn btn-remove">🗑️ Remove Already 'Sent' Stores</button>
            </form>
            <div>
                ${currentQueue.length === 0 ? '<p style="color:#64748b;">Queue is empty. Paste stores above and click Add Stores!</p>' : ''}
                ${currentQueue.map((s, i) => `<div class="queue-item">${i + 1}. ${s.name} (${s.phone}) - <b style="color:${s.status === 'Sent' ? '#00a870' : (s.status === 'Failed' || s.status === 'Not on WhatsApp' ? '#ef4444' : '#fbbf24')}">${s.status}</b></div>`).join('')}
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

app.post('/start', async (req, res) => {
    checkDailyReset();
    if (!isConnected) {
        statusMessage = "❌ Cannot start: WhatsApp not connected! Click 'Get New QR / Reconnect' first.";
        return res.redirect('/');
    }
    const pendingCount = (storesQueues[activeCategory] || []).filter(s => s.status === 'Pending').length;
    if (pendingCount === 0) {
        statusMessage = `⚠️ No pending stores in ${categoryNames[activeCategory]}! Add stores first.`;
        return res.redirect('/');
    }

    if (timerId) clearTimeout(timerId);
    timerId = null;
    isRunning = true;
    saveData();
    await processQueue();
    res.redirect('/');
});

app.post('/stop', (req, res) => {
    isRunning = false;
    nextSendTime = null;
    if (timerId) clearTimeout(timerId);
    timerId = null;
    statusMessage = "🛑 Dispatcher Stopped by User.";
    saveData();
    res.redirect('/');
});

app.post('/reset', (req, res) => {
    sentToday = 0;
    lastResetDate = getISTDate();
    statusMessage = "🔄 Today's counter reset to 0!";
    saveData();
    if (isRunning && isConnected) {
        if (timerId) clearTimeout(timerId);
        processQueue();
    }
    res.redirect('/');
});

app.post('/reconnect', async (req, res) => {
    try {
        if (timerId) clearTimeout(timerId);
        timerId = null;
        isRunning = false;
        nextSendTime = null;
        isConnected = false;
        hasRequestedCode = false;
        saveData();
        try { if (sock) sock.end(); } catch (e) {}
        if (fs.existsSync('auth_info_baileys')) {
            fs.rmSync('auth_info_baileys', { recursive: true, force: true });
        }
        statusMessage = "⏳ Generating fresh Pairing Code... Wait 5 seconds & Refresh Page!";
        connectToWhatsApp(true);
    } catch (e) {}
    res.redirect('/');
});

app.post('/save', (req, res) => {
    limitPerDay = parseInt(req.body.limitPerDay) || 12;
    minDelay = parseInt(req.body.minDelay) || 110;
    maxDelay = parseInt(req.body.maxDelay) || 130;
    if (req.body.msgTemplate) {
        msgTemplates[activeCategory] = req.body.msgTemplate;
    }
    if (!isRunning) {
        statusMessage = `💾 Settings Saved for ${categoryNames[activeCategory]}!`;
    }
    saveData();
    res.redirect('/');
});

app.post('/add', (req, res) => {
    const rawInput = req.body.stores || '';
    const lines = rawInput.split(/\r?\n/);
    let addedCount = 0;

    if (!storesQueues[activeCategory]) {
        storesQueues[activeCategory] = [];
    }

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

            if (namePart.includes(',')) {
                namePart = namePart.split(',')[0].trim();
            }

            if (!namePart) namePart = "Store";

            const exists = storesQueues[activeCategory].some(s => s.phone === cleanPhone);
            if (!exists) {
                storesQueues[activeCategory].push({
                    name: namePart,
                    phone: cleanPhone,
                    status: 'Pending'
                });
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function processQueue() {
    checkDailyReset();
    if (!isRunning || !isConnected) return;

    // 24/7 Auto-Pilot: Daily limit puri thay to STOP nahi thay, midnight reset ni raah jose!
    if (sentToday >= limitPerDay) {
        nextSendTime = null;
        statusMessage = `🎯 Daily limit (${sentToday}/${limitPerDay}) done! Auto-resuming at 12:00 AM IST...`;
        saveData();
        timerId = setTimeout(processQueue, 15 * 60 * 1000); // Dar 15 min e midnight check karse
        return;
    }

    const currentQueue = storesQueues[activeCategory] || [];
    const pendingStore = currentQueue.find(s => s.status === 'Pending');
    
    if (!pendingStore) {
        isRunning = false;
        nextSendTime = null;
        statusMessage = `✅ All pending stores in ${categoryNames[activeCategory]} completed!`;
        saveData();
        return;
    }

    try {
        const [waCheck] = await sock.onWhatsApp(pendingStore.phone);
        if (!waCheck || !waCheck.exists) {
            pendingStore.status = 'Not on WhatsApp';
            saveData();
            statusMessage = `⚠️ ${pendingStore.name} is not on WhatsApp. Skipping to next in 5 sec...`;
            if (isRunning) timerId = setTimeout(processQueue, 5000);
            return;
        }

        const jid = waCheck.jid;

        try {
            await sock.presenceSubscribe(jid);
            await sleep(800);
            await sock.sendPresenceUpdate('composing', jid);
            await sleep(1500);
            await sock.sendPresenceUpdate('paused', jid);
        } catch (e) {}

        const personalizedMsg = msgTemplates[activeCategory].replace(/{storeName}/g, pendingStore.name);
        await sock.sendMessage(jid, { text: personalizedMsg });

        pendingStore.status = 'Sent';
        sentToday++;
        saveData();
        
        if (sentToday >= limitPerDay) {
            nextSendTime = null;
            statusMessage = `✅ Sent to ${pendingStore.name}. 🎯 Daily limit (${sentToday}/${limitPerDay}) done! Auto-resuming at 12:00 AM IST...`;
            timerId = setTimeout(processQueue, 15 * 60 * 1000);
            return;
        }

        const delayMinutes = Math.floor(Math.random() * (maxDelay - minDelay + 1)) + minDelay;
        nextSendTime = Date.now() + (delayMinutes * 60 * 1000);
        statusMessage = `✅ Sent to ${pendingStore.name}. Next message in ${delayMinutes} min...`;
        console.log(`[${activeCategory.toUpperCase()}] Sent to ${pendingStore.name} (${pendingStore.phone}). Next in ${delayMinutes}m`);

        if (isRunning) {
            timerId = setTimeout(processQueue, delayMinutes * 60 * 1000);
        }
    } catch (err) {
        pendingStore.status = 'Failed';
        saveData();
        nextSendTime = Date.now() + 60000;
        statusMessage = `❌ Failed to send to ${pendingStore.name}. Trying next in 1 min...`;
        if (isRunning) {
            timerId = setTimeout(processQueue, 60 * 1000);
        }
    }
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Dashboard running on port ${PORT}`);
});

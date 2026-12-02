const express = require('express');
const {
    makeWASocket,
    useMultiFileAuthState,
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
let hasRequestedCode = false;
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
let limitPerDay = 5;
let minDelay = 45;
let maxDelay = 70;
let startTime = "10:30";
let endTime = "20:00";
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
            if (raw.activeCategory && storesQueues[raw.activeCategory]) activeCategory = raw.activeCategory;
            if (typeof raw.sentToday === 'number') sentToday = raw.sentToday;
            if (raw.lastResetDate) lastResetDate

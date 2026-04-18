require("dotenv").config({ override: true });
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { TelegramClient } = require("telegram");
const { StringSession } = require("telegram/sessions");
const { Logger } = require("telegram/extensions");
const { OpenAI } = require("openai");
const fs = require("fs");
const path = require("path");

// --- EXPRESS & SOCKET.IO SETUP ---
const app = express();
const server = http.createServer(app);
const io = new Server(server);
global.io = io; // Make accessible for console override

app.use(express.static(path.join(__dirname, 'public')));

// --- LOGGER OVERRIDES (Send to Web UI) ---
Logger.setLevel("none");

const originalConsoleLog = Object.assign({}, console).log || console.log;
console.log = function (...args) {
    const msg = args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' ');
    // Muted: originalConsoleLog.apply(console, args);
    if (global.io) {
        let type = 'info';
        if (msg.includes('🚀') || msg.includes('✅')) type = 'success';
        else if (msg.includes('⚠️')) type = 'warn';
        global.io.emit('log', { message: msg, type });
    }
};

const originalConsoleError = Object.assign({}, console).error || console.error;
console.error = function (...args) {
    const msg = args.map(a => (a instanceof Error ? a.stack || a.message : String(a))).join(' ');
    if (msg.includes('TIMEOUT') || msg.includes('updates.js') || msg.includes('_updateLoop')) return;
    
    // Muted: originalConsoleError.apply(console, args);
    if (global.io) {
        global.io.emit('log', { message: msg, type: 'error' });
    }
};

process.on('uncaughtException', () => {});
process.on('unhandledRejection', () => {});


// --- CONFIGURATION ---
const CONFIG = {
    apiId: parseInt(process.env.API_ID) || 0,
    apiHash: process.env.API_HASH || "",
    targetBots: (process.env.BOT_USERNAMES || process.env.BOT_USERNAME || "@target_bot_username").split(",").map(b => b.trim()),
    referralText: process.env.REFERRAL_TEXT || "",
    delayMin: parseInt(process.env.DELAY_MIN) || 60,
    delayMax: parseInt(process.env.DELAY_MAX) || 60,
    openaiKey: process.env.OPENAI_API_KEY || "",
    openaiModel: process.env.OPENAI_MODEL || "gpt-4o-mini",
};
const ACCOUNTS_FILE = path.join(__dirname, "accounts.json");
const openai = new OpenAI({ apiKey: CONFIG.openaiKey });


// --- AI ENGINE ---
let aiWordsCache = [];
let lastWord = "";

async function fetchAIWords() {
    try {
        console.log(`🧠 Meminta OpenAI (${CONFIG.openaiModel}) mencarikan ide baru...`);
        const response = await openai.chat.completions.create({
            model: CONFIG.openaiModel,
            messages: [
                {
                    role: "system",
                    content: "Kamu adalah generator frasa. Berikan 30 frasa bervariasi dalam Bahasa Indonesia yang MASING-MASING TEPAT TERDIRI DARI 2 KATA (contoh: 'sepeda motor', 'pot bunga', 'meja kayu', dll). Format: HANYA daftar frasa dipisah koma. JANGAN ada teks lain penjelasan apa pun."
                },
                { role: "user", content: "Berikan 30 frasa (tepat 2 kata) acak unik." }
            ],
            temperature: 1.0,
        });

        const text = response.choices[0].message.content;
        const words = text.split(",").map(w => w.trim()).filter(w => w.length > 0);
        console.log(`✅ Berhasil mendapatkan ${words.length} kata baru.`);
        return words;
    } catch (error) {
        console.error("❌ Gagal OpenAI:", error.message);
        return ["api", "motor", "mobil", "jeruk", "laptop"];
    }
}

async function getWord() {
    if (aiWordsCache.length === 0) {
        aiWordsCache = await fetchAIWords();
    }
    let selectedWord = aiWordsCache.shift();
    if (selectedWord === lastWord && aiWordsCache.length > 0) {
        aiWordsCache.push(selectedWord);
        selectedWord = aiWordsCache.shift();
    }
    lastWord = selectedWord;
    return selectedWord;
}


// --- ACCOUNT MANAGEMENT ---
function loadAccounts() {
    if (fs.existsSync(ACCOUNTS_FILE)) {
        return JSON.parse(fs.readFileSync(ACCOUNTS_FILE, "utf-8"));
    }
    return [];
}

function saveAccounts(accounts) {
    fs.writeFileSync(ACCOUNTS_FILE, JSON.stringify(accounts, null, 2));
}


// --- BOT RUNNERS ---
const clientCache = {};
let isBotRunning = false;
let currentClientOTP = null;

async function getClient(account) {
    if (clientCache[account.phone]) {
        try {
            await clientCache[account.phone].getMe();
            return clientCache[account.phone];
        } catch (e) {
            console.log(`[${account.name}] 🔄 Koneksi terputus, reconnect...`);
            delete clientCache[account.phone];
        }
    }

    const client = new TelegramClient(new StringSession(account.session), CONFIG.apiId, CONFIG.apiHash, {
        connectionRetries: 5,
        timeout: 30000,
    });
    client.setLogLevel("none"); // Suppress noisy GramJS connection logs on version 2.26+
    
    try {
        await client.connect();
        clientCache[account.phone] = client;
        return client;
    } catch (err) {
        console.error(`[${account.name}] Gagal konek:`, err.message);
        return null;
    }
}

async function runSequentialQueue() {
    if (isBotRunning) return;
    const accounts = loadAccounts();
    if (accounts.length === 0) {
        console.log("⚠️ Tidak ada akun terdaftar.");
        return;
    }
    
    isBotRunning = true;
    io.emit('status_change', 'running');
    console.log(`\n🚀 Memulai Loop Chat untuk ${accounts.length} akun...`);
    
    while (isBotRunning) {
        for (let b = 0; b < CONFIG.targetBots.length; b++) {
            const targetBot = CONFIG.targetBots[b];
            console.log(`\n🤖 BERALIH KE BOT TARGET: ${targetBot} (${b + 1}/${CONFIG.targetBots.length})`);
            
            for (let i = 0; i < accounts.length; i++) {
                if (!isBotRunning) break; 
                
                const acc = accounts[i];
                try {
                    const client = await getClient(acc);
                    if (!client) {
                        console.log(`[${acc.name}] Skip karena masalah koneksi.`);
                        continue;
                    }

                    const word = await getWord();
                    const delay = Math.floor(Math.random() * (CONFIG.delayMax - CONFIG.delayMin + 1) + CONFIG.delayMin);

                    console.log(`[Antrean CHAT ${i + 1}/${accounts.length}] [${acc.name}] Mengirim ke ${targetBot}...`);
                    
                    try {
                        await client.sendMessage(targetBot, { message: word });
                        console.log(`  └─> ✅ Terkirim ("${word}")`);
                    } catch (e) {
                        console.log(`  └─> ❌ Gagal: ${e.message}`);
                    }
                    
                    if (!isBotRunning) break;
                    
                    console.log(`✅ Jeda ${delay} detik sebelum ganti akun...`);
                    await new Promise(resolve => setTimeout(resolve, delay * 1000));

                } catch (error) {
                    console.error(`❌ [${acc.name}] Error saat eksekusi:`, error.message);
                    if (error.message.includes("TIMEOUT") || error.message.includes("connection")) {
                        delete clientCache[acc.phone];
                    }
                    await new Promise(resolve => setTimeout(resolve, 5000));
                }
            }
        }
    }
    io.emit('status_change', 'idle');
}

async function runReferralQueue() {
    if (isBotRunning) return;
    const accounts = loadAccounts();
    if (accounts.length === 0) {
        console.log("⚠️ Tidak ada akun terdaftar.");
        return;
    }

    isBotRunning = true;
    io.emit('status_change', 'running');
    console.log(`\n🚀 Memulai pengiriman Start (Referral) untuk ${accounts.length} akun...`);
    
    const referralMsg = CONFIG.referralText || "/start";

    for (let b = 0; b < CONFIG.targetBots.length; b++) {
        const targetBot = CONFIG.targetBots[b];
        console.log(`\n🤖 BERALIH KE BOT TARGET: ${targetBot} (${b + 1}/${CONFIG.targetBots.length})`);
        
        for (let i = 0; i < accounts.length; i++) {
            const acc = accounts[i];
            try {
                const client = await getClient(acc);
                if (!client) {
                    console.log(`[${acc.name}] Skip karena masalah koneksi.`);
                    continue;
                }

                console.log(`[Antrean START ${i + 1}/${accounts.length}] [${acc.name}] Mengirim ke ${targetBot}...`);
                
                try {
                    await client.sendMessage(targetBot, { message: referralMsg });
                    console.log(`  └─> ✅ Terkirim ("${referralMsg}")`);
                } catch (e) {
                    console.log(`  └─> ❌ Gagal: ${e.message}`);
                }
                
                console.log(`✅ Jeda 3 detik untuk akun berikutnya...`);
                await new Promise(resolve => setTimeout(resolve, 3000));
            } catch (error) {
                console.error(`❌ [${acc.name}] Error saat Start:`, error.message);
                await new Promise(resolve => setTimeout(resolve, 3000));
            }
        }
    }
    
    console.log(`\n✅ Pengiriman Start selesai untuk merata ke semua akun!\n`);
    isBotRunning = false;
    io.emit('status_change', 'idle');
}


// --- WEB SOCKET COMMUNICATION ---

// Web helper for custom prompts
function askWebUser(socket, options) {
    return new Promise((resolve) => {
        socket.emit('prompt_input', options);
        
        const onInput = (data) => {
            if (data.phase === options.phase) {
                resolve(data.value);
                cleanup();
            }
        };
        const onCancel = () => {
            resolve(null);
            cleanup();
        }
        
        const cleanup = () => {
            socket.removeListener('submit_input', onInput);
            socket.removeListener('cancel_add_account', onCancel);
        };
        
        socket.on('submit_input', onInput);
        socket.on('cancel_add_account', onCancel);
    });
}

io.on('connection', (socket) => {
    socket.emit('stats_update', { accountsCount: loadAccounts().length });
    socket.emit('status_change', isBotRunning ? 'running' : 'idle');

    socket.on('start_loop', () => {
        runSequentialQueue();
    });

    socket.on('start_referral', () => {
        runReferralQueue();
    });

    socket.on('init_add_account', async () => {
        if (isBotRunning || currentClientOTP) return;
        
        console.log("--- Memulai Proses Login via Web ---");
        
        const phone = await askWebUser(socket, {
            phase: 'phone',
            title: 'Nomor Telegram',
            desc: 'Masukkan nomor HP lengkap dengan kode negara (+62..)',
            placeholder: '+628xxx'
        });
        if (!phone) return socket.emit('close_prompt');

        const client = new TelegramClient(new StringSession(""), CONFIG.apiId, CONFIG.apiHash, { connectionRetries: 5 });
        client.setLogLevel("none");
        currentClientOTP = client; // prevent multiple logins at once

        try {
            await client.start({
                phoneNumber: async () => phone,
                password: async () => {
                    const pwd = await askWebUser(socket, {
                        phase: 'password',
                        title: 'Autentikasi 2 Langkah (2FA)',
                        desc: 'Masukkan password Telegram Anda (kosongi dan klik Lanjut jika tidak ada)',
                        placeholder: 'Password',
                        isPassword: true
                    });
                    if (pwd === null) throw new Error("Canceled");
                    return pwd;
                },
                phoneCode: async () => {
                    const code = await askWebUser(socket, {
                        phase: 'code',
                        title: 'Kode OTP',
                        desc: 'Masukkan kode OTP 5 digit dari Telegram',
                        placeholder: '12345'
                    });
                    if (code === null) throw new Error("Canceled");
                    return code;
                },
                onError: (err) => console.log("Login Error:", err.message),
            });

            socket.emit('close_prompt');
            const sessionString = client.session.save();
            const me = await client.getMe();
            
            const accounts = loadAccounts();
            accounts.push({ phone, name: me.firstName || phone, session: sessionString });
            saveAccounts(accounts);
            
            console.log(`✅ Berhasil login sebagai: ${me.firstName}`);
            socket.emit('stats_update', { accountsCount: accounts.length });
            
        } catch (err) {
            socket.emit('close_prompt');
            console.error("Gagal Login:", err.message !== "Canceled" ? err.message : "Dibatalkan user.");
        } finally {
            if (client) await client.disconnect();
            currentClientOTP = null;
        }
    });
});

const PORT = 3000;
server.listen(PORT, () => {
    originalConsoleLog(`\n==========================================`);
    originalConsoleLog(`✨ WEB DASHBOARD BERHASIL DIAKTIFKAN ✨`);
    originalConsoleLog(`➔ Buka di browser: http://localhost:${PORT}`);
    originalConsoleLog(`==========================================\n`);
});

const socket = io();

// UI Elements
const terminal = document.getElementById('terminal');
const totalAccountsEl = document.getElementById('totalAccounts');
const botStatusEl = document.getElementById('botStatus');

const btnLoop = document.getElementById('btnLoop');
const btnStartBot = document.getElementById('btnStartBot');
const btnAddAccount = document.getElementById('btnAddAccount');
const btnClearLog = document.getElementById('btnClearLog');

const modalOverlay = document.getElementById('modalOverlay');
const modalTitle = document.getElementById('modalTitle');
const modalDesc = document.getElementById('modalDesc');
const modalInput = document.getElementById('modalInput');
const btnModalCancel = document.getElementById('btnModalCancel');
const btnModalSubmit = document.getElementById('btnModalSubmit');

// Utility to append log to terminal
function appendLog(message, type = '') {
    const time = new Date().toLocaleTimeString();
    const div = document.createElement('div');
    div.className = `log-line ${type}`;
    div.innerHTML = `<span class="time">[${time}]</span> ${message}`;
    terminal.appendChild(div);
    // Auto-scroll
    terminal.scrollTop = terminal.scrollHeight;
}

// Socket Events
socket.on('connect', () => {
    appendLog('Terhubung ke Server AutoChat.', 'system');
});

socket.on('stats_update', (data) => {
    totalAccountsEl.innerText = data.accountsCount;
});

socket.on('log', (data) => {
    appendLog(data.message, data.type);
});

socket.on('status_change', (status) => {
    botStatusEl.innerText = status === 'idle' ? 'Idle' : 'Running';
    botStatusEl.className = `stat-value status-${status}`;
    
    const isRunning = status === 'running';
    btnLoop.disabled = isRunning;
    btnStartBot.disabled = isRunning;
    btnAddAccount.disabled = isRunning;
});

// Clear Log
btnClearLog.addEventListener('click', () => {
    terminal.innerHTML = '';
});

// Control Buttons
btnLoop.addEventListener('click', () => {
    socket.emit('start_loop');
});

btnStartBot.addEventListener('click', () => {
    socket.emit('start_referral');
});

// OTP Dialog State Machine
let currentOtpPhase = 'phone'; // phone, password, code

btnAddAccount.addEventListener('click', () => {
    socket.emit('init_add_account');
});

socket.on('prompt_input', (data) => {
    // Shows the modal asking for input
    modalTitle.innerText = data.title;
    modalDesc.innerText = data.desc;
    modalInput.placeholder = data.placeholder;
    modalInput.type = data.isPassword ? 'password' : 'text';
    modalInput.value = '';
    
    currentOtpPhase = data.phase;
    modalOverlay.classList.add('active');
    setTimeout(() => modalInput.focus(), 100);
});

socket.on('close_prompt', () => {
    modalOverlay.classList.remove('active');
});

// Modal Actions
btnModalCancel.addEventListener('click', () => {
    socket.emit('cancel_add_account');
    modalOverlay.classList.remove('active');
    appendLog('Dibatalkan oleh user.', 'warn');
});

btnModalSubmit.addEventListener('click', () => {
    const val = modalInput.value.trim();
    if (!val && currentOtpPhase !== 'password') return; // password can be empty if no 2fa
    
    socket.emit('submit_input', { phase: currentOtpPhase, value: val });
    
    // Provide visual feedback
    modalDesc.innerText = "Memproses...";
    modalInput.disabled = true;
    btnModalSubmit.disabled = true;
});

// Reset modal state when closed or re-prompted
socket.on('prompt_input', () => {
    modalInput.disabled = false;
    btnModalSubmit.disabled = false;
});

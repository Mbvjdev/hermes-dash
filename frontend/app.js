/**
 * HermesDash — Frontend App
 * Voice-first chat with Cille + live dashboard
 */

// ─── State ──────────────────────────────────

let ws = null;
let isRecording = false;
let recognition = null;
let speechSupported = false;

// ─── DOM Elements ────────────────────────────

const chatMessages = document.getElementById('chatMessages');
const messageInput = document.getElementById('messageInput');
const btnSend = document.getElementById('btnSend');
const btnVoice = document.getElementById('btnVoice');
const voiceBar = document.getElementById('voiceBar');
const voiceText = document.getElementById('voiceText');
const agentStatus = document.getElementById('agentStatus');
const btnClearChat = document.getElementById('btnClearChat');

// ─── WebSocket ───────────────────────────────

function connect() {
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${location.host}/ws`;

    ws = new WebSocket(wsUrl);

    ws.onopen = () => {
        console.log('WebSocket connected');
        agentStatus.textContent = 'online ✌️';
        agentStatus.className = 'agent-status online';
        addSystemMessage('Forbundet til Cille');
    };

    ws.onmessage = (event) => {
        const data = JSON.parse(event.data);
        handleMessage(data);
    };

    ws.onclose = () => {
        agentStatus.textContent = 'genforbinder...';
        agentStatus.className = 'agent-status';
        setTimeout(connect, 2000);
    };

    ws.onerror = (err) => {
        console.error('WebSocket error:', err);
    };
}

function handleMessage(data) {
    switch (data.type) {
        case 'system':
            addSystemMessage(data.text);
            break;

        case 'typing':
            showTyping(data.text);
            break;

        case 'response':
            hideTyping();
            addAgentMessage(data.text);
            // Auto-speak handled by backend
            break;

        case 'pong':
            break;

        default:
            console.log('Unknown message type:', data.type);
    }
}

// ─── Messages ────────────────────────────────

function addMessage(role, text, voiceInput = false) {
    const div = document.createElement('div');
    div.className = `message ${role}`;

    const content = document.createElement('div');
    content.innerHTML = formatMessage(text);

    const time = document.createElement('div');
    time.className = 'time';
    const now = new Date();
    time.textContent = now.toLocaleTimeString('da-DK', { hour: '2-digit', minute: '2-digit' });

    if (voiceInput && role === 'user') {
        const badge = document.createElement('span');
        badge.className = 'voice-badge';
        badge.textContent = '🎤';
        content.appendChild(badge);
    }

    div.appendChild(content);
    div.appendChild(time);
    chatMessages.appendChild(div);
    scrollToBottom();
}

function addAgentMessage(text) {
    addMessage('agent', text);
}

function addUserMessage(text, voiceInput = false) {
    addMessage('user', text, voiceInput);
}

function addSystemMessage(text) {
    const div = document.createElement('div');
    div.className = 'message system';
    div.textContent = text;
    chatMessages.appendChild(div);
    scrollToBottom();
}

function showTyping(text) {
    hideTyping();
    const div = document.createElement('div');
    div.className = 'typing-indicator';
    div.id = 'typingIndicator';
    div.textContent = text;
    chatMessages.appendChild(div);
    scrollToBottom();
}

function hideTyping() {
    const el = document.getElementById('typingIndicator');
    if (el) el.remove();
}

function formatMessage(text) {
    // Basic markdown-like formatting
    let formatted = text
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/\*(.+?)\*/g, '<em>$1</em>')
        .replace(/`(.+?)`/g, '<code>$1</code>')
        .replace(/\n/g, '<br>');

    // Clickable links
    formatted = formatted.replace(
        /(https?:\/\/[^\s<]+)/g,
        '<a href="$1" target="_blank" style="color:#60a5fa">$1</a>'
    );

    return formatted;
}

function scrollToBottom() {
    chatMessages.scrollTop = chatMessages.scrollHeight;
}

// ─── Send Message ─────────────────────────────

function sendMessage(text, voiceInput = false) {
    if (!text.trim()) return;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
        addSystemMessage('Ikke forbundet — prøver igen...');
        connect();
        return;
    }

    addUserMessage(text, voiceInput);
    ws.send(JSON.stringify({
        type: 'message',
        text: text,
        voice: voiceInput,
    }));
    messageInput.value = '';
}

function sendQuick(text) {
    sendMessage(text, false);
}

// ─── Voice Input (Web Speech API) ─────────────

function initSpeech() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
        btnVoice.style.display = 'none';
        console.log('Speech recognition not supported');
        return;
    }

    speechSupported = true;
    recognition = new SpeechRecognition();
    recognition.lang = 'da-DK';
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
        let transcript = '';
        for (let i = 0; i < event.results.length; i++) {
            transcript += event.results[i][0].transcript;
        }

        voiceText.textContent = transcript || 'Lytter...';

        if (event.results[0]?.isFinal) {
            const finalText = transcript.trim();
            if (finalText) {
                sendMessage(finalText, true);
            }
            stopRecording();
        }
    };

    recognition.onerror = (event) => {
        console.error('Speech error:', event.error);
        stopRecording();
        if (event.error === 'not-allowed') {
            addSystemMessage('Mikrofon-adgang nægtet. Tjek browser-indstillinger.');
        }
    };

    recognition.onend = () => {
        stopRecording();
    };
}

function startRecording() {
    if (!speechSupported || isRecording) return;

    // Request audio playback permission first (needed for TTS)
    // This also triggers microphone permission
    isRecording = true;
    btnVoice.classList.add('recording');
    voiceBar.classList.add('active');
    voiceText.textContent = 'Lytter...';

    try {
        recognition.start();
    } catch (e) {
        // Already started
    }
}

function stopRecording() {
    isRecording = false;
    btnVoice.classList.remove('recording');
    voiceBar.classList.remove('active');

    try {
        recognition.stop();
    } catch (e) {
        // Already stopped
    }
}

// ─── Dashboard Refresh ────────────────────────

async function refreshDashboard() {
    try {
        const resp = await fetch('/api/dashboard');
        const data = await resp.json();
        updateDashboard(data);
    } catch (e) {
        console.error('Dashboard fetch error:', e);
    }
}

function updateDashboard(data) {
    // CPU
    document.getElementById('cpuValue').textContent = `${Math.round(data.cpu_percent)}%`;
    document.getElementById('cpuBar').style.width = `${data.cpu_percent}%`;
    setBarColor('cpuBar', data.cpu_percent);

    // RAM
    document.getElementById('ramValue').textContent = `${Math.round(data.memory_percent)}%`;
    document.getElementById('ramBar').style.width = `${data.memory_percent}%`;
    setBarColor('ramBar', data.memory_percent);

    // Disk
    document.getElementById('diskValue').textContent = `${Math.round(data.disk_percent)}%`;
    document.getElementById('diskBar').style.width = `${data.disk_percent}%`;
    setBarColor('diskBar', data.disk_percent);

    // Projects
    const projectList = document.getElementById('projectList');
    if (data.active_projects?.length) {
        projectList.innerHTML = data.active_projects
            .map(p => `<div class="item">📁 ${escapeHtml(p)}</div>`)
            .join('');
    } else {
        projectList.innerHTML = '<div class="item" style="opacity:0.5">Ingen aktive</div>';
    }

    // Calendar
    const calList = document.getElementById('calendarList');
    if (data.today_events?.length) {
        calList.innerHTML = data.today_events
            .map(e => `<div class="item">📅 ${escapeHtml(e)}</div>`)
            .join('');
    } else {
        calList.innerHTML = '<div class="item" style="opacity:0.5">Ingen begivenheder</div>';
    }
}

function setBarColor(id, value) {
    const bar = document.getElementById(id);
    if (value > 90) bar.style.background = 'var(--red)';
    else if (value > 70) bar.style.background = 'var(--yellow)';
    else bar.style.background = 'var(--accent)';
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

// ─── Event Listeners ─────────────────────────

btnSend.addEventListener('click', () => {
    sendMessage(messageInput.value, false);
});

messageInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage(messageInput.value, false);
    }
});

// Voice button: press and hold to talk, release to send
btnVoice.addEventListener('mousedown', (e) => {
    e.preventDefault();
    startRecording();
});

btnVoice.addEventListener('mouseup', (e) => {
    e.preventDefault();
    // recognition.onresult handles the send on final result
    setTimeout(() => {
        if (isRecording) stopRecording();
    }, 1000);
});

btnVoice.addEventListener('mouseleave', () => {
    if (isRecording) stopRecording();
});

// Touch events for mobile
btnVoice.addEventListener('touchstart', (e) => {
    e.preventDefault();
    startRecording();
});

btnVoice.addEventListener('touchend', (e) => {
    e.preventDefault();
    setTimeout(() => {
        if (isRecording) stopRecording();
    }, 1000);
});

// Clear chat
btnClearChat.addEventListener('click', () => {
    chatMessages.innerHTML = '';
    addSystemMessage('Chat ryddet');
});

// ─── Init ────────────────────────────────────

function init() {
    connect();
    initSpeech();
    refreshDashboard();
    setInterval(refreshDashboard, 10000); // Refresh every 10s

    // Focus input
    messageInput.focus();
}

// Start when DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}

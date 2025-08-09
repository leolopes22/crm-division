const socket = io(); // conecta no mesmo host:porta
const btnStart = document.getElementById("btnStart");
const btnCancel = document.getElementById("btnCancel");
const statusEl = document.getElementById("status");
const qrEl = document.getElementById("qr");
const chatsEl = document.getElementById("chats");
const messagesEl = document.getElementById("messages");
const btnSend = document.getElementById("btnSend");
const inputText = document.getElementById("text");

let currentChatId = null;

function setStatus(s) { statusEl.textContent = s; }
function clearQR() { qrEl.innerHTML = ""; }
function showQR(qr) {
    clearQR();
    const img = document.createElement("img");
    img.src = "https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=" + encodeURIComponent(qr);
    img.alt = "QR Code";
    qrEl.appendChild(img);
}

btnStart.onclick = () => socket.emit("start_connection");
btnCancel.onclick = () => socket.emit("cancel_connection");

socket.on("connect", () => setStatus("socket conectado"));
socket.on("disconnect", () => setStatus("socket desconectado"));

socket.on("qr", (qr) => {
    setStatus("Escaneie o QR no seu WhatsApp");
    showQR(qr);
});

socket.on("ready", () => {
    setStatus("WhatsApp pronto");
    clearQR();
    socket.emit("chats:list");
});

socket.on("disconnected", (reason) => {
    setStatus("Desconectado: " + reason);
    clearQR();
    chatsEl.innerHTML = "";
    messagesEl.innerHTML = "";
    currentChatId = null;
});

socket.on("error", (msg) => {
    console.error(msg);
    setStatus("Erro: " + msg);
});

socket.on("chats", (chats) => {
    chatsEl.innerHTML = "";
    chats.forEach((c) => {
        const li = document.createElement("li");
        li.dataset.id = c.id;                   // ← ADICIONADO
        li.textContent = `${c.name}${c.unreadCount ? ` (${c.unreadCount})` : ""}`;
        li.onclick = () => {
            [...chatsEl.children].forEach(x => x.classList.remove("active"));
            li.classList.add("active");
            currentChatId = c.id;
            messagesEl.innerHTML = "";
            socket.emit("messages:list", { chatId: c.id, limit: 50 });
        };
        chatsEl.appendChild(li);
    });
});

socket.on("messages", ({ chatId, messages }) => {
    if (currentChatId !== chatId) return;
    messagesEl.innerHTML = "";
    messages.forEach(renderMsg);
    messagesEl.scrollTop = messagesEl.scrollHeight;
});

socket.on("message:incoming", (msg) => {
    if (msg.chatId === currentChatId) {
        renderMsg(msg);
        messagesEl.scrollTop = messagesEl.scrollHeight;
    } else {
        bumpUnread(msg.chatId);
    }
});

function bumpUnread(chatId) {
    const li = [...chatsEl.children].find(x => x.dataset.id === chatId);
    if (!li) {
        socket.emit("chats:list");
        return;
    }
    const name = li.textContent.replace(/\s\(\d+\)$/, "");
    const current = Number((li.textContent.match(/\((\d+)\)$/) || [0, 0])[1]) || 0;
    li.textContent = `${name} (${current + 1})`;
}

function renderMsg(msg) {
    const div = document.createElement("div");
    div.className = "msg " + (msg.fromMe ? "me" : "other");
    div.dataset.id = msg.id;

    const fromLabel = (msg.fromMe ? "eu → " + msg.to : msg.from) + " | ";
    div.textContent = fromLabel + (msg.body || (msg.hasMedia ? `[${msg.type}]` : ""));
    messagesEl.appendChild(div);
}

btnSend.addEventListener("click", () => {
    if (!currentChatId) return;
    const text = inputText.value.trim();
    if (!text) return;
    socket.emit("message:send", { chatId: currentChatId, text });
    inputText.value = "";
});

inputText.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
        e.preventDefault();
        btnSend.click();
    }
});

// server.js
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");
const { Client, LocalAuth, MessageMedia } = require("whatsapp-web.js");
const fs = require("fs");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: "http://localhost:3000",
        methods: ["GET", "POST"],
        allowedHeaders: ["Content-Type", "Authorization"],
        credentials: true,
    },
});

app.use(cors({
    origin: "http://localhost:3000",
    methods: ["GET", "POST"],
    allowedHeaders: ["Content-Type", "Authorization"],
    credentials: true,
}));
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static("public"));

/** Resolve opcional do caminho do Chrome (Windows). */
function resolveChrome() {
    const candidates = [
        process.env.CHROME_PATH,
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
        `C:\\Users\\${process.env.USERNAME}\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe`,
    ].filter(Boolean);
    return candidates.find(p => fs.existsSync(p));
}

let client = null;
let isClientInitialized = false;
let eventsBound = false;

/** Helpers */
function formatChats(chats) {
    return chats.map((c) => ({
        id: c.id._serialized,
        name: c.name || c.formattedTitle || c.id.user,
        isGroup: c.isGroup,
        unreadCount: c.unreadCount,
    }));
}

function formatMessage(msg) {
    const chatId = msg.fromMe ? msg.to : msg.from; // define corretamente o chat do evento
    return {
        id: msg.id?._serialized,
        chatId,
        from: msg.from,
        to: msg.to,
        body: msg.body,
        timestamp: msg.timestamp,
        author: msg.author || null,
        fromMe: msg.fromMe,
        hasMedia: msg.hasMedia,
        type: msg.type,
    };
}

/** Amarra eventos do client (uma única vez) */
function bindClientEvents(c) {
    if (eventsBound) return;
    eventsBound = true;

    c.on("qr", (qr) => {
        console.log("QR Code gerado");
        io.emit("qr", qr);
    });

    c.on("ready", async () => {
        console.log("WhatsApp conectado");
        isClientInitialized = true;
        io.emit("ready");
        try {
            const chats = await c.getChats();
            io.emit("chats", formatChats(chats));
        } catch (e) {
            console.error("Erro ao carregar chats:", e.message);
        }
    });

    c.on("disconnected", (reason) => {
        console.log("Desconectado:", reason);
        isClientInitialized = false;
        io.emit("disconnected", reason);
        client = null;
        eventsBound = false;
    });

    // 🔔 Use só message_create para evitar duplicidade
    c.on("message_create", async (msg) => {
        io.emit("message:incoming", await formatMessage(msg));
    });

    // (Opcional) Confirmações/acks
    c.on("message_ack", (msg, ack) => {
        io.emit("message:ack", { id: msg.id?._serialized, ack });
    });
}

/** Cria/recupera client */
function getClient() {
    if (client) return client;

    const chromePath = resolveChrome();
    client = new Client({
        authStrategy: new LocalAuth({ clientId: "web-bridge" }),
        puppeteer: {
            headless: true,
            args: ["--no-sandbox", "--disable-setuid-sandbox"],
            ...(chromePath ? { executablePath: chromePath } : {}),
        },
    });

    bindClientEvents(client);
    return client;
}

/** Socket.IO */
io.on("connection", (socket) => {
    console.log("Socket conectado");

    // Se já está pronto, manda estado inicial para este socket
    if (isClientInitialized) {
        socket.emit("ready");
        getClient().getChats()
            .then((chats) => socket.emit("chats", formatChats(chats)))
            .catch((e) => socket.emit("error", e.message));
    }

    socket.on("start_connection", async () => {
        try {
            const c = getClient();
            if (!isClientInitialized) {
                console.log("Inicializando WhatsApp...");
                await c.initialize();
            } else {
                socket.emit("ready");
            }
        } catch (e) {
            console.error("Falha ao inicializar:", e);
            socket.emit("error", e.message);
        }
    });

    socket.on("cancel_connection", async () => {
        try {
            if (client) {
                await client.destroy();
                client = null;
                isClientInitialized = false;
                eventsBound = false;
                socket.emit("connection_canceled");
            }
        } catch (e) {
            socket.emit("error", e.message);
        }
    });

    socket.on("chats:list", async () => {
        try {
            const c = getClient();
            const chats = await c.getChats();
            socket.emit("chats", formatChats(chats));
        } catch (e) {
            socket.emit("error", e.message);
        }
    });

    socket.on("messages:list", async ({ chatId, limit = 50 }) => {
        try {
            const c = getClient();
            const chat = await c.getChatById(chatId);
            const msgs = await chat.fetchMessages({ limit });
            const formatted = await Promise.all(msgs.map(formatMessage));
            socket.emit("messages", { chatId, messages: formatted });
        } catch (e) {
            socket.emit("error", e.message);
        }
    });

    // Enviar texto — não emitir 'message:sent' para evitar duplicidade
    socket.on("message:send", async ({ chatId, text }) => {
        try {
            const c = getClient();
            await c.sendMessage(chatId, text); // o front receberá via 'message_create'
        } catch (e) {
            socket.emit("error", e.message);
        }
    });

    // Enviar mídia base64 — idem
    socket.on("message:sendMedia", async ({ chatId, mimeType, filename, base64Data, caption }) => {
        try {
            const c = getClient();
            const media = new MessageMedia(mimeType, base64Data, filename);
            await c.sendMessage(chatId, media, { caption }); // front receberá via 'message_create'
        } catch (e) {
            socket.emit("error", e.message);
        }
    });

    socket.on("disconnect", () => {
        console.log("Socket desconectado");
    });
});

/** REST */
app.get("/api/chats", async (req, res) => {
    try {
        const c = getClient();
        const chats = await c.getChats();
        res.json(formatChats(chats));
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get("/api/messages", async (req, res) => {
    try {
        const { chatId, limit = 50 } = req.query;
        if (!chatId) return res.status(400).json({ error: "chatId é obrigatório" });
        const c = getClient();
        const chat = await c.getChatById(String(chatId));
        const msgs = await chat.fetchMessages({ limit: Number(limit) });
        const formatted = await Promise.all(msgs.map(formatMessage));
        res.json({ chatId, messages: formatted });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post("/api/send", async (req, res) => {
    try {
        const { chatId, text } = req.body;
        if (!chatId || !text) return res.status(400).json({ error: "chatId e text são obrigatórios" });
        const c = getClient();
        const sent = await c.sendMessage(chatId, text);
        // No REST tudo bem retornar o 'sent'; o front via WebSocket não usa esse retorno.
        res.json(await formatMessage(sent));
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

const PORT = 3001;
server.listen(PORT, () => {
    console.log(`WA-Bridge rodando na porta ${PORT}`);
});

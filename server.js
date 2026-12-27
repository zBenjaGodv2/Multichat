require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');
const WebSocket = require('ws');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;

// Estado en memoria del servidor
const state = {
  config: {
    youtubeApiKey: process.env.YOUTUBE_API_KEY || '',
    youtubeVideoId: process.env.YOUTUBE_VIDEO_ID || '',
    youtubeChannelId: process.env.YOUTUBE_CHANNEL_ID || '',
    kickSlug: process.env.KICK_CHANNEL_SLUG || '',
    kickChatroomId: process.env.KICK_CHATROOM_ID || ''
  },
  status: {
    youtube: { connected: false, detail: 'Sin configurar' },
    kick: { connected: false, detail: 'Sin configurar' }
  },
  recentMessages: [], // Últimos 100 mensajes para quien recién abre el teléfono
  clients: new Set()
};

const MAX_RECENT = 100;
let ytTimer = null;
let ytLiveChatId = null;
let ytNextPageToken = null;
let ytSeenIds = new Set();

let kickWs = null;
let kickReconnectTimer = null;
let kickPingTimer = null;
let kickAttempt = 0;

function emitEvent(type, payload) {
  const data = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of state.clients) {
    try {
      res.write(data);
    } catch (_) {
      state.clients.delete(res);
    }
  }
}

function broadcastStatus() {
  emitEvent('status', state.status);
}

function pushMessage(msg) {
  state.recentMessages.push(msg);
  if (state.recentMessages.length > MAX_RECENT) {
    state.recentMessages.shift();
  }
  emitEvent('chat', msg);
}

// ==========================================
// YOUTUBE DATA API v3 (Live Chat Polling)
// ==========================================
function stopYouTube() {
  if (ytTimer) {
    clearTimeout(ytTimer);
    ytTimer = null;
  }
  ytLiveChatId = null;
  ytNextPageToken = null;
  ytSeenIds.clear();
  state.status.youtube = { connected: false, detail: 'Desconectado' };
  broadcastStatus();
}

async function resolveYouTubeVideoId(apiKey, channelId) {
  const url = `https://youtube.googleapis.com/youtube/v3/search?part=id&channelId=${encodeURIComponent(channelId)}&eventType=live&type=video&key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} buscando directo en YouTube`);
  const json = await res.json();
  return json.items?.[0]?.id?.videoId || null;
}

async function resolveYouTubeLiveChatId(apiKey, videoId) {
  const url = `https://youtube.googleapis.com/youtube/v3/videos?part=liveStreamingDetails&id=${encodeURIComponent(videoId)}&key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} leyendo liveStreamingDetails`);
  const json = await res.json();
  return json.items?.[0]?.liveStreamingDetails?.activeLiveChatId || null;
}

async function pollYouTube() {
  const { youtubeApiKey: apiKey } = state.config;
  if (!apiKey || !ytLiveChatId) return;

  try {
    let url = `https://youtube.googleapis.com/youtube/v3/liveChat/messages?liveChatId=${encodeURIComponent(ytLiveChatId)}&part=id,snippet,authorDetails&maxResults=200&key=${encodeURIComponent(apiKey)}`;
    if (ytNextPageToken) {
      url += `&pageToken=${encodeURIComponent(ytNextPageToken)}`;
    }

    const res = await fetch(url);
    if (!res.ok) {
      const errBody = await res.text();
      throw new Error(`YouTube API ${res.status}: ${errBody.slice(0, 120)}`);
    }

    const data = await res.json();
    const isFirstFetch = !ytNextPageToken;
    ytNextPageToken = data.nextPageToken || ytNextPageToken;

    const items = Array.isArray(data.items) ? data.items : [];
    for (const item of items) {
      if (!item.id || ytSeenIds.has(item.id)) continue;
      ytSeenIds.add(item.id);
      if (ytSeenIds.size > 1000) {
        const first = ytSeenIds.values().next().value;
        ytSeenIds.delete(first);
      }

      const snippet = item.snippet || {};
      const author = item.authorDetails || {};
      const text =
        snippet.displayMessage ||
        snippet.textMessageDetails?.messageText ||
        '';
      if (!text) continue;

      let role = 'viewer';
      if (author.isChatOwner) role = 'owner';
      else if (author.isChatModerator) role = 'mod';
      else if (author.isChatSponsor) role = 'vip';

      // En la primera carga enviamos solo los últimos 10 mensajes para no inundar
      if (isFirstFetch && items.indexOf(item) < items.length - 10) continue;

      pushMessage({
        id: `yt_${item.id}`,
        platform: 'youtube',
        author: author.displayName || 'Viewer',
        role,
        color: author.isChatOwner ? '#facc15' : author.isChatModerator ? '#60a5fa' : '#f8fafc',
        text,
        superchat: snippet.superChatDetails?.amountDisplayString || null,
        timestamp: snippet.publishedAt || new Date().toISOString()
      });
    }

    state.status.youtube = { connected: true, detail: 'En vivo' };
    broadcastStatus();

    // Respetar el pollingIntervalMillis que indica YouTube (mínimo 3500ms para cuidar cuota gratis)
    const waitMs = Math.max(Number(data.pollingIntervalMillis) || 5000, 3500);
    ytTimer = setTimeout(pollYouTube, waitMs);
  } catch (err) {
    state.status.youtube = { connected: false, detail: err.message };
    broadcastStatus();
    ytTimer = setTimeout(pollYouTube, 15000);
  }
}

async function startYouTube() {
  stopYouTube();
  const { youtubeApiKey: apiKey, youtubeVideoId, youtubeChannelId } = state.config;
  if (!apiKey) {
    state.status.youtube = { connected: false, detail: 'Falta YOUTUBE_API_KEY' };
    broadcastStatus();
    return;
  }

  try {
    let videoId = (youtubeVideoId || '').trim();
    if (!videoId && youtubeChannelId) {
      state.status.youtube = { connected: false, detail: 'Buscando directo...' };
      broadcastStatus();
      videoId = await resolveYouTubeVideoId(apiKey, youtubeChannelId.trim());
    }

    if (!videoId) {
      state.status.youtube = { connected: false, detail: 'Falta Video ID o no hay directo activo' };
      broadcastStatus();
      return;
    }

    ytLiveChatId = await resolveYouTubeLiveChatId(apiKey, videoId);
    if (!ytLiveChatId) {
      state.status.youtube = { connected: false, detail: 'El video no tiene chat en vivo activo' };
      broadcastStatus();
      return;
    }

    await pollYouTube();
  } catch (err) {
    state.status.youtube = { connected: false, detail: err.message };
    broadcastStatus();
  }
}

// ==========================================
// KICK REALTIME (Centrifugo WebSocket 2026)
// ==========================================
function stopKick() {
  if (kickReconnectTimer) {
    clearTimeout(kickReconnectTimer);
    kickReconnectTimer = null;
  }
  if (kickPingTimer) {
    clearInterval(kickPingTimer);
    kickPingTimer = null;
  }
  if (kickWs) {
    try {
      kickWs.removeAllListeners();
      kickWs.close();
    } catch (_) {}
    kickWs = null;
  }
  state.status.kick = { connected: false, detail: 'Desconectado' };
  broadcastStatus();
}

async function resolveKickChatroomId(slug) {
  const res = await fetch(`https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`, {
    headers: {
      'Accept': 'application/json',
      'User-Agent': 'Mozilla/5.0 (compatible; MultiChatStream/1.0)'
    }
  });
  if (!res.ok) {
    throw new Error(`No se pudo obtener chatroom de Kick (HTTP ${res.status}). Ingresa el Chatroom ID manualmente.`);
  }
  const json = await res.json();
  return json.chatroom?.id || null;
}

async function fetchKickRealtimeAuth() {
  const res = await fetch('https://web.kick.com/api/v1/realtime/auth/connection', {
    method: 'POST',
    headers: {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': 'Mozilla/5.0 (compatible; MultiChatStream/1.0)'
    },
    body: JSON.stringify({})
  });
  if (!res.ok) {
    throw new Error(`Auth Kick realtime falló (HTTP ${res.status})`);
  }
  const json = await res.json();
  const data = json.data || json;
  const conn = Array.isArray(data.connections) ? data.connections[0] : null;
  const wsUrl = conn?.credentials?.url || 'wss://realtime.us-west-2.platform.kick.com/connection/websocket';
  const token = conn?.credentials?.token || data.token || null;
  return { wsUrl, token };
}

function handleKickChatPayload(rawPayload) {
  try {
    const parsed = typeof rawPayload === 'string' ? JSON.parse(rawPayload) : rawPayload;
    const msgData = typeof parsed.data === 'string' ? JSON.parse(parsed.data) : (parsed.data || parsed);
    const content = msgData.content || msgData.message || '';
    if (!content) return;

    const sender = msgData.sender || {};
    const badges = Array.isArray(sender.identity?.badges) ? sender.identity.badges : [];
    const badgeTypes = badges.map(b => (b.type || '').toLowerCase());

    let role = 'viewer';
    if (badgeTypes.includes('broadcaster')) role = 'owner';
    else if (badgeTypes.includes('moderator')) role = 'mod';
    else if (badgeTypes.includes('subscriber') || badgeTypes.includes('vip') || badgeTypes.includes('og')) role = 'vip';

    pushMessage({
      id: `kick_${msgData.id || Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      platform: 'kick',
      author: sender.username || msgData.username || 'Viewer',
      role,
      color: sender.identity?.color || '#53fc18',
      text: content,
      superchat: null,
      timestamp: msgData.created_at || new Date().toISOString()
    });
  } catch (_) {}
}

async function startKick() {
  stopKick();
  const { kickSlug, kickChatroomId } = state.config;
  if (!kickSlug && !kickChatroomId) {
    state.status.kick = { connected: false, detail: 'Sin canal de Kick configurado' };
    broadcastStatus();
    return;
  }

  try {
    let chatroomId = String(kickChatroomId || '').trim();
    if (!chatroomId && kickSlug) {
      state.status.kick = { connected: false, detail: `Resolviendo @${kickSlug}...` };
      broadcastStatus();
      const resolved = await resolveKickChatroomId(kickSlug.trim().toLowerCase());
      if (!resolved) throw new Error('Chatroom ID no encontrado');
      chatroomId = String(resolved);
    }

    state.status.kick = { connected: false, detail: 'Conectando a Kick...' };
    broadcastStatus();

    const { wsUrl, token } = await fetchKickRealtimeAuth();
    const channelName = `chatrooms.${chatroomId}.v2`;

    const ws = new WebSocket(wsUrl);
    kickWs = ws;

    ws.on('open', () => {
      kickAttempt = 0;
      const connectCmd = {
        id: 1,
        connect: token ? { token } : {}
      };
      ws.send(JSON.stringify(connectCmd));
    });

    ws.on('message', (raw) => {
      const text = raw.toString();
      // Centrifugo puede mandar múltiples objetos JSON separados por salto de línea
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        let frame;
        try {
          frame = JSON.parse(line);
        } catch (_) {
          continue;
        }

        // Ping del servidor Centrifugo -> responder vacío {}
        if (Object.keys(frame).length === 0) {
          ws.send('{}');
          continue;
        }

        // Respuesta a connect -> suscribirse al canal
        if (frame.connect || frame.id === 1) {
          ws.send(JSON.stringify({
            id: 2,
            subscribe: { channel: channelName }
          }));
          continue;
        }

        // Suscripción confirmada
        if (frame.subscribe || frame.id === 2) {
          state.status.kick = { connected: true, detail: `En vivo (#${chatroomId})` };
          broadcastStatus();
          continue;
        }

        // Evento de chat entrante (Centrifugo push.pub.data)
        const pubData = frame.push?.pub?.data;
        if (pubData) {
          handleKickChatPayload(pubData);
        }
      }
    });

    ws.on('close', () => {
      state.status.kick = { connected: false, detail: 'Reconectando...' };
      broadcastStatus();
      kickAttempt += 1;
      const backoff = Math.min(30000, 3000 * kickAttempt);
      kickReconnectTimer = setTimeout(startKick, backoff);
    });

    ws.on('error', (err) => {
      state.status.kick = { connected: false, detail: `Error WS: ${err.message}` };
      broadcastStatus();
    });

    // Keep-alive ligero
    kickPingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        try { ws.ping(); } catch (_) {}
      }
    }, 25000);
  } catch (err) {
    state.status.kick = { connected: false, detail: err.message };
    broadcastStatus();
    kickAttempt += 1;
    const backoff = Math.min(45000, 5000 * kickAttempt);
    kickReconnectTimer = setTimeout(startKick, backoff);
  }
}

// ==========================================
// ENDPOINTS API
// ==========================================
app.get('/api/status', (_req, res) => {
  res.json({
    status: state.status,
    config: {
      hasYoutubeKey: Boolean(state.config.youtubeApiKey),
      youtubeVideoId: state.config.youtubeVideoId,
      youtubeChannelId: state.config.youtubeChannelId,
      kickSlug: state.config.kickSlug,
      kickChatroomId: state.config.kickChatroomId
    }
  });
});

app.post('/api/config', async (req, res) => {
  const body = req.body || {};
  if (typeof body.youtubeApiKey === 'string' && body.youtubeApiKey.trim()) {
    state.config.youtubeApiKey = body.youtubeApiKey.trim();
  }
  if (typeof body.youtubeVideoId === 'string') {
    state.config.youtubeVideoId = body.youtubeVideoId.trim();
  }
  if (typeof body.youtubeChannelId === 'string') {
    state.config.youtubeChannelId = body.youtubeChannelId.trim();
  }
  if (typeof body.kickSlug === 'string') {
    state.config.kickSlug = body.kickSlug.trim().replace(/^@/, '');
  }
  if (typeof body.kickChatroomId === 'string') {
    state.config.kickChatroomId = body.kickChatroomId.trim();
  }

  startYouTube();
  startKick();

  res.json({ ok: true, status: state.status });
});

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  state.clients.add(res);

  // Enviar estado actual y últimos mensajes
  res.write(`event: status\ndata: ${JSON.stringify(state.status)}\n\n`);
  for (const msg of state.recentMessages.slice(-40)) {
    res.write(`event: chat\ndata: ${JSON.stringify(msg)}\n\n`);
  }

  const heartbeat = setInterval(() => {
    try { res.write(': ping\n\n'); } catch (_) {}
  }, 20000);

  req.on('close', () => {
    clearInterval(heartbeat);
    state.clients.delete(res);
  });
});

app.listen(PORT, () => {
  console.log(`MultiChat YT + Kick listo en http://localhost:${PORT}`);
  if (state.config.youtubeApiKey && (state.config.youtubeVideoId || state.config.youtubeChannelId)) {
    startYouTube();
  }
  if (state.config.kickSlug || state.config.kickChatroomId) {
    startKick();
  }
});

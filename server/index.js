import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import { WebSocketServer } from 'ws';
import WebSocket from 'ws';

const PORT = process.env.PORT || 3001;
const GEMINI_API_KEY = process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash-preview-native-audio-dialog';

if (!GEMINI_API_KEY) {
  console.error('Missing GOOGLE_API_KEY/GEMINI_API_KEY in .env');
  process.exit(1);
}

const app = express();
app.use(cors());
app.use(morgan('dev'));
app.use(express.static('server/public'));

app.get('/health', (_req, res) => res.json({ ok: true }));

const server = app.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});

// Browser <-> Our WS <-> Gemini Live WS
const wss = new WebSocketServer({ server, path: '/live' });

// Utility: forward JSON messages with minimal validation
function safeSend(ws, obj) {
  try {
    if (ws && ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(obj));
    }
  } catch (e) {
    // noop
  }
}

// Maps a browser client to its Gemini upstream socket
wss.on('connection', (client) => {
  // Attempt endpoints with fallback if 404
  const endpointCandidates = [
    // WebSocket endpoints for Live API
    `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService/BidiGenerateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`,
    `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService/BidiGenerateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`,
    `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`,
    `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`
  ];

  let upstream = null;
  let candidateIndex = 0;
  let sessionCreated = false;

  function sendSetupOnce() {
    if (sessionCreated) return;
    sessionCreated = true;
    // Setup: select model and system instruction
    const systemInstruction = process.env.SYSTEM_PROMPT || 'You are Rev, a helpful Revolt Motors voice assistant. Answer only about Revolt Motors scooters, products, pricing, availability, service, test rides, and related topics. If asked unrelated questions, politely steer back to Revolt Motors.';
    safeSend(upstream, {
      client_event: {
        setup: {
          model: GEMINI_MODEL,
          system_instruction: {
            role: 'system',
            parts: [{ text: systemInstruction }]
          },
          response: {
            modalities: ['AUDIO'],
            audio_format: {
              encoding: 'LINEAR16',
              sample_rate_hz: 16000
            }
          }
        }
      }
    });
  }

  function attachUpstreamHandlers() {
    if (!upstream) return;
    upstream.on('open', () => {
      console.log('[live] upstream open:', endpointCandidates[candidateIndex]);
      safeSend(client, { type: 'upstream_open' });
      sendSetupOnce();
    });

    upstream.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      safeSend(client, { type: 'server_event', payload: msg });
    });

    upstream.on('close', () => {
      safeSend(client, { type: 'upstream_close' });
      try { client.close(); } catch {}
    });

    upstream.on('error', (err) => {
      const message = String(err?.message || err);
      console.error('[live] upstream error:', message);
      safeSend(client, { type: 'upstream_error', message });
             // Fallback on 404 or 200 (wrong endpoint) to next candidate
       if ((/\b404\b/.test(message) || /\b200\b/.test(message)) && candidateIndex + 1 < endpointCandidates.length) {
        candidateIndex += 1;
        try { upstream.terminate(); } catch {}
        upstream = new WebSocket(endpointCandidates[candidateIndex], {
          perMessageDeflate: false,
          headers: { 'X-Goog-Api-Key': GEMINI_API_KEY }
        });
        attachUpstreamHandlers();
      }
    });
  }

  // Initialize first upstream
  console.log('[live] connecting to', endpointCandidates[candidateIndex]);
  upstream = new WebSocket(endpointCandidates[candidateIndex], {
    perMessageDeflate: false,
    headers: { 'X-Goog-Api-Key': GEMINI_API_KEY }
  });
  attachUpstreamHandlers();

  // Messages from browser client -> upstream
  client.on('message', (raw) => {
    // Binary frames from browser are audio chunks
    if (Buffer.isBuffer(raw)) {
      // Wrap as input_audio_buffer.append event
      safeSend(upstream, {
        client_event: {
          'input_audio_buffer.append': { audio: raw.toString('base64') }
        }
      });
      return;
    }
    let obj;
    try {
      obj = JSON.parse(raw.toString());
    } catch {
      return;
    }

    const { type, payload } = obj || {};

    switch (type) {
      case 'user_interruption': {
        // Abort current response and flush input buffer, then create a new response
        safeSend(upstream, { client_event: { 'response.abort': {} } });
        safeSend(upstream, { client_event: { 'input_audio_buffer.flush': {} } });
        break;
      }
      case 'input_audio_end': {
        // Indicate no more audio; ask model to respond
        safeSend(upstream, { client_event: { 'input_audio_buffer.commit': {} } });
        safeSend(upstream, { client_event: { 'response.create': {} } });
        break;
      }
      case 'text_input': {
        // Allow typed queries
        if (payload && typeof payload.text === 'string') {
          safeSend(upstream, {
            client_event: {
              input_text: { text: payload.text }
            }
          });
          safeSend(upstream, { client_event: { 'response.create': {} } });
        }
        break;
      }
      case 'set_language': {
        // Optional: hint language via instructions mid-session
        const langText = payload?.bcp47 || 'en-IN';
        safeSend(upstream, {
          client_event: {
            system_instruction: {
              role: 'system',
              parts: [{ text: `Speak in ${langText} unless the user switches language. Keep responses concise.` }]
            }
          }
        });
        break;
      }
      default: {
        // Pass-through if browser sends a fully-formed client_event
        if (obj?.client_event) {
          safeSend(upstream, obj);
        }
      }
    }
  });

  client.on('close', () => {
    try { upstream.close(); } catch {}
  });

  client.on('error', () => {
    try { upstream.close(); } catch {}
  });
});



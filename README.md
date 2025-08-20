Revolt Motors Voice Assistant (Gemini Live)

A minimal server-to-server Node/Express + browser app demonstrating a real-time voice interface using Gemini Live, with interruption handling and low-latency audio streaming.

Features
- Server-to-server architecture (browser connects to our server; server connects to Gemini Live)
- Live microphone streaming (PCM16 mono 16k) and streamed TTS playback
- User interruptions (stop model mid-speech and speak over)
- Multilingual hinting (quick language switch)
- System instructions constrained to Revolt Motors

Prereqs
- Node.js 18+
- A Google AI Studio API key: https://aistudio.google.com/

Setup
1. Create `.env` in `revolt-app`:

```
GOOGLE_API_KEY=your_google_api_key
GEMINI_MODEL=gemini-2.5-flash-preview-native-audio-dialog
SYSTEM_PROMPT=You are Rev, a helpful Revolt Motors voice assistant...
PORT=3001
```

2. Install deps and run:

```
npm i
npm run dev
```

3. Open the UI at:

```
http://localhost:3001/
```

Click Connect, then Start Mic. You can type text queries as well. Use Stop/Interrupt while the model is speaking to preempt.

Notes
- For development, consider switching `GEMINI_MODEL` to a less rate-limited model like `gemini-2.0-flash-live-001` if you hit quota.
- The WebSocket path is `/live`. The server translates browser binary mic chunks to Live API `input_audio_buffer.append` events, sends `input_audio_buffer.complete` + `response.create` when you stop the mic, and forwards server `output_audio` deltas to the browser for playback.
- This demo uses a minimal WebAudio PCM16 pipeline for simplicity. For production, use AudioWorklets and jitter buffers for smoother playback.

Submission Checklist
- Record a 30–60s video demonstrating conversation, interruption mid-response, and latency.
- Push source to GitHub with this README.




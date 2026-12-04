---
title: VoxCloud WhatsApp Cloud API CRM
emoji: 💬
colorFrom: blue
colorTo: green
sdk: docker
app_port: 7860
pinned: false
---

# VoxCloud — WhatsApp Cloud API & Calling CRM

Full-stack WhatsApp Cloud API CRM, multi-agent team inbox, visual IVR automation builder, template broadcast manager, Webhook Hub, and WebRTC softphone.

## Deploy on Hugging Face Spaces (24/7 Setup)

1. Create a new Space on Hugging Face and choose **Docker (Blank)** as the Space SDK.
2. Push this repository to the Space (all required Docker files and Space metadata are pre-configured for port `7860`).
3. Open **Space Settings → Variables and secrets** and add your secrets:
   - `META_PHONE_NUMBER_ID` — Your WhatsApp Business Phone Number ID
   - `META_WABA_ID` — Your WhatsApp Business Account (WABA) ID
   - `META_ACCESS_TOKEN` — Permanent System User Access Token
   - `META_WEBHOOK_VERIFY_TOKEN` — Custom verify token (e.g. `voxcloud_verify_token`)
   - `META_APP_SECRET` — Meta App Secret for `X-Hub-Signature-256` verification
   - `EMPLOYEE_SESSION_SECRET` — Random 32+ character string so employee sessions persist across restarts
   - `GEMINI_API_KEY` — Optional, for AI auto-reply flows
   - `APP_URL` — Optional (auto-detected from Hugging Face `SPACE_HOST`, or set `https://<your-space>.hf.space`)
4. **Firebase Google Login**: Add `<your-space>.hf.space` to **Firebase Console → Authentication → Settings → Authorized domains**.
5. **Meta Webhook**: Set Meta Callback URL to `https://<your-space>.hf.space/webhook` with your `META_WEBHOOK_VERIFY_TOKEN` and subscribe to `messages`, `calls`, and `message_template_status_update`.
6. **Keep 24/7 Awake**: Enable Persistent Storage (mounted automatically at `/data`) if you want local cache persistence, and set up a free uptime monitor (e.g., UptimeRobot) to ping `https://<your-space>.hf.space/api/health` every 15–30 minutes so free CPU Spaces do not sleep.

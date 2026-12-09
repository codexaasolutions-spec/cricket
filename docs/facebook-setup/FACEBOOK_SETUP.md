# Facebook Live setup (Page)

![Flow](facebook-setup-flow.svg)

1. On any phone or computer open **Facebook Live Producer**: https://www.facebook.com/live/producer
2. Choose **where to post** (your Page) and choose the **Streaming software** option.
3. Copy the **Server URL** — normally `rtmps://live-api-s.facebook.com:443/rtmp/`.
4. Copy the **Stream key** (starts with `FB-`). Treat it like a password.
5. In Pocket Cricket: **Broadcast settings → Facebook Live** → paste both → **Save** → **Test connection**.
   A successful test shows "Connected and accepted by the server in … ms".
6. In the match **Broadcast Studio** tap **GO LIVE**, run the readiness check, then **Go live**.
   Facebook shows the preview within a few seconds; press **Go live** in Live Producer if required.

Important
- Pocket Cricket never asks for your Facebook password and never logs in to Facebook.
- The key is stored encrypted (Android Keystore). It is never shown in logs and never sent to the
  scoring phone. Use **Forget key** to delete it.
- Stream keys can expire or be single-use depending on your Live Producer setting ("Use a persistent
  stream key"). If the server refuses the stream, create a new live video and paste the new key.
- Automatic Facebook login / broadcast creation through the Graph API is **not implemented**: it
  needs a Meta app with approved permissions (`publish_video` / Page access) that we cannot assume
  every broadcaster has. The manual URL + key method works for every Page and profile that can go
  live with streaming software.
- Recommended settings for Facebook: 720p, 30 fps, 2.5–4 Mbps, keyframe every 2 s (the app's
  encoder already uses 2 s), AAC 128 kbps.

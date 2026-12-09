# Troubleshooting

| Problem | What to do |
|---|---|
| "Server refused the stream / stream key invalid" | Create a new live video in Live Producer and paste the new key, or enable a persistent stream key there. |
| Keeps RECONNECTING, dropped frames rising | Upload too slow. Use 720p Standard or 480p, keep Adaptive bitrate on, move closer to the Wi-Fi/4G signal, avoid other uploads. |
| Picture sideways / upside down | Broadcast settings → Rotation fix (90/180/270). Some phones report camera orientation differently. |
| Phone too hot | Shade the phone, remove the case, 720p @ 25 fps, Low-end mode, power bank instead of charging from a hot charger. |
| Black preview | Check camera permission; close other camera apps; leave and re-open the studio. |
| No sound / meter not moving | Check microphone permission; pick the microphone in Broadcast settings → Audio; unmute. |
| Scorer phone cannot connect | Same Wi-Fi or hotspot? Scan a fresh QR (codes expire for new phones after 10 min). Some public Wi-Fi blocks phone-to-phone traffic — use the camera phone's hotspot. |
| "Too many failed attempts" | Wait one minute; check the 10-letter code. |
| Recording stopped | Storage below 300 MB. Free space; finished 5-minute parts are kept. |
| AI suggestions wrong or missing | Adjust boundary zones to where the rope is in the picture; raise the confidence for fewer false alarms. It is a beta assistant — always confirm. |
| App build fails in GitHub Actions | Open the failed step; it names the file/line. The Android module had not been compiled before delivery (see TEST_REPORT.md). |

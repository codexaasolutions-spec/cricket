# Privacy

- No account, sign-in, analytics, advertising or tracking SDKs.
- Teams, players, matches and settings are stored only on the phone (Room database / app storage).
  Android cloud backup is disabled for the app's data.
- Video and audio are sent only to the streaming address the user enters, and saved only when the
  user turns on recording. Nothing is uploaded anywhere else.
- The Facebook stream key is encrypted with an AES-256-GCM key held in the Android Keystore; it is
  never logged, never displayed unless the user taps *Show*, never included in backups, and never
  sent to the second phone.
- The second-phone link carries only scoring and graphics commands and match snapshots; frames are
  authenticated (HMAC-SHA256) so other devices on the network cannot inject scores.
- The app never asks for a Facebook password.
- Exports and backups are written only where the user chooses (Android share sheet / file picker).
- Permissions: Camera and Microphone (broadcast), Notifications (foreground-service notice),
  Internet/Network/Wi-Fi state and multicast (streaming and phone pairing), Wake lock (keep streaming
  with the screen off).

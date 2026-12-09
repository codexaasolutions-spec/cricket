# Pocket Cricket Broadcast Studio

**Professional cricket broadcasting from a phone. No subscription.**

A free web app (PWA) for local cricket broadcasters. You can:

- create a match and score every ball by the Laws of Cricket;
- show international-style graphics over the live camera;
- stream to Facebook Live;
- pair a second phone for scoring.

It installs like an app on Android, iPhone and desktop, and scoring works offline.

Everything is in **[`web-app/`](web-app/README.md)**:

```bash
cd web-app
npm install
npm run build
npm start        # https://localhost:8443
```

| Guide | |
|---|---|
| [Installation & first match](web-app/docs/INSTALLATION.md) | Phones, Facebook setup, second phone |
| [Deployment](web-app/docs/DEPLOYMENT.md) | Laptop at the ground, cloud server, Docker |
| [Test report](web-app/docs/TEST_REPORT.md) | What was tested, and what was not |

`docs/` and `assets/` hold the logo, theme previews and general guides from the original project. Some of
those guides describe the earlier Android app. For the web app, follow `web-app/docs`.

Licence: MIT (see `LICENSE`). Third-party notices: `THIRD_PARTY_LICENSES.md`.

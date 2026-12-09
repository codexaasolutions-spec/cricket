// Port of rtmp/RtmpUrl.kt (identical copy lives in server/src/rtmp/url.ts).
// A publish destination: server URL + stream key. The stream key is a secret: toString() never prints it.
export const FACEBOOK_SERVER_URL = 'rtmps://live-api-s.facebook.com:443/rtmp/';
export class RtmpUrl {
    secure;
    host;
    port;
    app;
    streamKey;
    constructor(secure, host, port, app, streamKey) {
        this.secure = secure;
        this.host = host;
        this.port = port;
        this.app = app;
        this.streamKey = streamKey;
    }
    get tcUrl() { return `${this.secure ? 'rtmps' : 'rtmp'}://${this.host}:${this.port}/${this.app}`; }
    toString() { return `${this.tcUrl}/${this.streamKey === '' ? '' : '••••'}`; }
    toJSON() { return this.toString(); }
    /**
     * @param serverUrl e.g. rtmps://live-api-s.facebook.com:443/rtmp/
     * @param streamKey e.g. FB-1234...; if blank, the last path segment of serverUrl is used.
     * @throws Error with a user-readable message.
     */
    static parse(serverUrl, streamKey = '') {
        const url = serverUrl.trim();
        const sep = url.indexOf('://');
        const scheme = sep >= 0 ? url.slice(0, sep).toLowerCase() : '';
        if (scheme !== 'rtmp' && scheme !== 'rtmps')
            throw new Error('The server URL must start with rtmps:// (or rtmp://)');
        const rest = url.slice(sep + 3);
        const slash = rest.indexOf('/');
        const authority = slash >= 0 ? rest.slice(0, slash) : rest;
        if (!authority.trim())
            throw new Error('The server URL has no host name');
        let host, portText;
        if (authority.startsWith('[')) {
            host = authority.slice(1).split(']')[0];
            const i = authority.indexOf(']:');
            portText = i >= 0 ? authority.slice(i + 2) : '';
        }
        else {
            const i = authority.indexOf(':');
            host = i >= 0 ? authority.slice(0, i) : authority;
            portText = i >= 0 ? authority.slice(i + 1) : '';
        }
        if (!host || /\s/.test(host))
            throw new Error('The server host name is not valid');
        let port;
        if (portText === '')
            port = scheme === 'rtmps' ? 443 : 1935;
        else {
            port = /^\d+$/.test(portText) ? Number(portText) : NaN;
            if (!(port >= 1 && port <= 65535))
                throw new Error('The server port is not valid');
        }
        const path = (slash >= 0 ? rest.slice(slash + 1) : '').replace(/^\/+|\/+$/g, '');
        const key = streamKey.trim();
        let app, stream;
        if (key !== '') {
            app = path;
            stream = key;
        }
        else {
            const i = path.indexOf('/');
            if (i < 0)
                throw new Error('Enter the stream key');
            app = path.slice(0, i);
            stream = path.slice(i + 1);
        }
        if (app === '')
            throw new Error('The server URL is missing the application path (for Facebook: /rtmp/)');
        if (stream === '')
            throw new Error('Enter the stream key');
        if (/\s/.test(stream))
            throw new Error('The stream key must not contain spaces');
        return new RtmpUrl(scheme === 'rtmps', host, port, app, stream);
    }
    /** Light sanity check for Facebook keys; other services use other formats so this only warns. */
    static looksLikeFacebookKey(key) {
        return /^FB-\d+-\d+-[A-Za-z0-9_-]+([?&].*)?$/.test(key.trim());
    }
    /** Full publish URL for ffmpeg. SECRET — never log. */
    publishUrl() { return `${this.tcUrl}/${this.streamKey}`; }
}
//# sourceMappingURL=url.js.map
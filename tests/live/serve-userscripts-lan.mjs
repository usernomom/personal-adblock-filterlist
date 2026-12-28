/** The server process that lan-server.mjs starts, checks and stops. */
import { createHash } from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { repo, temporaryList } from './userscripts.mjs';

const { port, stateFile, liveLog, requestLog } = JSON.parse(process.argv[2]);
const maxLogBody = 1024 * 1024;

setInterval(() => {
    if (Date.now() > JSON.parse(fs.readFileSync(stateFile, 'utf8')).stopsAt) process.exit();
}, 60 * 1000);

function headers(contentType = 'text/plain; charset=utf-8') {
    return {
        'Content-Type': contentType,
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        Pragma: 'no-cache',
        Expires: '0',
    };
}

function metadataBlock(text) {
    const match = text.match(/^\/\/ ==UserScript==[\s\S]*?^\/\/ ==\/UserScript==/m);
    return match ? match[0] : null;
}

function localizeMetadata(text, requestHost, sourceName) {
    const block = metadataBlock(text);
    if (!block) return null;
    const installUrl = 'http://' + requestHost + '/' + sourceName;
    let localized = block;
    for (const key of ['downloadURL', 'updateURL']) {
        const line = '// @' + key + '  ' + installUrl;
        const pattern = new RegExp('^// @' + key + '\\s+.*$', 'm');
        localized = pattern.test(localized)
            ? localized.replace(pattern, line)
            : localized.replace('// ==/UserScript==', line + '\n// ==/UserScript==');
    }
    return text.replace(block, localized);
}

function safeSourceName(pathname) {
    let name;
    try {
        name = decodeURIComponent(pathname).slice(1);
    } catch {
        return null;
    }
    if (!name || name !== path.basename(name) || name.includes('\\')) return null;
    if (name.endsWith('.user.js')) return { sourceName: name, metadataOnly: false };
    if (name.endsWith('.meta.js')) {
        return { sourceName: name.slice(0, -'.meta.js'.length) + '.user.js',
                 metadataOnly: true };
    }
    return null;
}

const server = http.createServer((req, res) => {
    let sha256;
    const send = (type, body) => {
        sha256 = createHash('sha256').update(body).digest('hex');
        res.writeHead(200, { ...headers(type), 'Content-Length': Buffer.byteLength(body) });
        res.end(req.method === 'HEAD' ? undefined : body);
    };
    res.on('finish', () => fs.appendFileSync(requestLog, JSON.stringify({
        at: new Date().toISOString(), from: req.socket.remoteAddress, method: req.method, path: req.url,
        status: res.statusCode, agent: req.headers['user-agent'], sha256,
    }) + '\n'));

    let url;
    try {
        url = new URL(req.url, 'http://local.invalid');
    } catch {
        res.writeHead(400, headers());
        res.end('Bad URL');
        return;
    }

    if (req.method === 'OPTIONS' && url.pathname === '/__userscript_log') {
        res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Headers': 'content-type',
        });
        res.end();
        return;
    }
    if (req.method === 'POST' && url.pathname === '/__userscript_log') {
        let body = '';
        req.setEncoding('utf8');
        req.on('data', chunk => {
            body += chunk;
            if (Buffer.byteLength(body) > maxLogBody) req.destroy();
        });
        req.on('end', () => {
            fs.appendFileSync(liveLog, body + '\n');
            res.writeHead(204, { 'Access-Control-Allow-Origin': '*' });
            res.end();
        });
        return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, headers());
        res.end('Method not allowed');
        return;
    }
    if (url.pathname === '/__userscript_server') return send('text/plain; charset=utf-8', String(process.pid));
    if (url.pathname === '/filter-list') {
        const list = encodeURIComponent('http://' + req.headers.host + '/adguard-personal.txt');
        return send('text/html; charset=utf-8',
            '<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
            '<title>Temporary filter list</title><p style="font:20px system-ui;margin:2em">' +
            '<a href="adguard:subscribe?location=' + list + '&amp;title=Temporary%20list%20from%20the%20PC">' +
            'Add the temporary filter list to AdGuard</a></p>');
    }
    if (url.pathname === '/adguard-personal.txt') return send('text/plain; charset=utf-8', temporaryList());
    const target = safeSourceName(url.pathname);
    if (!target) {
        res.writeHead(404, headers());
        res.end('Not found');
        return;
    }
    fs.readFile(path.join(repo, target.sourceName), 'utf8', (error, source) => {
        if (error) {
            res.writeHead(404, headers());
            res.end('Not found');
            return;
        }
        const localized = localizeMetadata(source, req.headers.host, target.sourceName);
        if (!localized) {
            res.writeHead(500, headers());
            res.end('Metadata block not found');
            return;
        }
        send('text/javascript; charset=utf-8', target.metadataOnly ? metadataBlock(localized) + '\n' : localized);
    });
});

server.listen(port, '0.0.0.0');

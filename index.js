/**
 * bedrock-lan-bridge
 * -------------------
 * Bridges a remote Minecraft Bedrock server so it shows up in the
 * "Friends" / LAN tab on phones and consoles (Switch, Xbox, PS).
 *
 * Autonome Port-Logik:
 *   1. Wir versuchen UDP-Port 19132 zu binden (das ist der einzige Port,
 *      auf dem Bedrock-Clients nach LAN-Welten suchen).
 *   2. Ist 19132 belegt (z.B. weil auf der NAS bereits ein Bedrock-Server
 *      laeuft), weichen wir auf FALLBACK_PORT (Default 19150) aus.
 *   3. Egal welchen Port wir gebunden haben: Wir senden im 1s-Takt
 *      "Unconnected Pong"-Broadcasts an 255.255.255.255:19132.
 *      Clients hoeren auf 19132 nach genau diesen Broadcasts und tragen
 *      unsere Welt in die LAN-Liste ein. Im Pong steht unser echter Port
 *      drin - der Client verbindet sich dann direkt auf den Fallback-Port.
 *   4. So funktioniert das Discovery-Verhalten fuer Handy/Konsole zu
 *      100% ueber 19132, auch wenn wir selbst auf 19150 lauschen muessen.
 */

'use strict';

const dgram = require('dgram');
const net = require('net');
const crypto = require('crypto');
const os = require('os');

// -------- config via env --------
const TARGET_IP        = process.env.TARGET_IP        || '127.0.0.1';
const TARGET_PORT      = parseInt(process.env.TARGET_PORT      || '19132', 10);
const PRIMARY_PORT     = parseInt(process.env.PRIMARY_PORT     || '19132', 10);
const FALLBACK_PORT    = parseInt(process.env.FALLBACK_PORT    || '19150', 10);
const MOTD             = process.env.MOTD             || 'LAN Bridge';
const SUB_MOTD         = process.env.SUB_MOTD         || 'Bedrock';
const PROTOCOL         = parseInt(process.env.PROTOCOL         || '685',    10);
const VERSION          = process.env.VERSION          || '1.21.0';
const ANNOUNCE_MS      = parseInt(process.env.ANNOUNCE_MS      || '1000',   10);
const BROADCAST_ADDR   = process.env.BROADCAST_ADDR   || '255.255.255.255';
const DISCOVERY_PORT   = 19132; // FIX: Bedrock-Clients hoeren immer hier

// RakNet OFFLINE_MESSAGE_DATA_ID (magic)
const RAKNET_MAGIC = Buffer.from(
  '00ffff00fefefefefdfdfdfd12345678', 'hex'
);
const ID_UNCONNECTED_PING = 0x01;
const ID_UNCONNECTED_PONG = 0x1c;

// Stable server GUID per container start
const SERVER_GUID = crypto.randomBytes(8);

function log(...a) {
  const ts = new Date().toISOString();
  console.log(`[${ts}]`, ...a);
}

function buildMotdString(actualPort) {
  // Format:
  // MCPE;<motd>;<protocol>;<version>;<online>;<max>;<guid-decimal>;
  // <sub-motd>;<gamemode>;<gamemode-num>;<port-v4>;<port-v6>;
  const guidDec = SERVER_GUID.readBigUInt64BE(0).toString();
  return [
    'MCPE',
    MOTD,
    String(PROTOCOL),
    VERSION,
    '0',
    '10',
    guidDec,
    SUB_MOTD,
    'Survival',
    '1',
    String(actualPort),
    String(actualPort)
  ].join(';') + ';';
}

function buildPong(pingTime, actualPort) {
  const motd = buildMotdString(actualPort);
  const motdBuf = Buffer.from(motd, 'utf8');
  const buf = Buffer.alloc(1 + 8 + 8 + RAKNET_MAGIC.length + 2 + motdBuf.length);
  let off = 0;
  buf.writeUInt8(ID_UNCONNECTED_PONG, off); off += 1;
  buf.writeBigUInt64BE(BigInt(pingTime), off); off += 8;
  SERVER_GUID.copy(buf, off); off += 8;
  RAKNET_MAGIC.copy(buf, off); off += RAKNET_MAGIC.length;
  buf.writeUInt16BE(motdBuf.length, off); off += 2;
  motdBuf.copy(buf, off);
  return buf;
}

// -------- bind primary UDP socket (with fallback) --------
function bindDiscoverySocket() {
  return new Promise((resolve) => {
    const attempt = (port, isFallback) => {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: false });
      sock.once('error', (err) => {
        if (err.code === 'EADDRINUSE' && !isFallback) {
          log(`WARN Port ${port} belegt (vermutlich lauft dort schon ein Bedrock-Server). ` +
              `Weiche auf Fallback-Port ${FALLBACK_PORT} aus.`);
          try { sock.close(); } catch (_) {}
          attempt(FALLBACK_PORT, true);
        } else {
          log('FATAL Konnte weder Primary noch Fallback binden:', err.message);
          process.exit(1);
        }
      });
      sock.bind(port, () => {
        try { sock.setBroadcast(true); } catch (_) {}
        log(`OK  UDP gebunden auf 0.0.0.0:${port}` +
            (isFallback ? ' (FALLBACK)' : ' (PRIMARY)'));
        resolve({ sock, port, isFallback });
      });
    };
    attempt(PRIMARY_PORT, false);
  });
}

// -------- proactive LAN broadcast --------
function startAnnouncer(actualPort) {
  const bcast = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  bcast.bind(0, () => {
    try { bcast.setBroadcast(true); } catch (_) {}
    log(`OK  Broadcast-Announcer: sende Pong an ${BROADCAST_ADDR}:${DISCOVERY_PORT} alle ${ANNOUNCE_MS}ms`);
    const tick = () => {
      const pkt = buildPong(Date.now(), actualPort);
      // Broadcast an das gesamte LAN
      bcast.send(pkt, DISCOVERY_PORT, BROADCAST_ADDR, (err) => {
        if (err) log('WARN Broadcast fehlgeschlagen:', err.message);
      });
      // Zusaetzlich: subnet-broadcasts jedes lokalen Interfaces
      // (manche Switches / Router blocken 255.255.255.255)
      for (const bAddr of subnetBroadcasts()) {
        bcast.send(pkt, DISCOVERY_PORT, bAddr, () => {});
      }
    };
    setInterval(tick, ANNOUNCE_MS);
    tick();
  });
}

function subnetBroadcasts() {
  const out = [];
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const ni of ifs[name]) {
      if (ni.family !== 'IPv4' || ni.internal) continue;
      // rudimentaerer subnet-broadcast: setze host-bits auf 1
      const ip = ni.address.split('.').map(Number);
      const mask = ni.netmask.split('.').map(Number);
      const bc = ip.map((o, i) => (o & mask[i]) | (~mask[i] & 0xff));
      out.push(bc.join('.'));
    }
  }
  return out;
}

// -------- respond to client pings on our bound socket --------
function attachPingResponder(sock, actualPort) {
  sock.on('message', (msg, rinfo) => {
    if (msg.length < 1) return;
    if (msg[0] !== ID_UNCONNECTED_PING) {
      // Alles was kein Discovery-Ping ist -> Proxy an den echten Server
      forwardToTarget(msg, rinfo, sock);
      return;
    }
    // Unconnected Ping -> Pong zurueck an den Absender
    if (msg.length < 1 + 8 + 8 + RAKNET_MAGIC.length) return;
    const pingTime = msg.readBigUInt64BE(1);
    const pong = buildPong(Number(pingTime & 0x7fffffffffffffffn), actualPort);
    sock.send(pong, rinfo.port, rinfo.address);
  });
}

// -------- minimal UDP proxy (per-client sessions) --------
const sessions = new Map(); // key = `${addr}:${port}` -> upstream socket
const SESSION_TTL_MS = 60_000;

function sessionKey(rinfo) { return `${rinfo.address}:${rinfo.port}`; }

function forwardToTarget(msg, rinfo, downstream) {
  const key = sessionKey(rinfo);
  let s = sessions.get(key);
  if (!s) {
    const up = dgram.createSocket('udp4');
    s = { up, lastSeen: Date.now() };
    up.on('message', (data) => {
      s.lastSeen = Date.now();
      downstream.send(data, rinfo.port, rinfo.address);
    });
    up.on('error', (err) => {
      log('WARN upstream error', key, err.message);
      cleanupSession(key);
    });
    up.bind(0);
    sessions.set(key, s);
    log(`OK  Session neu: ${key} -> ${TARGET_IP}:${TARGET_PORT}`);
  }
  s.lastSeen = Date.now();
  s.up.send(msg, TARGET_PORT, TARGET_IP);
}

function cleanupSession(key) {
  const s = sessions.get(key);
  if (!s) return;
  try { s.up.close(); } catch (_) {}
  sessions.delete(key);
}

setInterval(() => {
  const now = Date.now();
  for (const [k, s] of sessions) {
    if (now - s.lastSeen > SESSION_TTL_MS) {
      log(`INFO Session-Timeout: ${k}`);
      cleanupSession(k);
    }
  }
}, 15_000);

// -------- boot --------
(async () => {
  log('---- bedrock-lan-bridge ----');
  log(`Target: ${TARGET_IP}:${TARGET_PORT}`);
  log(`MOTD  : "${MOTD}" / "${SUB_MOTD}"`);
  const { sock, port, isFallback } = await bindDiscoverySocket();
  attachPingResponder(sock, port);
  startAnnouncer(port);
  if (isFallback) {
    log(`INFO Wir lauschen auf ${port}, aber senden Discovery-Broadcasts an :${DISCOVERY_PORT}.`);
    log(`INFO Handy/Konsole entdecken die Welt weiterhin ueber Port ${DISCOVERY_PORT}.`);
  }
  log('Bridge bereit.');
})();

process.on('SIGTERM', () => { log('SIGTERM - shutting down'); process.exit(0); });
process.on('SIGINT',  () => { log('SIGINT - shutting down');  process.exit(0); });

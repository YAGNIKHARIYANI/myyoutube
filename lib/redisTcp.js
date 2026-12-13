'use strict';

const net = require('node:net');
const tls = require('node:tls');

function encodeRespCommand(args) {
  const parts = [`*${args.length}\r\n`];
  for (const arg of args) {
    const str = String(arg);
    const byteLen = Buffer.byteLength(str, 'utf8');
    parts.push(`$${byteLen}\r\n${str}\r\n`);
  }
  return Buffer.from(parts.join(''), 'utf8');
}

function parseRespReply(buf) {
  let offset = 0;

  function readLine() {
    const end = buf.indexOf('\r\n', offset);
    if (end === -1) return null;
    const line = buf.slice(offset, end).toString('utf8');
    offset = end + 2;
    return line;
  }

  function parseValue() {
    if (offset >= buf.length) return { incomplete: true };
    const prefix = String.fromCharCode(buf[offset++]);

    if (prefix === '+' || prefix === ':') {
      const line = readLine();
      if (line === null) return { incomplete: true };
      return { value: prefix === ':' ? Number(line) : line };
    }

    if (prefix === '-') {
      const line = readLine();
      if (line === null) return { incomplete: true };
      return { error: new Error(line) };
    }

    if (prefix === '$') {
      const lenLine = readLine();
      if (lenLine === null) return { incomplete: true };
      const len = Number(lenLine);
      if (len === -1) return { value: null };
      if (offset + len + 2 > buf.length) return { incomplete: true };
      const str = buf.slice(offset, offset + len).toString('utf8');
      offset += len + 2;
      return { value: str };
    }

    if (prefix === '*') {
      const countLine = readLine();
      if (countLine === null) return { incomplete: true };
      const count = Number(countLine);
      if (count === -1) return { value: null };
      const arr = [];
      for (let i = 0; i < count; i++) {
        const item = parseValue();
        if (item.incomplete) return item;
        if (item.error) return item;
        arr.push(item.value);
      }
      return { value: arr };
    }

    return { error: new Error(`Unexpected RESP prefix: ${prefix}`) };
  }

  return parseValue();
}

function runCommandOnSocket(socket, args) {
  return new Promise((resolve, reject) => {
    let chunks = [];
    const onData = (chunk) => {
      chunks.push(chunk);
      const combined = Buffer.concat(chunks);
      const parsed = parseRespReply(combined);
      if (parsed.incomplete) return;
      cleanup();
      if (parsed.error) reject(parsed.error);
      else resolve(parsed.value);
    };
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      socket.off('data', onData);
      socket.off('error', onError);
    };

    socket.on('data', onData);
    socket.on('error', onError);
    socket.write(encodeRespCommand(args));
  });
}

async function redisTcpCommand(redisUrl, args) {
  const parsed = new URL(redisUrl);
  const useTls = parsed.protocol === 'rediss:';
  const host = parsed.hostname;
  const port = Number(parsed.port || (useTls ? 6380 : 6379));
  const password = parsed.password ? decodeURIComponent(parsed.password) : null;
  const username = parsed.username ? decodeURIComponent(parsed.username) : null;

  const socket = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error('Redis TCP connection timeout'));
    }, 8000);

    const sock = useTls
      ? tls.connect({ host, port, servername: host }, () => {
          clearTimeout(timer);
          resolve(sock);
        })
      : net.connect({ host, port }, () => {
          clearTimeout(timer);
          resolve(sock);
        });

    sock.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  try {
    if (password) {
      const authArgs = username ? ['AUTH', username, password] : ['AUTH', password];
      await runCommandOnSocket(socket, authArgs);
    }
    return await runCommandOnSocket(socket, args);
  } finally {
    socket.end();
  }
}

module.exports = { redisTcpCommand, encodeRespCommand, parseRespReply };
